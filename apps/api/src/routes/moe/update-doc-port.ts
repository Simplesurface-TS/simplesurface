/**
 * Smart update — the in-process bridge to the foundation's simple.doc functions
 * (routes/documents/simpledoc-sections.ts): the same access checks, version snapshot, Sources merge and hash
 * checks as its HTTP routes, called directly.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { emptyStateUpdate } from "@simplesurface/simpledoc";
import { and, eq, isNull } from "drizzle-orm";
import { documents } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { closeSimpledocConnections } from "../../lib/simpledoc/hocuspocus.js";
import { turnLeasesOf } from "../../lib/collab/leases.js";
import {
  applySimpleDocSections,
  createSimpleDocRow,
  loadSimpleDocForUpdate,
  type UpdateCtx,
} from "../documents/simpledoc-sections.js";
import type { DocPort } from "../../moe-next/filing/port.js";

const failure = (f: { status: number; error: string; detail?: Record<string, unknown> }) => ({
  ok: false as const,
  status: f.status,
  error: f.error,
  // K7 — a simpledoc someone else has checked out: the line Moe says (and the filing shows) instead of a code.
  ...(typeof f.detail?.line === "string" ? { line: f.detail.line } : {}),
});

export function inProcessDocPort(fastify: FastifyInstance, request: FastifyRequest): DocPort {
  const ctx: UpdateCtx = {
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  };
  return {
    async load(documentId) {
      const r = await loadSimpleDocForUpdate(fastify, ctx, documentId);
      return r.ok ? r : failure(r);
    },
    async applySections(documentId, body) {
      // K7 — in a Moe turn, the simpledoc's check-out first: taken for the asker when free (checked in at the turn's
      // end), refused with the line when someone else holds it. Nothing is written then.
      const held = await turnLeasesOf(request)?.take(documentId);
      if (held) return { ok: false, status: 409, error: "checked_out", line: held };
      const r = await applySimpleDocSections(fastify, ctx, documentId, body);
      return r.ok ? r : failure(r);
    },
    async discardSimpleDoc(documentId) {
      await withRLS(fastify.db, ctx, (tx) =>
        tx
          .update(documents)
          .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: ctx.userId })
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
      );
      closeSimpledocConnections(fastify, [documentId]);
    },
    /**
     * A new, empty simple.doc. The caller has checked editor access on the workspace (the thread's). The content
     * then goes in through `applySections`, so the empty state is saved as a version (undo) and Moe's section
     * hashes are recorded exactly as for any other update.
     */
    async createSimpleDoc(workspaceId, title) {
      const row = await withRLS(fastify.db, ctx, (tx) =>
        createSimpleDocRow(tx, {
          workspaceId,
          userId: ctx.userId,
          title: title.slice(0, 500) || "Report",
          yjsState: emptyStateUpdate(),
        })
      );
      return { ok: true, documentId: row.id };
    },
  };
}
