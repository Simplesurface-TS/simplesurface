/**
 * Doc-sharing owner routes (PR B / migration 0105).
 *
 * Authenticated, workspace-OWNER-only CRUD for share links. Publishing
 * builds a PDF rendition via `lib/onlyoffice/rendition.ts` (PR A) and
 * persists it to GCS — OnlyOffice Document Server is never touched by
 * a public viewer (see rendition.ts's module doc for why). XLSX shares
 * skip rendition entirely: download-only, per product decision.
 *
 * Routes:
 *   POST   /documents/:documentId/share
 *   POST   /documents/:documentId/shares/:shareId/publish
 *   POST   /documents/:documentId/shares/:shareId/reactivate
 *   DELETE /documents/:documentId/shares/:shareId
 *   GET    /documents/:documentId/shares
 *
 * All five require workspace OWNER — editors cannot publish or manage
 * shares. RLS-scoped `db`/`withRLS` throughout, never `adminDb`; the
 * `document_shares_isolation` policy (migration 0105) is the same
 * `workspace_sources_isolation` shape every other workspace-scoped
 * table uses.
 *
 * `reactivate` (migration 0107, reader-polish brief §2.6) is the
 * inverse of the sweep in `routes/internal/sweep-expired-shares.ts`:
 * it clears `expired_at` and nothing else. It must never clear
 * `revoked_at` — see the route's own doc comment.
 *
 * `allowOriginalDownload` governs ONLY the original, editable-format
 * file (`GET /public/shares/:token/download`). The PDF rendition is
 * always retrievable by anyone holding the link — viewing means
 * serving bytes, and `/rendition` never checks this flag. Don't read
 * the name as "prevents saving"; it doesn't and can't.
 *
 * ── Three-phase share/publish (the reason for this shape) ──────────
 * `POST /share` and `POST .../publish` used to run the whole thing —
 * including `buildPdfRendition`, a synchronous OnlyOffice conversion
 * (up to 30s, `CONVERT_TIMEOUT_MS`) plus a GCS upload — inside a
 * single `withRLS` transaction. `db/with-rls.ts` describes itself as
 * a short-transaction runner and exists specifically because of the
 * Sprint 43 pool fix: holding a pooled connection open across a long
 * external call is connection-pool exhaustion under concurrent load.
 * The old shape recreated that exact bug in a new route.
 *
 * Both handlers below are now three phases:
 *   1. Short transaction — load the document, authorize (owner-only),
 *      validate shareability, and (publish only) load the share row.
 *      Capture the fields phase 2/3 need. Commits before phase 2.
 *   2. No transaction — the rendition call. No DB connection held.
 *   3. Short transaction — persist the share row.
 * `__tests__/share-rendition-no-connection-held.test.ts` pins down
 * that phase 2 genuinely holds no connection; a regression that
 * moves the conversion back inside `withRLS` fails that test.
 */

import type { FastifyInstance } from "fastify";
import { and, desc, eq, isNull } from "drizzle-orm";
import { randomBytes, createHash } from "node:crypto";
import { z } from "zod";
import { documents, documentShares, type DocumentShareRow } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { buildPdfRendition, type RenditionSourceFormat } from "../../lib/onlyoffice/rendition.js";

// A simpledoc is shared live (the link shows the document as it is now, read from `simple_docs` by the public
// routes) — no rendition, nothing stored at share time. A simpleslides deck too: the public routes read the deck as
// stored now and serve its pages' HTML for the reader's sandboxed frames.
const SHAREABLE_FORMATS = new Set(["docx", "pptx", "pdf", "xlsx", "simpledoc", "simpleslides"]);

/** Formats a share link serves without a PDF rendition. */
function needsNoRendition(format: string): boolean {
  return format === "xlsx" || format === "simpledoc" || format === "simpleslides";
}

function generateToken(): string {
  // 256 bits, URL-safe — fit for a public share-link path segment.
  return randomBytes(32).toString("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function serialize(row: DocumentShareRow) {
  return {
    id: row.id,
    documentId: row.documentId,
    publishedVersion: row.publishedVersion,
    renditionAvailable: row.renditionPath !== null,
    renditionBytes: row.renditionBytes,
    allowOriginalDownload: row.allowOriginalDownload,
    revoked: row.revokedAt !== null,
    expired: row.expiredAt !== null,
    viewCount: row.viewCount,
    downloadCount: row.downloadCount,
    onwardShareCount: row.onwardShareCount,
    copyClickCount: row.copyClickCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const createShareBodySchema = z
  .object({ allowOriginalDownload: z.boolean().optional() })
  .optional();

/** Everything phase 2/3 need, captured in phase 1 before it commits. */
interface CapturedDocument {
  workspaceId: string;
  documentId: string;
  fileId: string | null;
  storagePath: string | null;
  version: number;
  format: string;
  title: string;
}

interface RenditionOutcome {
  renditionPath: string | null;
  renditionBytes: number;
}

type ShareableCheck = { ok: true } | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Pure precondition check — no I/O. Runs inside phase 1 so an
 * unshareable document never reaches phase 2's external call.
 */
function checkShareable(doc: {
  format: string;
  fileId: string | null;
  storagePath: string | null;
}): ShareableCheck {
  if (!SHAREABLE_FORMATS.has(doc.format)) {
    return { ok: false, status: 400, body: { error: "unsupported_format", format: doc.format } };
  }
  // A deck is its stored file: one with nothing stored yet has nothing to show.
  if (doc.format === "simpleslides" && !doc.storagePath) {
    return { ok: false, status: 409, body: { error: "document_has_no_content_yet" } };
  }
  if (!needsNoRendition(doc.format) && (!doc.fileId || !doc.storagePath)) {
    return { ok: false, status: 409, body: { error: "document_has_no_content_yet" } };
  }
  return { ok: true };
}

/**
 * Phase 2 — the actual rendition work. Deliberately takes a plain
 * captured object, not a live `tx` row, so it's structurally
 * impossible to call this from inside a transaction by accident.
 */
async function runRendition(doc: CapturedDocument): Promise<RenditionOutcome> {
  if (needsNoRendition(doc.format)) {
    // xlsx: download-only, no rendition (locked product decision). simpledoc, simpleslides: read live, no rendition.
    return { renditionPath: null, renditionBytes: 0 };
  }
  const built = await buildPdfRendition({
    workspaceId: doc.workspaceId,
    documentId: doc.documentId,
    fileId: doc.fileId!,
    version: doc.version,
    fileName: doc.title,
    format: doc.format as RenditionSourceFormat,
    sourceStoragePath: doc.storagePath!,
  });
  return { renditionPath: built.renditionPath, renditionBytes: built.sizeBytes };
}

export default async function documentSharesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /* ── POST /documents/:documentId/share ──────────────────────────── */
  fastify.post<{ Params: { documentId: string } }>(
    "/documents/:documentId/share",
    async (request, reply) => {
      const parsedBody = createShareBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        return reply
          .status(400)
          .send({ error: "invalid_request", detail: parsedBody.error.flatten() });
      }
      const allowOriginalDownload = parsedBody.data?.allowOriginalDownload ?? true;

      const { documentId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Phase 1 — short transaction: load, authorize, validate.
      const phase1 = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
          .limit(1);
        if (!doc) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
          minRole: "owner",
        });
        if (!access) return null;

        const check = checkShareable(doc);
        if (!check.ok) {
          reply.status(check.status).send(check.body);
          return null;
        }

        const captured: CapturedDocument = {
          workspaceId: doc.workspaceId,
          documentId: doc.id,
          fileId: doc.fileId,
          storagePath: doc.storagePath,
          version: doc.version,
          format: doc.format,
          title: doc.title,
        };
        return captured;
      });
      if (!phase1) return;

      // Phase 2 — no transaction, no DB connection held.
      let rendition: RenditionOutcome;
      try {
        rendition = await runRendition(phase1);
      } catch (err) {
        request.log.error({ err }, "doc_share_rendition_failed");
        return reply.status(502).send({ error: "rendition_failed" });
      }

      // Phase 3 — short transaction: persist. `publishedVersion` is the
      // version phase 1 captured and actually rendered — NOT a re-read
      // of documents.version, which can move during phase 2's up-to-30s
      // conversion. Persisting a re-read value would let
      // published_version describe bytes that were never rendered into
      // GCS; a stale rendition is fixed by pressing Publish again, but
      // a mismatched published_version is a silent lie the reader UI
      // has no way to detect.
      const token = generateToken();
      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [row] = await tx
          .insert(documentShares)
          .values({
            documentId: phase1.documentId,
            workspaceId: phase1.workspaceId,
            tokenHash: hashToken(token),
            createdBy: userId,
            publishedVersion: phase1.version,
            renditionPath: rendition.renditionPath,
            renditionBytes: rendition.renditionBytes,
            allowOriginalDownload,
          })
          .returning();
        if (!row) {
          reply.status(403).send({ error: "not_a_workspace_member" });
          return null;
        }
        return { row, token };
      });
      if (!result) return;
      // Plaintext token returned exactly once — never persisted, never
      // returned again by any other route.
      return reply.status(201).send({ ...serialize(result.row), token: result.token });
    }
  );

  /* ── POST /documents/:documentId/shares/:shareId/publish ─────────── */
  fastify.post<{ Params: { documentId: string; shareId: string } }>(
    "/documents/:documentId/shares/:shareId/publish",
    async (request, reply) => {
      const { documentId, shareId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Phase 1 — short transaction: load, authorize, validate, and
      // confirm the share row exists.
      const phase1 = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
          .limit(1);
        if (!doc) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
          minRole: "owner",
        });
        if (!access) return null;

        const [share] = await tx
          .select({ id: documentShares.id })
          .from(documentShares)
          .where(and(eq(documentShares.id, shareId), eq(documentShares.documentId, documentId)))
          .limit(1);
        if (!share) {
          reply.status(404).send({ error: "share_not_found" });
          return null;
        }

        const check = checkShareable(doc);
        if (!check.ok) {
          reply.status(check.status).send(check.body);
          return null;
        }

        const captured: CapturedDocument = {
          workspaceId: doc.workspaceId,
          documentId: doc.id,
          fileId: doc.fileId,
          storagePath: doc.storagePath,
          version: doc.version,
          format: doc.format,
          title: doc.title,
        };
        return { doc: captured, shareId: share.id };
      });
      if (!phase1) return;

      // Phase 2 — no transaction, no DB connection held.
      let rendition: RenditionOutcome;
      try {
        rendition = await runRendition(phase1.doc);
      } catch (err) {
        request.log.error({ err }, "doc_share_rendition_failed");
        return reply.status(502).send({ error: "rendition_failed" });
      }

      // Phase 3 — short transaction: persist. Same captured-version
      // rule as the create route above.
      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [updated] = await tx
          .update(documentShares)
          .set({
            publishedVersion: phase1.doc.version,
            renditionPath: rendition.renditionPath,
            renditionBytes: rendition.renditionBytes,
            updatedAt: new Date(),
          })
          .where(eq(documentShares.id, phase1.shareId))
          .returning();
        return updated ?? null;
      });
      if (!result) {
        // The share existed in phase 1 but the phase-3 update matched
        // nothing — it was revoked/deleted in the window between the
        // two transactions (phase 2 can run up to ~30s). Distinct from
        // "never existed" (404 above): this is a real, if rare, race,
        // not a client error.
        return reply.status(409).send({ error: "share_changed_concurrently" });
      }
      return reply.send(serialize(result));
    }
  );

  /* ── DELETE /documents/:documentId/shares/:shareId ────────────────── */
  fastify.delete<{ Params: { documentId: string; shareId: string } }>(
    "/documents/:documentId/shares/:shareId",
    async (request, reply) => {
      const { documentId, shareId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select({ workspaceId: documents.workspaceId })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        if (!doc) {
          reply.status(404).send({ error: "document_not_found" });
          return false;
        }

        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
          minRole: "owner",
        });
        if (!access) return false;

        const result = await tx
          .update(documentShares)
          .set({ revokedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(documentShares.id, shareId), eq(documentShares.documentId, documentId)))
          .returning({ id: documentShares.id });
        if (result.length === 0) {
          reply.status(404).send({ error: "share_not_found" });
          return false;
        }
        return true;
      });
      if (!ok) return;
      return reply.status(204).send();
    }
  );

  /* ── POST /documents/:documentId/shares/:shareId/reactivate ───────── */
  // Reader-polish brief §2.6. Owner-only, sets expired_at = NULL and
  // NOTHING else — the token hash never changes, so clearing expiry
  // makes the recipient's EXISTING url work again without a re-send.
  //
  // ⚠️ Must never clear revoked_at (§2.6's own warning) — a
  // deliberately revoked link stays dead forever. The isNull guard in
  // the WHERE clause below is that boundary: a row with revoked_at set
  // matches zero rows here and 404s exactly like a nonexistent share,
  // even to its own owner. See __tests__/reactivate.test.ts's
  // "reactivate on a revoked share" case — that's the one way this
  // feature could resurrect something an owner intentionally killed.
  fastify.post<{ Params: { documentId: string; shareId: string } }>(
    "/documents/:documentId/shares/:shareId/reactivate",
    async (request, reply) => {
      const { documentId, shareId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select({ workspaceId: documents.workspaceId })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        if (!doc) {
          reply.status(404).send({ error: "document_not_found" });
          return false;
        }

        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
          minRole: "owner",
        });
        if (!access) return false;

        const result = await tx
          .update(documentShares)
          // Clearing `expiredAt` alone is not enough once the read
          // path applies the idle clock: the row's
          // coalesce(last_viewed_at, created_at) is by definition
          // older than 30 days for anything that expired, so a
          // reactivated link would be re-expired on the very next
          // read. Restart the idle window too.
          .set({ expiredAt: null, lastViewedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(documentShares.id, shareId),
              eq(documentShares.documentId, documentId),
              isNull(documentShares.revokedAt)
            )
          )
          .returning({ id: documentShares.id });
        if (result.length === 0) {
          reply.status(404).send({ error: "share_not_found" });
          return false;
        }
        return true;
      });
      if (!ok) return;
      return reply.status(204).send();
    }
  );

  /* ── GET /documents/:documentId/shares ────────────────────────────── */
  fastify.get<{ Params: { documentId: string } }>(
    "/documents/:documentId/shares",
    async (request, reply) => {
      const { documentId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select({ workspaceId: documents.workspaceId })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        if (!doc) return reply.status(404).send({ error: "document_not_found" });

        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
          minRole: "owner",
        });
        if (!access) return;

        const rows = await tx
          .select()
          .from(documentShares)
          .where(eq(documentShares.documentId, documentId))
          .orderBy(desc(documentShares.createdAt));
        return reply.send({ shares: rows.map(serialize) });
      });
    }
  );
}
