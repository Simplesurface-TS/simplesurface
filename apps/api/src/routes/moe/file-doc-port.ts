/**
 * Filing — the in-process document bridge: the update engine's port (routes/moe/update-doc-port.ts) plus a
 * simple.doc created from Markdown (the plan drafted from the aim) and the undo of one filing. Every write goes
 * through the collaboration server on a direct connection and saves a version first, like the foundation's routes.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as Y from "yjs";
import {
  applyMarkdownEdit,
  deriveSnapshot,
  documentMap,
  emptyStateUpdate,
  sectionHashesOfYDoc,
} from "@simplesurface/simpledoc";
import { documents, simpleDocs, simpleDocVersions } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { createSimpleDocRow } from "../../lib/simpledoc/create-row.js";
import {
  getSimpledocHocuspocus,
  type SimpleDocConnectionContext,
} from "../../lib/simpledoc/hocuspocus.js";
import { pruneSimpleDocVersions } from "../documents/simpledoc-sections.js";
import { writeAccess } from "../../lib/collab/leases.js";
import { undoFilingOnYDoc, type YUndoResult } from "../../moe-next/filing/undo.js";
import type { FilingPort, FilingUndoPlan, UndoOutcome } from "../../moe-next/filing/port.js";
import { inProcessDocPort } from "./update-doc-port.js";

type Ctx = { userId: string; orgId: string | null };

export function inProcessFilingPort(fastify: FastifyInstance, request: FastifyRequest): FilingPort {
  const ctx: Ctx = {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  };
  const base = inProcessDocPort(fastify, request);
  return {
    ...base,

    async createSimpleDocFromMarkdown(workspaceId, title, markdown) {
      const yjsState = applyMarkdownEdit(emptyStateUpdate(), "replace", markdown);
      const map = documentMap(deriveSnapshot(yjsState).json);
      const row = await withRLS(fastify.db, ctx, (tx) =>
        createSimpleDocRow(tx, {
          workspaceId,
          userId: ctx.userId,
          title: title.slice(0, 500) || "Report",
          yjsState,
          // The plan's parts are Moe's: an analyst edit to one shows up as "edited" to the planner.
          moeSectionSids: map.sections.map((s) => s.sid).filter(Boolean),
        })
      );
      return { ok: true, documentId: row.id };
    },

    async undoFiling(documentId, plan) {
      return undoFilingInProcess(fastify, ctx, documentId, plan);
    },
  };
}

async function undoFilingInProcess(
  fastify: FastifyInstance,
  ctx: Ctx,
  documentId: string,
  plan: FilingUndoPlan
): Promise<UndoOutcome> {
  const access = await withRLS(fastify.db, ctx, async (tx) => {
    const [doc] = await tx
      .select({ workspaceId: documents.workspaceId, format: documents.format })
      .from(documents)
      .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      .limit(1);
    if (!doc) return { ok: false as const, status: 404, error: "document_not_found" };
    if (doc.format !== "simpledoc")
      return { ok: false as const, status: 400, error: "not_a_simpledoc" };
    const role = await getWorkspaceRole(tx, doc.workspaceId, ctx.userId);
    if (!role) return { ok: false as const, status: 404, error: "workspace_not_found" };
    if (role === "viewer") return { ok: false as const, status: 403, error: "insufficient_role" };
    const [row] = await tx
      .select({ moeSectionHashes: simpleDocs.moeSectionHashes })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, documentId))
      .limit(1);
    if (!row) return { ok: false as const, status: 404, error: "document_not_found" };
    return {
      ok: true as const,
      moeHashes: row.moeSectionHashes ?? {},
      workspaceId: doc.workspaceId,
    };
  });
  if (!access.ok) return access;
  // K7 — an undo is a write: never into a simpledoc someone else has checked out.
  const w = await writeAccess(fastify, {
    itemId: documentId,
    workspaceId: access.workspaceId,
    userId: ctx.userId,
  });
  if (w.holder) return { ok: false, status: 409, error: "checked_out" };

  const connection = await getSimpledocHocuspocus(fastify).openDirectConnection(documentId, {
    userId: ctx.userId,
    orgId: ctx.orgId,
    name: "",
    color: "",
  } satisfies SimpleDocConnectionContext);
  let versionId: string | null = null;
  let removed = 0;
  let restored: string[] = [];
  let changed = false;
  const newHashes: Record<string, string> = {};
  try {
    const live = connection.document!;
    // An answered figure goes back only when its sentence is still as written; otherwise nothing is touched.
    if (plan.figure || plan.figures?.length || plan.inverse) {
      const check = undoFilingOnYDoc(cloneDoc(live), plan);
      if (!check.ok)
        return { ok: false, status: 409, error: "figure_changed", reason: check.reason };
    }
    const before = Y.encodeStateAsUpdate(live);
    const hashesBefore = sectionHashesOfYDoc(live);
    versionId = await withRLS(fastify.db, ctx, async (tx) => {
      const snap = deriveSnapshot(before);
      const [row] = await tx
        .insert(simpleDocVersions)
        .values({
          documentId,
          yjsState: Buffer.from(before),
          contentJson: snap.json,
          wordCount: snap.wordCount,
          reason: "Before undo of a Moe filing",
          createdBy: ctx.userId,
          moeUpdateId: plan.filingId,
          moeSectionHashes: access.moeHashes,
        })
        .returning({ id: simpleDocVersions.id });
      await pruneSimpleDocVersions(tx, documentId);
      return row!.id;
    });
    const box: { outcome: YUndoResult | null } = { outcome: null };
    await connection.transact((doc) => {
      box.outcome = undoFilingOnYDoc(doc, plan);
    });
    const outcome = box.outcome as YUndoResult | null;
    if (outcome && !outcome.ok)
      return { ok: false, status: 409, error: "figure_changed", reason: outcome.reason };
    if (outcome?.ok) {
      removed = outcome.removed;
      restored = outcome.restored;
      changed = outcome.changed;
    }
    // Sections Moe was the last to write keep reading as Moe's after the undo (never as analyst-edited).
    const hashesAfter = sectionHashesOfYDoc(connection.document!);
    for (const [sid, h] of Object.entries(hashesAfter)) {
      const was = hashesBefore[sid];
      if (was && was !== h && access.moeHashes[sid] === was) newHashes[sid] = h;
    }
  } finally {
    await connection.disconnect();
  }

  await withRLS(fastify.db, ctx, async (tx) => {
    if (!changed && versionId) {
      await tx.delete(simpleDocVersions).where(eq(simpleDocVersions.id, versionId));
      versionId = null;
    }
    if (Object.keys(newHashes).length) {
      await tx
        .update(simpleDocs)
        .set({
          moeSectionHashes: sql`${simpleDocs.moeSectionHashes} || ${JSON.stringify(newHashes)}::jsonb`,
        })
        .where(eq(simpleDocs.documentId, documentId));
    }
  });
  return { ok: true, removed, restored, versionId };
}

/** A detached copy of the live document, to check an undo before anything is written. */
function cloneDoc(live: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(live));
  return copy;
}
