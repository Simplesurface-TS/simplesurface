/**
 * simple.docs — the write path Moe's filings and edits share, and the version list.
 *
 *   GET  /documents/:id/simpledoc/versions               → SimpleDocVersion[] (newest first)
 *   POST /documents/:id/simpledoc/versions/:vid/restore  → { versionId, version }
 *
 * Reads need workspace membership; writes need `editor`. Every write goes
 * through the collaboration server on a direct connection (an editor holding
 * the document open on any instance receives it), and saves a restorable
 * version BEFORE it changes anything.
 *
 * In-process functions (filing, put_in_report and edit_simpledoc call them):
 *   loadSimpleDocForUpdate(fastify, ctx, documentId)
 *   applySimpleDocSections(fastify, ctx, documentId, body)
 *   createSimpleDocRow(tx, { workspaceId, userId, title, yjsState, moeSectionSids? })
 *
 * Contract: apps/api/src/moe-next/LEAD-CONTRACT.md.
 */
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from "fastify";
import { and, desc, eq, isNull, notInArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import {
  applyBlockOps,
  applyDocJSONToDoc,
  applySectionOps,
  blockIdOf,
  caretBlockIds,
  citationNumbersIn,
  deriveSnapshot,
  documentMap,
  ensureYIds,
  isBlankDocJSON,
  linkCitationNumbers,
  planSources,
  renumberCitations,
  resolveDocCitations,
  sectionHashesOfYDoc,
  sourcesOfYDoc,
  topIdKey,
  writeSourcesSection,
  type BlockOp,
  type DocMap,
  type SectionOp,
  type SectionOpResult,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import {
  simpleDocSectionsRequestSchema,
  type SimpleDocBlockOpInput,
  type SimpleDocSectionOpResult,
  type SimpleDocSectionsRequest,
  type SimpleDocSectionsResponse,
} from "@simplesurface/shared";
import { documents, simpleDocs, simpleDocVersions, type WorkspaceRole } from "../../db/schema.js";
import { writeAccess } from "../../lib/collab/leases.js";
import { collabLines } from "../../moe-content/collab.js";
import { fill } from "../../moe-content/store.js";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import {
  getSimpledocHocuspocus,
  type SimpleDocConnectionContext,
} from "../../lib/simpledoc/hocuspocus.js";

/** Versions kept per document; older ones are pruned on insert. A check-in's version (K7) is kept beyond them. */
export const MAX_VERSIONS_PER_DOC = 50;

/** Prune a document's versions to the newest MAX_VERSIONS_PER_DOC, leaving every check-in's version (K7). */
export async function pruneSimpleDocVersions(tx: Database, documentId: string): Promise<void> {
  const ordinary = and(
    eq(simpleDocVersions.documentId, documentId),
    isNull(simpleDocVersions.checkinN)
  );
  const keep = tx
    .select({ id: simpleDocVersions.id })
    .from(simpleDocVersions)
    .where(ordinary)
    .orderBy(desc(simpleDocVersions.createdAt))
    .limit(MAX_VERSIONS_PER_DOC);
  await tx.delete(simpleDocVersions).where(and(ordinary, notInArray(simpleDocVersions.id, keep)));
}

/**
 * K7 — someone else holds this simpledoc's check-out: nothing is written, and the refusal carries the Moe-facing line
 * (copy:collab.LINES moe_doc_held). Null: the caller may write (a workspace of one, the holder, or nobody holds it).
 */
async function heldByAnother(
  fastify: FastifyInstance,
  documentId: string,
  workspaceId: string,
  userId: string
): Promise<UpdateFailure | null> {
  const w = await writeAccess(fastify, { itemId: documentId, workspaceId, userId });
  if (!w.holder) return null;
  return {
    ok: false,
    status: 409,
    error: "checked_out",
    detail: {
      holder: w.holder.name,
      line: fill(collabLines().moe_doc_held, { name: w.holder.name }),
    },
  };
}

/** Who is acting (the RLS identity). */
export interface UpdateCtx {
  userId: string;
  orgId: string | null;
}

/** A refusal, with the HTTP status + error code the routes answer with. */
export type UpdateFailure = {
  ok: false;
  status: number;
  error: string;
  /** Extra fields for the body (e.g. requiredRole / currentRole on a 403). */
  detail?: Record<string, unknown>;
};

const ROLE_WEIGHT: Record<WorkspaceRole, number> = { viewer: 1, editor: 2, owner: 3 };

type AccessOk = { ok: true; role: WorkspaceRole; workspaceId: string; title: string };

/**
 * Resolve the document and check it is a simple.doc the caller may read (or
 * edit). Same answers as `requireWorkspaceAccess` (404 workspace_not_found,
 * 403 insufficient_role) but returned, never sent — so in-process callers
 * can use it too.
 */
async function checkAccess(
  tx: Database,
  id: string,
  userId: string,
  minRole?: WorkspaceRole
): Promise<AccessOk | UpdateFailure> {
  const [doc] = await tx
    .select({
      workspaceId: documents.workspaceId,
      format: documents.format,
      title: documents.title,
    })
    .from(documents)
    .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
    .limit(1);
  if (!doc) return { ok: false, status: 404, error: "document_not_found" };
  if (doc.format !== "simpledoc") return { ok: false, status: 400, error: "not_a_simpledoc" };
  const role = await getWorkspaceRole(tx, doc.workspaceId, userId);
  if (!role) return { ok: false, status: 404, error: "workspace_not_found" };
  if (minRole && ROLE_WEIGHT[role] < ROLE_WEIGHT[minRole]) {
    return {
      ok: false,
      status: 403,
      error: "insufficient_role",
      detail: { requiredRole: minRole, currentRole: role },
    };
  }
  return { ok: true, role, workspaceId: doc.workspaceId, title: doc.title ?? "" };
}

const sendFailure = (reply: FastifyReply, f: UpdateFailure) =>
  reply.status(f.status).send({ error: f.error, ...(f.detail ?? {}) });

/** Sids Moe wrote whose content has changed since (the analyst edited them). */
export function analystEditedSids(map: DocMap, moeHashes: Record<string, string>): string[] {
  return map.sections
    .filter((s) => s.sid && moeHashes[s.sid] !== undefined && moeHashes[s.sid] !== s.hash)
    .map((s) => s.sid);
}

/** Insert a version row and prune beyond the newest MAX_VERSIONS_PER_DOC. Returns its id. */
async function saveVersion(
  tx: Database,
  input: {
    documentId: string;
    state: Uint8Array;
    reason: string;
    userId: string;
    moeUpdateId: string | null;
    moeSectionHashes: Record<string, string>;
  }
): Promise<string> {
  const snap = deriveSnapshot(input.state);
  const [row] = await tx
    .insert(simpleDocVersions)
    .values({
      documentId: input.documentId,
      yjsState: Buffer.from(input.state),
      contentJson: snap.json,
      wordCount: snap.wordCount,
      reason: input.reason,
      createdBy: input.userId,
      moeUpdateId: input.moeUpdateId,
      moeSectionHashes: input.moeSectionHashes,
    })
    .returning({ id: simpleDocVersions.id });
  await pruneSimpleDocVersions(tx, input.documentId);
  return row!.id;
}

const directConnection = (fastify: FastifyInstance, id: string, ctx: UpdateCtx) =>
  getSimpledocHocuspocus(fastify).openDirectConnection(id, {
    userId: ctx.userId,
    orgId: ctx.orgId,
    name: "",
    color: "",
  } satisfies SimpleDocConnectionContext);

const readRow = (fastify: FastifyInstance, ctx: UpdateCtx, id: string) =>
  withRLS(fastify.db, ctx, (tx) =>
    tx
      .select({
        contentJson: simpleDocs.contentJson,
        version: simpleDocs.version,
        moeSectionHashes: simpleDocs.moeSectionHashes,
      })
      .from(simpleDocs)
      .where(eq(simpleDocs.documentId, id))
      .limit(1)
  ).then((rows) => rows[0] ?? null);

/** Block ops (edit_simpledoc) are applied all or nothing, apart from section ops. */
const isBlockOp = (op: { kind: string }): op is SimpleDocBlockOpInput =>
  op.kind.startsWith("block_");

/**
 * The carets of everyone with the document open, as their editors publish them (y-tiptap's awareness `cursor`, set
 * only while the editor has focus): a block op never writes into a block someone is typing in.
 */
function caretsOf(doc: Y.Doc): unknown[] {
  const states = (
    doc as { awareness?: { getStates(): Map<number, unknown> } }
  ).awareness?.getStates();
  if (!states) return [];
  const out: unknown[] = [];
  for (const state of states.values()) {
    const cursor = (state as { cursor?: { anchor?: unknown; head?: unknown } | null } | null)
      ?.cursor;
    if (cursor) out.push(cursor.anchor, cursor.head);
  }
  return out;
}

/* ───────────────────────── in-process API ─────────────────────────── */

export type LoadedSimpleDoc = {
  ok: true;
  workspaceId: string;
  title: string;
  /** The ProseMirror JSON the map was computed from. */
  json: SimpleDocJSON;
  map: DocMap;
  analystEdited: string[];
};

/**
 * The document map (+ the sections the analyst edited since Moe wrote them),
 * the JSON it was computed from and the document's title. Member access; a legacy doc's headings get ids here
 * when the caller can edit (that is a write through Hocuspocus).
 */
export async function loadSimpleDocForUpdate(
  fastify: FastifyInstance,
  ctx: UpdateCtx,
  documentId: string
): Promise<LoadedSimpleDoc | UpdateFailure> {
  const access = await withRLS(fastify.db, ctx, (tx) => checkAccess(tx, documentId, ctx.userId));
  if (!access.ok) return access;
  const row = await readRow(fastify, ctx, documentId);
  if (!row) return { ok: false, status: 404, error: "document_not_found" };

  // The freshest copy this instance has: the live document when it is
  // open here, else the stored snapshot (at most one store debounce old;
  // a stale hash only makes a later write answer "changed").
  const live = getSimpledocHocuspocus(fastify).documents.get(documentId);
  let json = live
    ? deriveSnapshot(Y.encodeStateAsUpdate(live)).json
    : (row.contentJson as SimpleDocJSON);
  let map = documentMap(json);

  // A legacy document whose headings (or paragraphs, lists, quotes) have no ids yet: give them ids
  // (an editor's read only — it is a write) so every section and block can be targeted.
  const missing =
    map.sections.some((s) => !s.sid) ||
    (
      (json as { content?: { type?: string; attrs?: Record<string, unknown> }[] }).content ?? []
    ).some((b) => !!topIdKey(b.type) && !blockIdOf(b));
  if (missing && ROLE_WEIGHT[access.role] >= ROLE_WEIGHT.editor) {
    const connection = await directConnection(fastify, documentId, ctx);
    try {
      await connection.transact((doc) => {
        ensureYIds(doc);
      });
      json = deriveSnapshot(Y.encodeStateAsUpdate(connection.document!)).json;
      map = documentMap(json);
    } finally {
      await connection.disconnect();
    }
  }

  return {
    ok: true,
    workspaceId: access.workspaceId,
    title: access.title,
    json,
    map,
    analystEdited: analystEditedSids(map, row.moeSectionHashes ?? {}),
  };
}

/**
 * One write of section or block ops, for a body shaped as
 * `SimpleDocSectionsRequest` (validated here). Editor access.
 *   1. snapshot the live state → version row (pruned to 50), named "Before <reason>": it holds the simpledoc as it
 *      was before this write, so the list never reads as if the write itself were in it;
 *   2. one transaction: Sources merge → renumbered ops → Sources rebuild;
 *   3. Moe's hashes for every section written; no version kept if nothing applied.
 *
 * Block ops (Moe's edit_simpledoc) take the same path, all or nothing: no op is written into a block someone's caret
 * is in, `[D n]` (the document's own sources as Moe was shown them) goes back to `[n]`, and the response carries the
 * write's undo (`inverse`). A section Moe was the last to write stays Moe's.
 */
export async function applySimpleDocSections(
  fastify: FastifyInstance,
  ctx: UpdateCtx,
  documentId: string,
  body: SimpleDocSectionsRequest
): Promise<{ ok: true; response: SimpleDocSectionsResponse } | UpdateFailure> {
  const parsed = simpleDocSectionsRequestSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: "invalid_body",
      detail: { issues: parsed.error.flatten() },
    };
  }
  const { ops, sources, reason, moeUpdateId } = parsed.data;
  const blockOps = ops.filter(isBlockOp);
  if (blockOps.length && blockOps.length !== ops.length)
    return { ok: false, status: 400, error: "mixed_ops" };

  const access = await withRLS(fastify.db, ctx, (tx) =>
    checkAccess(tx, documentId, ctx.userId, "editor")
  );
  if (!access.ok) return access;
  // K7 — the backstop for every write through here (Moe's filings and edits, workflows): never into a simpledoc
  // someone else has checked out. Moe's turn takes the lease first when it is free (lib/collab/leases.ts).
  const held = await heldByAnother(fastify, documentId, access.workspaceId, ctx.userId);
  if (held) return held;
  const row = await readRow(fastify, ctx, documentId);
  if (!row) return { ok: false, status: 404, error: "document_not_found" };

  const connection = await directConnection(fastify, documentId, ctx);
  let versionId: string | null = null;
  let results: SimpleDocSectionOpResult[] = [];
  let newHashes: Record<string, string> = {};
  let addedSourceNs: number[] = [];
  let inverse: unknown[] | undefined;
  let written: string[][] | undefined;
  try {
    // 1. Snapshot FIRST: the live, peer-synced state as it is now.
    const before = Y.encodeStateAsUpdate(connection.document!);
    versionId = await withRLS(fastify.db, ctx, (tx) =>
      saveVersion(tx, {
        documentId,
        state: before,
        reason: `Before ${reason}`.slice(0, 200),
        userId: ctx.userId,
        moeUpdateId: moeUpdateId ?? null,
        moeSectionHashes: row.moeSectionHashes ?? {},
      })
    );

    const hashesBefore = blockOps.length ? sectionHashesOfYDoc(connection.document!) : {};
    // 2. Sources merge + ops + the rebuilt Sources section, one transaction.
    await connection.transact((doc) => {
      const existing = sourcesOfYDoc(doc);
      const plan = planSources(existing, sources ?? []);
      const markdowns: string[] = [];
      if (blockOps.length) {
        const known = new Set(existing.map((e) => e.n));
        // Each citation goes in as a filing writes it, a link to its source: never a bare "[3]" beside linked ones.
        const urls = new Map(plan.sources.map((s) => [s.n, s.url]));
        const renumbered = blockOps.map((op): BlockOp => {
          if (op.kind === "block_delete" || op.kind === "block_move") return op;
          const markdown = linkCitationNumbers(
            resolveDocCitations(renumberCitations(op.markdown, plan.numberMap).markdown, known),
            urls
          );
          markdowns.push(markdown);
          return { ...op, markdown };
        });
        const r = applyBlockOps(doc, renumbered, { busy: caretBlockIds(doc, caretsOf(doc)) });
        if (!r.ok) {
          results = blockOps.map((_, i) => ({
            ok: false as const,
            reason: i === r.index ? r.reason : ("skipped" as const),
          }));
          return;
        }
        results = blockOps.map(() => ({ ok: true as const, sid: null, insertedSids: [] }));
        inverse = r.inverse;
        written = r.written;
      } else {
        const renumbered: SectionOp[] = (ops as SectionOp[]).map((op) => ({
          ...op,
          markdown: renumberCitations(op.markdown, plan.numberMap).markdown,
        }));
        const applied: SectionOpResult[] = applySectionOps(doc, renumbered);
        results = applied;
        renumbered.forEach((op, i) => {
          if (applied[i]?.ok) markdowns.push(op.markdown);
        });
      }
      if (!results.some((r) => r.ok) || !plan.added.length) return;
      // New sources only when some applied text cites them (a failed op's
      // sources are left out; the numbering may then skip a number).
      const added = new Set(plan.added);
      const cited = new Set(markdowns.flatMap((md) => citationNumbersIn(md, added)));
      writeSourcesSection(
        doc,
        plan.sources.filter((s) => !added.has(s.n) || cited.has(s.n))
      );
      addedSourceNs = [...cited].sort((x, y) => x - y);
    });

    // 3. Moe's hashes for every section it just wrote.
    const touched = new Set(
      results.flatMap((r) => (r.ok ? [...(r.sid ? [r.sid] : []), ...r.insertedSids] : []))
    );
    const all = sectionHashesOfYDoc(connection.document!);
    newHashes = Object.fromEntries(Object.entries(all).filter(([sid]) => touched.has(sid)));
    // A block edit: a part Moe was the last to write stays Moe's, and a part it made is Moe's; an analyst's part
    // stays the analyst's.
    if (inverse) {
      const moe = row.moeSectionHashes ?? {};
      for (const [sid, h] of Object.entries(all)) {
        const was = hashesBefore[sid];
        if (was === undefined || (was !== h && moe[sid] === was)) newHashes[sid] = h;
      }
    }
  } finally {
    await connection.disconnect();
  }

  const anyOk = results.some((r) => r.ok);
  await withRLS(fastify.db, ctx, async (tx) => {
    if (!anyOk && versionId) {
      // Nothing changed: an empty version would only clutter the list.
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

  const after = await readRow(fastify, ctx, documentId);
  return {
    ok: true,
    response: {
      versionId,
      results,
      version: after?.version ?? row.version,
      addedSourceNs,
      ...(inverse ? { inverse, written } : {}),
    },
  };
}

// createSimpleDocRow lives in lib/simpledoc/create-row.ts (kept light so the
// documents router does not pull in Hocuspocus); re-exported here for callers.
export { createSimpleDocRow } from "../../lib/simpledoc/create-row.js";

/* ───────────────────────────── routes ─────────────────────────────── */

const simpledocSectionsRoutes: FastifyPluginAsync = async (fastify) => {
  const auth = { onRequest: [fastify.authenticate] };
  const ctxOf = (request: {
    authUser?: { id: string; activeOrgId: string | null };
  }): UpdateCtx => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId,
  });

  // ── GET /documents/:id/simpledoc/versions ────────────────────────
  fastify.get<{ Params: { id: string } }>(
    "/documents/:id/simpledoc/versions",
    auth,
    async (request, reply) => {
      const { id } = request.params;
      const ctx = ctxOf(request);
      const out = await withRLS(fastify.db, ctx, async (tx) => {
        const access = await checkAccess(tx, id, ctx.userId);
        if (!access.ok) return access;
        const rows = await tx
          .select({
            id: simpleDocVersions.id,
            reason: simpleDocVersions.reason,
            createdAt: simpleDocVersions.createdAt,
            createdBy: simpleDocVersions.createdBy,
            wordCount: simpleDocVersions.wordCount,
            moeUpdateId: simpleDocVersions.moeUpdateId,
            checkinN: simpleDocVersions.checkinN,
          })
          .from(simpleDocVersions)
          .where(eq(simpleDocVersions.documentId, id))
          // The newest 50, plus every check-in's version (the prune keeps those).
          .orderBy(desc(simpleDocVersions.createdAt));
        return { ok: true as const, rows };
      });
      if (!out.ok) return sendFailure(reply, out);
      return reply.send(
        out.rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() }))
      );
    }
  );

  // ── POST /documents/:id/simpledoc/versions/:vid/restore ──────────
  fastify.post<{ Params: { id: string; vid: string } }>(
    "/documents/:id/simpledoc/versions/:vid/restore",
    auth,
    async (request, reply) => {
      const { id, vid } = request.params;
      const ctx = ctxOf(request);
      if (!/^[0-9a-f-]{36}$/i.test(vid))
        return reply.status(404).send({ error: "version_not_found" });

      const access = await withRLS(fastify.db, ctx, (tx) =>
        checkAccess(tx, id, ctx.userId, "editor")
      );
      if (!access.ok) return sendFailure(reply, access);
      // K7 — restore is the holder's or the owner's when the simpledoc is checked out; in a workspace of two or more,
      // with nobody holding it, a Can edit member checks it out first.
      const w = await writeAccess(fastify, {
        itemId: id,
        workspaceId: access.workspaceId,
        userId: ctx.userId,
      });
      if (!w.ok && access.role !== "owner")
        return reply.status(409).send({
          error: "checked_out",
          ...(w.holder ? { holder: w.holder.name } : {}),
        });

      const [target] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({
            contentJson: simpleDocVersions.contentJson,
            moeSectionHashes: simpleDocVersions.moeSectionHashes,
          })
          .from(simpleDocVersions)
          .where(and(eq(simpleDocVersions.id, vid), eq(simpleDocVersions.documentId, id)))
          .limit(1)
      );
      if (!target) return reply.status(404).send({ error: "version_not_found" });
      // A version of a blank simpledoc (the one saved before Moe's first filing into a new one) is never restored:
      // that would write an empty body over the analyst's text. Nothing is written, not even "Before restore".
      if (isBlankDocJSON(target.contentJson))
        return reply.status(409).send({
          error: "version_empty",
          message:
            "That version is a blank simpledoc, so there is nothing to restore. Nothing was changed.",
        });
      const row = await readRow(fastify, ctx, id);
      if (!row) return reply.status(404).send({ error: "document_not_found" });

      const connection = await directConnection(fastify, id, ctx);
      let versionId: string;
      try {
        const before = Y.encodeStateAsUpdate(connection.document!);
        versionId = await withRLS(fastify.db, ctx, (tx) =>
          saveVersion(tx, {
            documentId: id,
            state: before,
            reason: "Before restore",
            userId: ctx.userId,
            moeUpdateId: null,
            moeSectionHashes: row.moeSectionHashes ?? {},
          })
        );
        await connection.transact((doc) => {
          applyDocJSONToDoc(doc, target.contentJson as SimpleDocJSON);
        });
      } finally {
        await connection.disconnect();
      }

      await withRLS(fastify.db, ctx, (tx) =>
        tx
          .update(simpleDocs)
          .set({ moeSectionHashes: target.moeSectionHashes ?? {} })
          .where(eq(simpleDocs.documentId, id))
      );
      const after = await readRow(fastify, ctx, id);
      return reply.send({ versionId, version: after?.version ?? row.version });
    }
  );
};

export default simpledocSectionsRoutes;
