/**
 * Authenticated in-app rendition preview (PR C, doc-reader-preview).
 *
 * `GET /documents/:docId/rendition` — same PDF-rendition machinery
 * `documents/shares.ts` uses for public share links, but gated by
 * workspace membership instead of a share token. This is what lets
 * "Preview" in the document list serve a static PDF instead of
 * opening a live OnlyOffice editing session (see `lib/onlyoffice/
 * rendition.ts`'s module doc for why that boundary matters — one
 * `e2-standard-2` VM with no failover, shared with every paying
 * customer's live editing).
 *
 * XLSX has no rendition (download/edit-only, locked product
 * decision, matches the public share routes) — 404, no fallback.
 *
 * Same three-phase shape as `shares.ts`, same reason: `buildPdfRendition`
 * is an external call (up to 30s DS conversion, or a GCS existence
 * check + metadata read for an already-built version) and must never
 * run inside a `withRLS` transaction.
 *   1. Short transaction — load the document, authorize (any
 *      workspace member may preview — same bar as opening the doc
 *      today), reject xlsx / no-content. Capture what phase 2 needs.
 *   2. No transaction — build (or, per C1, short-circuit to the
 *      already-built object for this version).
 *   3. No transaction — stream the PDF from GCS.
 * `__tests__/rendition-no-connection-held.test.ts` pins down that
 * phase 2 holds no connection, mirroring `shares.ts`'s regression test.
 */

import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { documents } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { buildPdfRendition, type RenditionSourceFormat } from "../../lib/onlyoffice/rendition.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
const RENDERABLE_FORMATS = new Set(["docx", "pptx", "pdf"]);

async function getBucket() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(BUCKET_NAME);
}

interface CapturedDocument {
  workspaceId: string;
  documentId: string;
  fileId: string;
  storagePath: string;
  version: number;
  format: RenditionSourceFormat;
  title: string;
}

export default async function documentRenditionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Params: { docId: string } }>(
    "/documents/:docId/rendition",
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Phase 1 — short transaction: load, authorize, validate.
      const phase1 = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
          .limit(1);
        if (!doc) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        // Preview is a read — the same minimum bar as opening a
        // document today (any workspace member), not owner-only like
        // share management.
        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId);
        if (!access) return null;

        if (!RENDERABLE_FORMATS.has(doc.format)) {
          reply.status(404).send({ error: "rendition_not_available", format: doc.format });
          return null;
        }
        if (!doc.fileId || !doc.storagePath) {
          reply.status(409).send({ error: "document_has_no_content_yet" });
          return null;
        }

        const captured: CapturedDocument = {
          workspaceId: doc.workspaceId,
          documentId: doc.id,
          fileId: doc.fileId,
          storagePath: doc.storagePath,
          version: doc.version,
          format: doc.format as RenditionSourceFormat,
          title: doc.title,
        };
        return captured;
      });
      if (!phase1) return;

      // Phase 2 — no transaction, no DB connection held. C1's
      // existence check makes repeat calls for the same version cheap.
      let renditionPath: string;
      try {
        const built = await buildPdfRendition({
          workspaceId: phase1.workspaceId,
          documentId: phase1.documentId,
          fileId: phase1.fileId,
          version: phase1.version,
          fileName: phase1.title,
          format: phase1.format,
          sourceStoragePath: phase1.storagePath,
        });
        renditionPath = built.renditionPath;
      } catch (err) {
        request.log.error({ err }, "doc_preview_rendition_failed");
        return reply.status(502).send({ error: "rendition_failed" });
      }

      // Phase 3 — stream. No transaction; a plain GCS read.
      const bucket = await getBucket();
      const gcsFile = bucket.file(renditionPath);
      const [exists] = await gcsFile.exists();
      if (!exists) return reply.status(404).send({ error: "rendition_not_available" });

      reply.header("Content-Type", "application/pdf");
      // The object is immutable per version (deterministic,
      // version-keyed path) — see routes/images/index.ts's identical
      // rationale for the same header on image bytes.
      reply.header("Cache-Control", "public, max-age=86400, immutable");
      return reply.send(gcsFile.createReadStream());
    }
  );
}
