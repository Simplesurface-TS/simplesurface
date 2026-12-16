import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import { and, desc, eq, gt, inArray, isNotNull, isNull, asc, sql } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";
// Sprint 13 (C3): zod is no longer needed in this file. The only
// inline z.object() (the fileIdParam guard for the /files/* compat
// shims) retired with the shims; everything else uses the
// pre-built schemas exported from @simplesurface/shared.
import {
  createDocumentSchema,
  saveDocumentSchema,
  updateDocumentSchema,
  reorderDocumentsSchema,
  moveDocumentSchema,
  mimeToDocumentFormat,
  extractRegionRequestSchema,
  createDocumentFromUrlSchema,
  readableUploadMimeType,
  MAX_UPLOAD_BYTES,
  FILE_EXCEEDS_UPLOAD_LIMIT,
  type BBoxNormalized,
} from "@simplesurface/shared";
import {
  documents,
  fileVersions,
  pdfExtractions,
  simpleDocs,
  simplesheets,
} from "../../db/schema.js";
import {
  leaseTypeOf,
  leaseWire,
  liveLeaseOf,
  recordFileVersion,
  writeAccess,
} from "../../lib/collab/leases.js";
import { moeChangingLine, moeEditOf } from "../../lib/deck-edit-hold.js";
import { collabLines } from "../../moe-content/collab.js";
import { fill } from "../../moe-content/store.js";
import type { Database } from "../../db/index.js";
import { emptyStateUpdate } from "@simplesurface/simpledoc";
import { createSimpleDocRow } from "../../lib/simpledoc/create-row.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { fileStoreIsLocal, getFile, putFile } from "../../lib/file-store.js";
import { recordAndSettleStandaloneUsage } from "../../lib/credits/metered-usage.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import {
  ONLYOFFICE_ENABLED,
  buildEditorConfig,
  verifyOnlyOfficeJwt,
  verifyDownloadToken,
  extractOnlyOfficeDocumentKey,
  onlyOfficeKeyMatchesFile,
  staleAfterReplace,
} from "../../lib/onlyoffice-config.js";
import { validateDocumentServerUrl } from "../../lib/onlyoffice/ds-url.js";
import { normalizePptxMasterThemes } from "../../lib/onlyoffice/normalize-pptx.js";
import { withSpan, addSpanAttributes } from "../../lib/telemetry-helpers.js";
// Sprint 15 — PDF box-select region extraction surface.
import { slicePage, slicePageAndCrop, readPageDimensions } from "../../lib/pdf-page-slicer.js";
import {
  extractTablesFromSinglePage,
  extractImageFromSinglePage,
  normalizeBbox,
  DocumentAiNotConfiguredError,
  DocumentAiCallError,
  type ExtractedTableShape,
} from "../../lib/documentai-client.js";
// Sprint 3 (Work Item A) — click-a-PDF-link → fetch-and-store surface.
import { isEgressGuardError } from "../../lib/connectors/egress-guard.js";
import { fetchUrlAsPdf, PdfFetchError } from "../../lib/pdf-url-fetch.js";
// Deleting a document must also end the editing session it belongs to.
import { resolveRenamedTitle } from "../../lib/documents/renamed-title.js";
import { closeSimpledocConnections } from "../../lib/simpledoc/hocuspocus.js";
import { carryKit, deckOf } from "../../simpleslides/store.js";
import { withPictureSrcs } from "../../simpleslides/pictures.js";
import { deckRenameHeld, redrawRenamedDeck } from "../../lib/documents/rename.js";
import { noteUserFirst } from "../../lib/user-firsts.js";
import { noteCopyExported } from "../../lib/library/export-event.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
// simple.docs are stored natively (Yjs state + JSON snapshot in the
// `simple_docs` table) — see createSimpleDocRow in ./simpledoc-sections.ts.
const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
const useGCS = !!process.env.GCS_BUCKET_NAME || !!process.env.K_SERVICE;
// One shared upload limit (30 MB): Cloud Run refuses any request over 32 MiB before it reaches this server, so
// a higher cap here could never be reached and the browser would only see "Failed to fetch".
const MAX_FILE_SIZE = MAX_UPLOAD_BYTES;

// Sprint 12.5h: upload allowlist, formerly in routes/files/index.ts.
// Same set, same rationale (block executable / archive uploads at
// the edge so the rest of the pipeline can assume safe MIME types).
const ALLOWED_MIMETYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/csv",
  // Wave 1 — text and data files Moe reads (packages/shared file-kind.ts).
  "text/tab-separated-values",
  "application/json",
  "text/plain",
  "text/markdown",
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  // Pass 21 — doc image paste/drop. webp + gif are commonly pasted
  // from browser screenshots and chat apps.
  "image/webp",
  "image/gif",
]);

/** A PowerPoint template's MIME type: accepted on upload and stored as a PPTX (Looks S7). */
const POTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.template";

/* ── GCS helpers ──────────────────────────────────────────────── */

async function uploadToGCS(storagePath: string, buffer: Buffer, mimetype: string) {
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(BUCKET_NAME);
  const blob = bucket.file(storagePath);
  await blob.save(buffer, {
    metadata: { contentType: mimetype },
    resumable: false,
  });
}

// Exported — PR D (doc-reader-share) reuses both for the share-copy
// flow (`routes/public/shares.ts`'s `POST .../copy`): the same
// "duplicate one document's bytes into a namespaced path" operation,
// just triggered by a stranger claiming a share instead of an owner
// duplicating in place.
export async function copyGcsObject(sourcePath: string | null, destinationPath: string | null) {
  if (!sourcePath || !destinationPath || !useGCS) return;
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(BUCKET_NAME);
  await bucket.file(sourcePath).copy(bucket.file(destinationPath));
}

/**
 * K7 — where one save of an Office file is kept: its own object, under the document's versions folder (the workspace's
 * delete removes it with everything else under workspaces/<id>/).
 */
function fileVersionPath(workspaceId: string, docId: string, title: string): string {
  return `workspaces/${workspaceId}/file-versions/${docId}/${Date.now()}-${path.posix.basename(title)}`;
}

/** "Q3 plan.docx" → "Q3 plan Copy.docx": the extension stays last (the save callback reads the format from it). */
export function duplicateDocumentTitle(title: string, suffix = " Copy") {
  const dot = title.lastIndexOf(".");
  if (dot > 0 && dot < title.length - 1) {
    return `${title.slice(0, dot)}${suffix}${title.slice(dot)}`;
  }
  return `${title || "Untitled"}${suffix}`;
}

/**
 * Copies a stored document (any format but simpledoc) within its workspace: its bytes to the copy's own path, and a new
 * row at the end of the sidebar. Used by the duplicate route and by Moe's edit_file, which keeps one copy of a DOCX
 * before editing it (routes/moe/edit-outcome.ts). The caller has checked the user may edit.
 */
export async function duplicateStoredDocument(
  tx: Database,
  source: typeof documents.$inferSelect,
  userId: string,
  title: string = duplicateDocumentTitle(source.title)
): Promise<typeof documents.$inferSelect> {
  const existing = await tx
    .select({ position: documents.position })
    .from(documents)
    .where(eq(documents.workspaceId, source.workspaceId));
  const nextPosition = existing.length === 0 ? 0 : Math.max(...existing.map((e) => e.position)) + 1;

  const newDocId = crypto.randomUUID();
  const newFileId = source.fileId ? crypto.randomUUID() : null;
  const newStoragePath = duplicateDocumentStoragePath(
    source.workspaceId,
    newDocId,
    source.storagePath
  );

  await copyGcsObject(source.storagePath, newStoragePath);
  // A simpleslides deck's kit is kept beside the document (by workspace and id): the copy needs its own to be changed.
  if (source.format === "simpleslides")
    await carryKit(
      { workspaceId: source.workspaceId, documentId: source.id },
      { workspaceId: source.workspaceId, documentId: newDocId },
      source.storagePath
    );

  const [inserted] = await tx
    .insert(documents)
    .values({
      id: newDocId,
      workspaceId: source.workspaceId,
      title,
      format: source.format,
      mimeType: source.mimeType,
      sizeBytes: source.sizeBytes,
      storagePath: newStoragePath,
      fileId: newFileId,
      uploadedBy: userId,
      position: nextPosition,
      version: 1,
      updatedBy: userId,
    })
    .returning();
  return inserted!;
}

export function duplicateDocumentStoragePath(
  workspaceId: string,
  docId: string,
  storagePath: string | null
) {
  if (!storagePath) return null;
  return `workspaces/${workspaceId}/duplicated-documents/${docId}/${path.posix.basename(storagePath)}`;
}

/**
 * Blank DOCX template used to seed freshly-created documents so the
 * OnlyOffice editor has something to open.
 *
 * The template is shipped as a static asset in the web bundle at
 * `/assets/blank.docx` on the web origin. The API fetches it once on
 * first use and caches the bytes at process scope (the template is
 * immutable). Fetching over HTTP rather than baking it into the API
 * image avoids a Dockerfile change and keeps a single source of truth
 * (web `public/`) for the blank template.
 *
 * Local filesystem fallbacks remain for dev environments where the
 * web bundle is accessible relative to cwd and no web origin has
 * been deployed yet. Returns null if every candidate fails; callers
 * must handle null (docs created without a file silently degrade to
 * "Preparing document…" until a retry succeeds).
 */
const BLANK_DOCX_URL =
  process.env.BLANK_DOCX_URL ||
  `${process.env.ONLYOFFICE_PLUGIN_BASE_URL || process.env.PUBLIC_WEB_URL || ""}/assets/blank.docx`;

let blankDocxCache: Buffer | null = null;
async function loadBlankDocxBytes(): Promise<Buffer | null> {
  if (blankDocxCache) return blankDocxCache;

  // Prefer HTTP fetch from the web origin — robust across deploy shapes.
  if (BLANK_DOCX_URL.startsWith("http")) {
    try {
      const resp = await fetch(BLANK_DOCX_URL);
      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        blankDocxCache = buf;
        return buf;
      }
    } catch {
      /* fall through to filesystem candidates */
    }
  }

  // Filesystem fallbacks for local dev / alternate deploy shapes.
  const candidates = [
    path.resolve(process.cwd(), "../web/public/assets/blank.docx"),
    path.resolve(process.cwd(), "apps/web/public/assets/blank.docx"),
    path.resolve(process.cwd(), "../../apps/web/public/assets/blank.docx"),
  ];
  for (const p of candidates) {
    try {
      const buf = await fs.readFile(p);
      blankDocxCache = buf;
      return buf;
    } catch {
      /* try next */
    }
  }
  return null;
}

/* ── Wire shape ───────────────────────────────────────────────── */

interface DocumentRow {
  id: string;
  workspaceId: string;
  title: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string | null;
  fileId: string | null;
  uploadedBy: string | null;
  position: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  // Sprint 13 (A5): expose lastSaveError on the wire so the doc
  // panel can surface a "Last save failed" warning when the user
  // re-opens a doc whose most recent save attempt failed
  // (status 3 / 7 from the OnlyOffice DS — see D1.2 / save
  // callback handler below). Pre-13 the column was written but
  // never read; the warning UI was the missing half of D1.2.
  lastSaveError: Date | null;
  /** Migration 0147: the deck this file was made from (Open as PPTX); optional, as some rows are built by hand. */
  madeFromDocumentId?: string | null;
}

function toWire(r: DocumentRow) {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    title: r.title,
    format: r.format,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    storagePath: r.storagePath,
    fileId: r.fileId,
    position: r.position,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
    lastSaveError: r.lastSaveError ? r.lastSaveError.toISOString() : null,
    // A file made from a deck (Open as PPTX) names it; every other row is as it was.
    ...(r.madeFromDocumentId ? { madeFromDocumentId: r.madeFromDocumentId } : {}),
  };
}

/** A simplesheet's wire row carries `simplesheet: true`; every other row is as it was. */
function withSheetMark<T extends object>(wire: T, sheet: boolean): T & { simplesheet?: true } {
  return sheet ? { ...wire, simplesheet: true } : wire;
}

/**
 * Sprint 15 — pick the Document-AI-returned table that best
 * matches the user's bbox selection.
 *
 * Document AI returns ALL tables on the page; the user's bbox
 * tells us which one they wanted. Strategy:
 *   1. Filter to tables whose own bbox INTERSECTS the user's
 *      bbox (any overlap counts).
 *   2. Of those, return the one with the LARGEST overlap area.
 *   3. Fallback: if no table includes its own bbox in its
 *      response (some Document AI processors omit this on the
 *      Form Parser path), return the first table — better than
 *      losing the extraction.
 *
 * Sprint 15 ships single-table-per-region semantics; an explicit
 * "I selected two tables" path is filed as Sprint 15.X.N.
 */
function pickTableForBbox(
  tables: ExtractedTableShape[],
  _userBbox: BBoxNormalized
): ExtractedTableShape | null {
  if (tables.length === 0) return null;
  // Document AI's Form Parser response surface for table bboxes
  // is `pages[i].tables[j].layout.boundingPoly.normalizedVertices`.
  // The current `ExtractedTableShape` doesn't carry that yet
  // (the documentai-client wrapper drops the layout layer to
  // keep the contract tight). Sprint 15 ships the simple
  // first-table heuristic; multi-table-per-page region matching
  // is filed as Sprint 15.X.3 once a real ICP PDF surfaces a
  // user who needs it.
  return tables[0];
}

/**
 * Sprint 12.5h — unified Documents API.
 *
 * Pre-12.5h there were two parallel route trees: `/workspaces/:w/
 * documents` (multi-doc DOCX-native) and `/workspaces/:w/files`
 * (uploaded artifacts). Migration 0017 collapsed both data models
 * into a single `documents` table; this route module exposes the
 * unified surface. The old `routes/files/index.ts` was deleted.
 *
 * Endpoints fall into three groups:
 *   - Lifecycle: list / create / read / update / soft-delete /
 *     restore / recently-deleted;
 *   - Bytes: upload / download / replace-body / signed-url /
 *     extract-tables (PDFs only);
 *   - OnlyOffice: editor config / public download (Document
 *     Server-side fetch) / save callback.
 *
 * Every request runs inside `withRLS({ userId, orgId }, ...)` so
 * the policy added in migration 0006 is the canonical access gate
 * (membership in `workspace_members` for the owning workspace).
 *
 * The OnlyOffice endpoints stay keyed by `documentId` (path) but
 * pass `fileId` through to the editor config; the Document Server
 * caches by `key`, and we still derive that from `fileId` to keep
 * existing live editor sessions from invalidating at deploy time.
 */
/**
 * A byte read the person asked for as a download (`?download=1`: the chat file card's Download), as opposed to an
 * editor or viewer loading the file. Counts as their export for the cohort's first_export_at (lib/user-firsts.ts).
 */
function isDownloadClick(request: { query: unknown }): boolean {
  return (request.query as { download?: unknown } | null)?.download === "1";
}

/**
 * Read a GCS object's full bytes, guarding against a transient
 * short/empty read of a just-finalized object.
 *
 * Observed on staging (e2e A9/A10/A11, run 26390901600): the media
 * read returned 0 bytes for an object whose metadata ALREADY reported
 * the correct size — the response ETag is built from
 * `getMetadata().size` and showed the true 2239-byte length while the
 * transferred body came back empty (Content-Length 0, body SHA = the
 * empty-string digest). pdf.js treats a 0-byte body as a hard
 * `InvalidPDFException: "The PDF file is empty"`, so a user who opens a
 * just-uploaded PDF hits a dead-end error for a document that is
 * actually fine.
 *
 * `expectedSize` is the authoritative object size from
 * `getMetadata()`. We re-read until the media delivers at least that
 * many bytes, with a short backoff. The happy path returns on the
 * first read (zero added latency); only a transient empty/short read
 * pays the retry cost. Returns null if the object never reads at full
 * length — the caller MUST surface a retryable error rather than a
 * misleading empty 200. `expectedSize === 0` (a genuinely empty
 * object) returns immediately on the first read.
 */
export async function readFullObjectWithRetry(
  gcsFile: { download: () => Promise<[Buffer]> },
  expectedSize: number,
  backoffMs: number[] = [0, 120, 300, 600, 1000]
): Promise<Buffer | null> {
  let best: Buffer = Buffer.alloc(0);
  for (const delay of backoffMs) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const [buf] = await gcsFile.download();
      if (buf.length > best.length) best = buf;
      if (buf.length >= expectedSize) return buf;
    } catch {
      // Transient read error (connection reset / GCS 5xx) — fall
      // through and retry; the metadata read already succeeded, so the
      // object exists and we expect a clean read shortly.
    }
  }
  return best.length >= expectedSize ? best : null;
}

/**
 * Stream a document's bytes from GCS with HTTP Range + caching.
 * Backs GET /content (Clerk-authed). Honors single-range `bytes=a-b`
 * (206) + suffix ranges, ETag/304, Accept-Ranges, and a short private
 * cache. The caller has already authorized access and loaded the row.
 *
 * Range support stays on /content so any client that issues a Range
 * request (or a future consumer) gets correct partial responses. The
 * PDF viewer itself downloads the whole blob once — WINDOWING, not
 * streaming, is what keeps large docs responsive (see pdf-viewer.tsx).
 */
async function streamDocumentBytes(
  request: FastifyRequest,
  reply: FastifyReply,
  doc: {
    id: string;
    storagePath: string | null;
    mimeType: string;
    title: string;
    updatedAt: Date | string | null;
  }
): Promise<void> {
  if (!doc.storagePath) {
    reply.status(404).send({ error: "document_has_no_content_yet" });
    return;
  }
  if (!useGCS) {
    // Local dev: files uploaded locally live in the local file store (lib/file-store.ts). Served whole.
    const body = fileStoreIsLocal() ? await getFile(doc.storagePath) : null;
    if (!body) {
      reply.status(501).send({ error: "document_download_requires_gcs" });
      return;
    }
    reply.header("Content-Type", doc.mimeType);
    reply.header("Content-Disposition", `inline; filename="${encodeURIComponent(doc.title)}"`);
    reply.header("Cache-Control", "private, no-store");
    reply.header("Content-Length", String(body.length));
    reply.send(body);
    return;
  }

  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const gcsFile = storage.bucket(BUCKET_NAME).file(doc.storagePath);

  // Source the byte length from the GCS object metadata, NOT the
  // documents.size_bytes column — that column can be 0/stale, and the
  // Range math (206 Content-Range, end clamping, Content-Length) MUST
  // use the TRUE object size. getMetadata also subsumes the prior
  // exists() check (it throws for a missing object).
  let size = 0;
  try {
    const [md] = await gcsFile.getMetadata();
    size = Number(md.size) || 0;
  } catch {
    reply.status(404).send({ error: "document_not_found_in_storage" });
    return;
  }
  const updatedMs = doc.updatedAt ? new Date(doc.updatedAt).getTime() : 0;
  const etag = `"${doc.id}-${size}-${updatedMs}"`;

  reply.header("Content-Type", doc.mimeType);
  reply.header("Content-Disposition", `inline; filename="${encodeURIComponent(doc.title)}"`);
  reply.header("Accept-Ranges", "bytes");
  reply.header("Cache-Control", "private, max-age=60, must-revalidate");
  reply.header("ETag", etag);

  // Conditional GET — unchanged content revalidates to 304.
  if (request.headers["if-none-match"] === etag) {
    reply.status(304).send();
    return;
  }

  // Range request → 206 partial. Only single-range `bytes=a-b` (what
  // browsers / pdf.js send); malformed/unsatisfiable → full 200 or 416.
  const rangeHeader = request.headers.range;
  if (rangeHeader && size > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const startRaw = match[1];
      const endRaw = match[2];
      let start = startRaw === "" ? 0 : Number.parseInt(startRaw, 10);
      let end = endRaw === "" ? size - 1 : Number.parseInt(endRaw, 10);
      // Suffix range `bytes=-N` → last N bytes (pdf.js reads the xref tail).
      if (startRaw === "" && endRaw !== "") {
        start = Math.max(0, size - Number.parseInt(endRaw, 10));
        end = size - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start < 0 || end >= size) {
        reply.header("Content-Range", `bytes */${size}`);
        reply.status(416).send();
        return;
      }
      reply.header("Content-Range", `bytes ${start}-${end}/${size}`);
      reply.header("Content-Length", String(end - start + 1));
      reply.status(206);
      reply.send(gcsFile.createReadStream({ start, end }));
      return;
    }
  }

  // Full download — the path the PDF viewer always uses (it issues a
  // plain GET, no Range). Read with verify+retry so a transient empty
  // read of a just-uploaded object can never be served as a misleading
  // 200 + empty body that pdf.js rejects as "The PDF file is empty".
  const body = await readFullObjectWithRetry(gcsFile, size);
  if (body === null) {
    request.log.warn(
      { docId: doc.id, storagePath: doc.storagePath, expectedSize: size },
      "content read returned short/empty for a non-empty object after retries"
    );
    reply.status(502).send({ error: "document_content_unavailable" });
    return;
  }
  reply.header("Content-Length", String(body.length));
  reply.send(body);
}

export default async function documentRoutes(fastify: FastifyInstance) {
  await fastify.register(multipart, {
    limits: { fileSize: MAX_FILE_SIZE },
  });

  // Sprint 12.5h — auth gate. Most endpoints require Clerk auth;
  // the two OnlyOffice "public" endpoints (download + save) are
  // gated by the OnlyOffice JWT / HMAC token in their own handlers
  // because the Document Server has no user session. The hook
  // approach used pre-12.5h forced a URL-based skip which was
  // fragile across Fastify versions; per-route `onRequest` is
  // explicit and version-stable.
  //
  // No `as const` here: it would make `onRequest` a readonly tuple,
  // which Fastify's RouteShorthandOptions (mutable arrays only)
  // rejects with TS2345 across every fastify.get/post/etc. site.
  const auth = { onRequest: [fastify.authenticate] };

  /* ── Lifecycle ───────────────────────────────────────────────── */

  // GET /workspaces/:workspaceId/documents — list every live
  // artifact (docs + uploaded files) for the workspace, in sidebar
  // order. Soft-deleted rows are filtered; the recovery panel
  // reads them via /workspaces/:id/recently-deleted.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/documents",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const rows = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
          .orderBy(asc(documents.position), asc(documents.createdAt));
        // A simplesheet (an xlsx Moe built, migration 0142) is marked so the file list and the editor can say so.
        const sheets = await tx
          .select({ id: simplesheets.documentId })
          .from(simplesheets)
          .where(eq(simplesheets.workspaceId, workspaceId));
        const sheetIds = new Set(sheets.map((r) => r.id));

        return reply.send(rows.map((r) => withSheetMark(toWire(r), sheetIds.has(r.id))));
      });
    }
  );

  // POST /workspaces/:workspaceId/documents — create a new blank
  // DOCX document. Uploaded artifacts go through POST
  // /workspaces/:workspaceId/documents/upload below.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/documents",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = createDocumentSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      // ── simple.docs ──────────────────────────────────────────────
      // A native collaborative doc: no GCS object. Insert the
      // `documents` row and its `simple_docs` companion (seeded with an
      // empty Yjs state + derived snapshot) in ONE transaction so a
      // half-created doc can never exist.
      if (parsed.data.format === "simpledoc") {
        const yjsState = emptyStateUpdate();
        const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
          const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
            minRole: "editor",
          });
          if (!access) return null;

          const inserted = await createSimpleDocRow(tx, {
            workspaceId,
            userId,
            title: parsed.data.title,
            yjsState,
          });

          return inserted as DocumentRow;
        });
        if (!created) return;
        return reply.status(201).send(toWire(created));
      }

      // Pre-seed the GCS object with the blank DOCX template so the
      // OnlyOffice editor has something to open from the moment it
      // mounts. Failure to upload never blocks document creation;
      // the user sees "Preparing document…" until a retry succeeds.
      // Runs OUTSIDE the RLS transaction so we don't hold a DB
      // connection while talking to GCS.
      let blankBytes: Buffer | null = null;
      let storagePath: string | null = null;
      const fileId = crypto.randomUUID();
      if (useGCS) {
        try {
          blankBytes = await loadBlankDocxBytes();
          if (blankBytes) {
            const docxName = `${parsed.data.title || "Untitled"}.docx`;
            storagePath = `workspaces/${workspaceId}/${Date.now()}-${docxName}`;
            await uploadToGCS(storagePath, blankBytes, DOCX_MIME);
          }
        } catch (err) {
          request.log.warn({ err }, "document_create_blank_docx_failed");
          blankBytes = null;
          storagePath = null;
        }
      }

      const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        // Append at the end of the sidebar (max position + 1).
        const existing = await tx
          .select({ position: documents.position })
          .from(documents)
          .where(eq(documents.workspaceId, workspaceId));
        const nextPosition =
          existing.length === 0 ? 0 : Math.max(...existing.map((e) => e.position)) + 1;

        const [inserted] = await tx
          .insert(documents)
          .values({
            workspaceId,
            title: parsed.data.title,
            format: "docx",
            mimeType: DOCX_MIME,
            sizeBytes: blankBytes?.length ?? 0,
            storagePath,
            fileId: blankBytes && storagePath ? fileId : null,
            uploadedBy: userId,
            position: nextPosition,
            version: 1,
            updatedBy: userId,
          })
          .returning();

        return inserted as DocumentRow;
      });
      if (!created) return;
      return reply.status(201).send(toWire(created));
    }
  );

  // POST /workspaces/:workspaceId/documents/upload — upload a file
  // and create a documents row from it. Replaces the old POST
  // /workspaces/:workspaceId/files endpoint.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/documents/upload",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const data = await request.file();
      if (!data) return reply.status(400).send({ error: "no_file_provided" });

      const { filename, file } = data;
      // Browsers often send "" or application/octet-stream for .md / .tsv / .json; a file Moe can read is stored
      // under the MIME type its extension names.
      const sent =
        !data.mimetype || data.mimetype === "application/octet-stream"
          ? (readableUploadMimeType(filename) ?? data.mimetype)
          : data.mimetype;
      // Looks S7: a PowerPoint template (.potx) is a presentation package: kept as a PPTX document, so it can be made
      // into a workspace look (routes/workspaces/looks.ts) and opened like any deck.
      const mimetype =
        sent === POTX_MIME || /\.potx$/i.test(filename ?? "")
          ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          : sent;

      if (!ALLOWED_MIMETYPES.has(mimetype)) {
        return reply.status(400).send({
          error: `file_type_not_allowed: ${mimetype}. Supported: PDF, DOCX, XLSX, PPTX, CSV, TSV, JSON, TXT, MD, PNG, JPEG, SVG, WEBP, GIF`,
        });
      }

      const chunks: Buffer[] = [];
      for await (const chunk of file) {
        chunks.push(chunk as Buffer);
      }
      const buffer = Buffer.concat(chunks);

      if (buffer.length > MAX_FILE_SIZE) {
        return reply.status(400).send({ error: FILE_EXCEEDS_UPLOAD_LIMIT });
      }

      const fileId = crypto.randomUUID();
      const storagePath = `workspaces/${workspaceId}/${Date.now()}-${filename}`;

      // GCS when deployed; the local file store in local dev (lib/file-store.ts).
      if (useGCS) {
        await uploadToGCS(storagePath, buffer, mimetype);
      } else if (fileStoreIsLocal()) {
        await putFile(storagePath, buffer, mimetype);
      }

      const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const existing = await tx
          .select({ position: documents.position })
          .from(documents)
          .where(eq(documents.workspaceId, workspaceId));
        const nextPosition =
          existing.length === 0 ? 0 : Math.max(...existing.map((e) => e.position)) + 1;

        const [inserted] = await tx
          .insert(documents)
          .values({
            workspaceId,
            title: filename,
            format: mimeToDocumentFormat(mimetype),
            mimeType: mimetype,
            sizeBytes: buffer.length,
            storagePath,
            fileId,
            uploadedBy: userId,
            position: nextPosition,
            version: 1,
            updatedBy: userId,
          })
          .returning();

        return inserted as DocumentRow;
      });
      if (!created) return;
      return reply.status(201).send(toWire(created));
    }
  );

  /**
   * POST /workspaces/:workspaceId/documents/from-url — Sprint 3 (Work
   * Item A). "Click a PDF link → server fetches it safely → stores it
   * as a workspace document → auto-opens in the existing PdfViewer."
   *
   * Today, clicking a direct-PDF URL anywhere in the app navigates
   * same-tab and can kill the whole SPA (canvas/chat state lost). This
   * endpoint lets the client intercept that click, POST the URL here,
   * and get back a normal `documents` row it can open in a tab —
   * exactly like the upload endpoint above, except the bytes come
   * from a URL the server fetches instead of a multipart body.
   *
   * Security posture (defense-in-depth, in order):
   *   1. `assertUrlAllowed` + `createGuardedLookup` (via
   *      `fetchUrlAsPdf`) — the same SSRF guard the connector platform
   *      uses: https-only, no embedded creds, every redirect hop
   *      re-validated, DNS-pinned at connect time against rebinding.
   *   2. Content-Type validated as a real PDF (or octet-stream + a
   *      `.pdf`-suffixed URL) — a link that LOOKS like a PDF but
   *      resolves to an HTML page is rejected with a specific,
   *      honest `not_a_pdf` error, never silently stored as garbage.
   *   3. Streamed upload-limit cap (matches the upload endpoint's
   *      MAX_FILE_SIZE) — aborts mid-stream rather than buffering
   *      unbounded then checking.
   *
   * Rate-limited by the same per-workspace-per-hour counter the PDF
   * extract-region route uses (`fastify.extractionRateLimit`) — a
   * malicious page could otherwise spam this endpoint to abuse our
   * egress. This surface doesn't call a paid API, so we reuse the
   * existing limiter rather than standing up a new one.
   *
   * Auth: editor-or-higher, matching every other document-creating
   * endpoint in this file.
   */
  fastify.post<{ Params: { workspaceId: string }; Body: unknown }>(
    "/workspaces/:workspaceId/documents/from-url",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = createDocumentFromUrlSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ error: "invalid_request", details: parsed.error.flatten() });
      }
      const { url } = parsed.data;

      // Access gate BEFORE we touch the network — no reason to spend an
      // outbound fetch on a caller who can't even create documents in
      // this workspace. Sequential (not nested) withRLS calls, same
      // pattern as the connectors route's test-run gate.
      const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, userId, { minRole: "editor" })
      );
      if (!access) return;

      const limit = await fastify.extractionRateLimit.check(workspaceId);
      if (!limit.allowed) {
        if (limit.retryAfterSec !== undefined) {
          reply.header("Retry-After", String(limit.retryAfterSec));
        }
        return reply.status(429).send({
          error: "pdf_fetch_rate_limit_exceeded",
          used: limit.used,
          cap: limit.cap,
        });
      }

      // 1/2/3) SSRF-safe fetch + content-type + size validation.
      let fetched: Awaited<ReturnType<typeof fetchUrlAsPdf>>;
      try {
        fetched = await fetchUrlAsPdf(url, { maxBytes: MAX_FILE_SIZE });
      } catch (err) {
        if (isEgressGuardError(err)) {
          request.log.warn({ workspaceId, code: err.code }, "pdf_fetch_ssrf_blocked");
          return reply.status(400).send({ error: "ssrf_blocked", message: err.message });
        }
        if (err instanceof PdfFetchError) {
          const status =
            err.code === FILE_EXCEEDS_UPLOAD_LIMIT || err.code === "not_a_pdf" ? 400 : 502;
          return reply.status(status).send({
            error: err.code,
            message: err.message,
            ...(err.actualContentType ? { actualContentType: err.actualContentType } : {}),
          });
        }
        request.log.error({ err, workspaceId }, "pdf_fetch_unexpected_error");
        return reply
          .status(502)
          .send({ error: "fetch_failed", message: "Could not fetch the PDF" });
      }

      await fastify.extractionRateLimit.credit(workspaceId);

      const fileId = crypto.randomUUID();
      const storagePath = `workspaces/${workspaceId}/${Date.now()}-${fetched.filename}`;

      if (useGCS) {
        await uploadToGCS(storagePath, fetched.bytes, fetched.contentType);
      } else if (fileStoreIsLocal()) {
        await putFile(storagePath, fetched.bytes, fetched.contentType);
      }

      const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const existing = await tx
          .select({ position: documents.position })
          .from(documents)
          .where(eq(documents.workspaceId, workspaceId));
        const nextPosition =
          existing.length === 0 ? 0 : Math.max(...existing.map((e) => e.position)) + 1;

        const [inserted] = await tx
          .insert(documents)
          .values({
            workspaceId,
            title: fetched.filename,
            format: "pdf",
            mimeType: fetched.contentType,
            sizeBytes: fetched.bytes.length,
            storagePath,
            fileId,
            uploadedBy: userId,
            position: nextPosition,
            version: 1,
            updatedBy: userId,
          })
          .returning();

        return inserted as DocumentRow;
      });
      if (!created) return;
      return reply.status(201).send(toWire(created));
    }
  );

  // GET /documents/:docId — read a single document (metadata only).
  fastify.get<{ Params: { docId: string } }>("/documents/:docId", auth, async (request, reply) => {
    const { docId } = request.params;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
        .limit(1);

      if (!row) return reply.status(404).send({ error: "document_not_found" });

      const access = await requireWorkspaceAccess(tx, reply, row.workspaceId, userId);
      if (!access) return;
      const [sheet] =
        row.format === "xlsx"
          ? await tx
              .select({ id: simplesheets.documentId })
              .from(simplesheets)
              .where(eq(simplesheets.documentId, row.id))
              .limit(1)
          : [];

      return reply.send(withSheetMark(toWire(row as DocumentRow), !!sheet));
    });
  });

  // POST /documents/:docId/duplicate — copy one document within its
  // current workspace. The duplicate lands at the end of the sidebar.
  fastify.post<{ Params: { docId: string } }>(
    "/documents/:docId/duplicate",
    auth,
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [source] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), isNull(documents.deletedAt)))
          .limit(1);

        if (!source) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        const access = await requireWorkspaceAccess(tx, reply, source.workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        // A simpledoc lives in its `simple_docs` row, not in storage: the copy gets its own row with the same
        // content (B-6: a copy with only a `documents` row opened empty). Moe's section marks stay with the original.
        if (source.format === "simpledoc") {
          const [body] = await tx
            .select({ yjsState: simpleDocs.yjsState })
            .from(simpleDocs)
            .where(eq(simpleDocs.documentId, source.id))
            .limit(1);
          if (!body) {
            reply.status(404).send({ error: "document_not_found" });
            return null;
          }
          return (await createSimpleDocRow(tx, {
            workspaceId: source.workspaceId,
            userId,
            title: duplicateDocumentTitle(source.title),
            yjsState: new Uint8Array(body.yjsState),
          })) as DocumentRow;
        }

        return (await duplicateStoredDocument(tx, source, userId)) as DocumentRow;
      });
      if (!created) return;
      return reply.status(201).send(toWire(created));
    }
  );

  // PATCH /documents/:docId — update title / fileId / position.
  // Sprint 12.5h: the brief's per-format rename test exercises this
  // path for every document format. The handler is format-agnostic
  // — extension preservation lives in the upload-time MIME check
  // and the storage_path stored on the row, neither of which a
  // rename touches.
  fastify.patch<{ Params: { docId: string } }>(
    "/documents/:docId",
    auth,
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = updateDocumentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 404/400/403/409 reply + `return null`; the updated row returns
      // post-commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, docId))
          .limit(1);

        if (!existing) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        if (existing.deletedAt !== null) {
          // Renaming a deleted row would surface a phantom title in
          // the recovery panel — block it. Restore-then-rename is
          // the intended flow.
          reply.status(400).send({ error: "document_deleted" });
          return null;
        }

        const access = await requireWorkspaceAccess(tx, reply, existing.workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        // Optimistic-concurrency: client sends the version it last
        // saw; server rejects if its version has advanced past that.
        // Sprint 12.5h: version is now optional — metadata-only
        // PATCHes (rename, position) auto-increment on the server
        // side because they have no meaningful "I read row vN"
        // baseline. The OnlyOffice save pipeline still sends an
        // explicit version (it does have a baseline) and gets the
        // 409 conflict semantics.
        const nextVersion =
          parsed.data.version === undefined
            ? existing.version + 1
            : (() => {
                if (existing.version >= parsed.data.version!) {
                  return null;
                }
                return parsed.data.version!;
              })();
        if (nextVersion === null) {
          reply.status(409).send({
            error: "version_conflict",
            serverVersion: existing.version,
          });
          return null;
        }

        const updates: Partial<typeof documents.$inferInsert> = {
          version: nextVersion,
          updatedAt: new Date(),
          updatedBy: userId,
        };
        // A simpleslides deck Moe is changing keeps its name until the change lands (its cover is drawn from it), and
        // renaming draws the deck again as a new version: never over someone else's check-out (lib/documents/rename.ts).
        if (parsed.data.title !== undefined && existing.format === "simpleslides") {
          const held = await deckRenameHeld(fastify, docId, userId);
          if (held) {
            reply.status(409).send(held.body);
            return null;
          }
        }
        if (parsed.data.title !== undefined) {
          // Extension locking for uploaded files lives in resolveRenamedTitle (a simple.doc has no extension, and
          // only a real one is locked — Sprint 13 A2 + the 2026-10-06 "cannot delete the title tail" bug).
          const nextTitle = resolveRenamedTitle(existing, parsed.data.title);
          if (nextTitle === null) {
            reply.status(400).send({ error: "title_empty_after_trim" });
            return null;
          }
          updates.title = nextTitle;
        }
        if (parsed.data.fileId !== undefined) updates.fileId = parsed.data.fileId;
        if (parsed.data.position !== undefined) updates.position = parsed.data.position;

        const [updated] = await tx
          .update(documents)
          .set(updates)
          .where(eq(documents.id, docId))
          .returning();

        if (!updated) {
          // Race: the doc was deleted by another session between the
          // existence check above and this UPDATE (0 rows matched). Without
          // this guard `saved` falls through falsy with NOTHING sent — the
          // client hangs instead of getting a 404 (FIXES-AUDIT-2026-07-10 PR
          // 2 rider).
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        return updated as DocumentRow;
      });
      if (!saved) return;
      // A simpleslides deck renamed: its cover and every page's marker take the new title too (a new version), and the
      // reply is the row as that left it.
      if (saved.format === "simpleslides" && parsed.data.title !== undefined) {
        const now = await redrawRenamedDeck(fastify, { userId, orgId }, saved, request.log);
        if (now) return reply.send(toWire(now as DocumentRow));
      }
      return reply.send(toWire(saved));
    }
  );

  // PATCH /documents/:docId/move — move a document between workspaces.
  fastify.patch<{ Params: { docId: string } }>(
    "/documents/:docId/move",
    auth,
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = moveDocumentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { targetWorkspaceId, position } = parsed.data;
      let movedFrom: string | null = null;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 404/400/403 reply + `return null`; the moved (or unchanged) row returns
      // post-commit and is serialized then.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, docId))
          .limit(1);

        if (!existing) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        if (existing.deletedAt !== null) {
          reply.status(400).send({ error: "document_deleted" });
          return null;
        }

        movedFrom = existing.workspaceId;
        if (existing.workspaceId === targetWorkspaceId && position === undefined) {
          return existing as DocumentRow;
        }

        const sourceAccess = await requireWorkspaceAccess(tx, reply, existing.workspaceId, userId, {
          minRole: "editor",
        });
        if (!sourceAccess) return null;

        const targetAccess = await requireWorkspaceAccess(tx, reply, targetWorkspaceId, userId, {
          minRole: "editor",
        });
        if (!targetAccess) return null;

        const targetDocs = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.workspaceId, targetWorkspaceId), isNull(documents.deletedAt)))
          .orderBy(asc(documents.position), asc(documents.createdAt));
        const insertIndex =
          position === undefined ? targetDocs.length : Math.min(position, targetDocs.length);
        const now = new Date();

        for (let i = insertIndex; i < targetDocs.length; i++) {
          await tx
            .update(documents)
            .set({ position: i + 1, updatedAt: now, updatedBy: userId })
            .where(eq(documents.id, targetDocs[i].id));
        }

        const [updated] = await tx
          .update(documents)
          .set({
            workspaceId: targetWorkspaceId,
            position: insertIndex,
            version: existing.version + 1,
            updatedAt: now,
            updatedBy: userId,
          })
          .where(eq(documents.id, docId))
          .returning();

        if (!updated) {
          // Race: the doc was deleted by another session between the
          // existence check above and this UPDATE (0 rows matched). Without
          // this guard `saved` falls through falsy with NOTHING sent — the
          // client hangs instead of getting a 404 (FIXES-AUDIT-2026-07-10 PR
          // 2 rider).
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }

        const sourceDocs = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.workspaceId, existing.workspaceId), isNull(documents.deletedAt)))
          .orderBy(asc(documents.position), asc(documents.createdAt));

        for (let i = 0; i < sourceDocs.length; i++) {
          await tx
            .update(documents)
            .set({ position: i, updatedAt: now, updatedBy: userId })
            .where(eq(documents.id, sourceDocs[i].id));
        }

        return updated as DocumentRow;
      });
      if (!saved) return;
      // A simpleslides deck moved to another workspace: its kit is read by workspace and id, so it goes too (the copy
      // in the old workspace's versions folder stays with the versions that point there).
      if (saved.format === "simpleslides" && saved.workspaceId !== movedFrom)
        await carryKit(
          { workspaceId: movedFrom!, documentId: saved.id },
          { workspaceId: saved.workspaceId, documentId: saved.id },
          saved.storagePath
        ).catch((err) =>
          request.log.warn({ err, docId: saved.id }, "simpleslides kit not carried")
        );
      return reply.send(toWire(saved));
    }
  );

  fastify.delete<{ Params: { docId: string } }>(
    "/documents/:docId",
    auth,
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 404/403 reply + `return false`; the 204 waits for the commit.
      const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, docId))
          .limit(1);

        if (!existing) {
          reply.status(404).send({ error: "document_not_found" });
          return false;
        }

        const access = await requireWorkspaceAccess(tx, reply, existing.workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return false;

        if (existing.deletedAt === null) {
          await tx
            .update(documents)
            .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: userId })
            .where(eq(documents.id, docId));
        }
        return true;
      });
      if (!ok) return;
      // The row is in the bin; the editor sockets for it are not. Close
      // this instance's, after the commit so the reconnect they make
      // finds the deleted row and is refused. Best-effort by contract —
      // `closeSimpledocConnections` swallows its own failures, and a
      // socket on another instance is out of reach by design (see its
      // header): what stops those is the store guard, not this call.
      closeSimpledocConnections(fastify, [docId]);
      return reply.status(204).send();
    }
  );

  // POST /documents/:docId/restore — restore from soft-delete.
  fastify.post<{ Params: { docId: string } }>(
    "/documents/:docId/restore",
    auth,
    async (request, reply) => {
      const { docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 404/400/403 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(eq(documents.id, docId))
          .limit(1);

        if (!existing) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        if (existing.deletedAt === null) {
          reply.status(400).send({ error: "document_not_deleted" });
          return null;
        }

        const access = await requireWorkspaceAccess(tx, reply, existing.workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        await tx
          .update(documents)
          .set({ deletedAt: null, updatedAt: new Date(), updatedBy: userId })
          .where(eq(documents.id, docId));

        return {
          id: docId,
          workspaceId: existing.workspaceId,
          restoredAt: new Date().toISOString(),
        };
      });
      if (!saved) return;
      return reply.status(200).send(saved);
    }
  );

  /**
   * PATCH /workspaces/:workspaceId/documents/reorder — Sprint 38c.
   *
   * Bulk-reorder the workspace's documents sidebar. The client sends
   * `{ documentIds: [...] }` representing the new top-to-bottom
   * order; the server rewrites each row's `position` column to its
   * array index in a single transaction.
   *
   * Validation:
   *   - Auth + editor-or-higher (matches per-doc PATCH posture; a
   *     viewer who can read the list shouldn't be able to rearrange it).
   *   - Every id must be a live document in this workspace. We do
   *     NOT silently drop unknown ids — a partial write would leave
   *     gaps in the order and the panel would re-render with rows
   *     in the wrong place. Reject 400 if the set doesn't match.
   *   - Soft-deleted rows are excluded by the membership check, so
   *     a reorder payload that references a recently-deleted doc
   *     fails fast rather than reviving it accidentally.
   *
   * Concurrency: the update runs inside the same transaction as the
   * membership check, and `position` is a simple int (no
   * optimistic-concurrency token here — the operation is fully
   * destructive of prior ordering by design). Two analysts dragging
   * simultaneously: last write wins, which matches every other
   * "rearrange the sidebar" affordance the user encounters.
   */
  fastify.patch<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/documents/reorder",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = reorderDocumentsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { documentIds } = parsed.data;

      // Reject duplicate ids — a duplicate would collapse two
      // distinct rows onto the same position and the sidebar would
      // render a phantom-missing row after the next reload.
      const seen = new Set<string>();
      for (const id of documentIds) {
        if (seen.has(id)) {
          return reply.status(400).send({ error: "duplicate_document_id" });
        }
        seen.add(id);
      }

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403/400 reply + `return null`; a client re-reading the sidebar order
      // right after 200 must see the new positions (exact sibling of the
      // original workspace-order prod bug this pattern was built to fix).
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        // Membership check: every id in the payload must be a live
        // document in this workspace. Loaded in one query (rather
        // than N point-lookups) so the validation cost stays O(1)
        // round-trips regardless of list length.
        const existing = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt),
              inArray(documents.id, documentIds)
            )
          );

        if (existing.length !== documentIds.length) {
          reply.status(400).send({
            error: "documents_mismatch",
            expected: documentIds.length,
            found: existing.length,
          });
          return null;
        }

        // Rewrite positions to match the requested order. One UPDATE
        // per row inside the transaction — for sidebar-scale lists
        // (≤500 docs) this is fast enough and avoids the complexity
        // of a CASE-WHEN bulk update. The RLS policy and workspace
        // filter already gate access.
        const now = new Date();
        for (let i = 0; i < documentIds.length; i++) {
          await tx
            .update(documents)
            .set({ position: i, updatedAt: now, updatedBy: userId })
            .where(and(eq(documents.id, documentIds[i]), eq(documents.workspaceId, workspaceId)));
        }

        return { workspaceId, count: documentIds.length };
      });
      if (!saved) return;
      return reply.send(saved);
    }
  );

  /**
   * DELETE /workspaces/:workspaceId/recently-deleted — Sprint 25.7.
   *
   * Permanent empty-trash for an analyst (manual counterpart to the
   * Sprint 13 (E2) admin-only `hard-delete-sweep` cron). Hard-deletes
   * every soft-deleted document in the workspace's recently-deleted
   * window (last 30 days). Returns `{ deleted: N }`.
   *
   * Why a separate manual endpoint vs. the existing admin sweep:
   *   - The admin sweep is org-wide / cross-tenant (BYPASSRLS,
   *     adminDb) and only operates on rows older than `olderThanDays`.
   *   - The analyst-facing button needs to clear THIS workspace
   *     immediately, including just-deleted rows. RLS-respecting
   *     scoped path; only documents the caller can see go away.
   *
   * Auth: editor-or-higher (same posture as the per-doc soft-delete).
   * Viewers can read the trash list but not empty it.
   */
  fastify.delete<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/recently-deleted",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const cutoff = sql`NOW() - INTERVAL '30 days'`;

        const removed = await tx
          .delete(documents)
          .where(
            and(
              eq(documents.workspaceId, workspaceId),
              isNotNull(documents.deletedAt),
              gt(documents.deletedAt, cutoff)
            )
          )
          .returning({ id: documents.id });

        request.log.info(
          {
            event: "empty_trash",
            workspaceId,
            deletedCount: removed.length,
          },
          "workspace_trash_emptied"
        );

        return { deleted: removed.length, ids: removed.map((r) => r.id) };
      });
      if (!saved) return;
      // Same close as the per-document delete. These rows were already
      // soft-deleted, so a socket opened after that was refused — but
      // one opened BEFORE it, on this instance, is still here (the soft
      // delete may have been served by a different instance), and the
      // row it holds is now gone for good.
      closeSimpledocConnections(fastify, saved.ids);
      return reply.send({ deleted: saved.deleted });
    }
  );

  // GET /workspaces/:workspaceId/recently-deleted — Sprint 12.5h:
  // single-table list. Pre-12.5h this merged documents + files;
  // after unification there's just one source. The wire shape
  // collapses too: every recovery row is `{ kind: "document", ... }`
  // (the kind field stays for forward-compat on the recovery panel).
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/recently-deleted",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const cutoff = sql`NOW() - INTERVAL '30 days'`;

        const rows = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, workspaceId),
              isNotNull(documents.deletedAt),
              gt(documents.deletedAt, cutoff)
            )
          )
          .orderBy(desc(documents.deletedAt));

        return reply.send({
          documents: rows.map((r) => ({
            kind: "document" as const,
            id: r.id,
            workspaceId: r.workspaceId,
            title: r.title,
            format: r.format,
            mimeType: r.mimeType,
            sizeBytes: r.sizeBytes,
            deletedAt: r.deletedAt!.toISOString(),
          })),
          // Sprint 12.5h: empty `files` array kept for one release as
          // a backwards-compat shim. The recovery-panel rewrite
          // below drops the merge logic; once it's deployed and any
          // older clients have refreshed, this field can go.
          files: [] as Array<never>,
        });
      });
    }
  );

  /* ── Bytes ───────────────────────────────────────────────────── */

  // PUT /workspaces/:workspaceId/documents/:docId/content — replace
  // the GCS object body in place. Used by:
  //   * SuperDoc / OnlyOffice autosave → replaces the DOCX bytes
  //   * Univer xlsx autosave → replaces the XLSX bytes
  // Mime-type consistency is enforced so a buggy save can't sneak
  // a different format into the same row.
  fastify.put<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/content",
    auth,
    async (request, reply) => {
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const data = await request.file();
      if (!data) return reply.status(400).send({ error: "no_file_provided" });

      const { mimetype, file } = data;

      const chunks: Buffer[] = [];
      for await (const chunk of file) {
        chunks.push(chunk as Buffer);
      }
      const buffer = Buffer.concat(chunks);
      if (buffer.length > MAX_FILE_SIZE) {
        return reply.status(400).send({ error: FILE_EXCEEDS_UPLOAD_LIMIT });
      }

      const existing = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return row;
      });
      if (!existing) return;

      if (mimetype !== existing.mimeType) {
        return reply
          .status(400)
          .send({ error: `mime_mismatch: expected ${existing.mimeType}, got ${mimetype}` });
      }

      // First-save case: existing.storagePath is null. Allocate a
      // fresh path + fileId and bind them to the row.
      let storagePath = existing.storagePath;
      let fileId = existing.fileId;
      if (!storagePath || !fileId) {
        fileId = crypto.randomUUID();
        storagePath = `workspaces/${workspaceId}/${Date.now()}-${existing.title}`;
      }

      if (useGCS) {
        await uploadToGCS(storagePath, buffer, mimetype);
      }

      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [updated] = await tx
          .update(documents)
          .set({
            sizeBytes: buffer.length,
            storagePath,
            fileId,
            updatedAt: new Date(),
            updatedBy: userId,
          })
          .where(eq(documents.id, docId))
          .returning();
        return updated;
      });

      noteUserFirst(fastify.db, request.log, userId, "edit");
      return reply.send({
        ok: true,
        docId,
        sizeBytes: result.sizeBytes,
        savedAt: new Date().toISOString(),
      });
    }
  );

  // GET /workspaces/:workspaceId/documents/:docId/versions/:n/content — an earlier version of a Word, Excel or
  // PowerPoint file (file_versions, K7), for anyone who can read the file: the change card's "Earlier version" (decks
  // S4). Read under the caller's RLS (file_versions is member-readable, migration 0134).
  fastify.get<{ Params: { workspaceId: string; docId: string; n: string } }>(
    "/workspaces/:workspaceId/documents/:docId/versions/:n/content",
    auth,
    async (request, reply) => {
      const { workspaceId, docId } = request.params;
      const n = Number(request.params.n);
      if (!Number.isInteger(n) || n < 1 || !/^[0-9a-f-]{36}$/i.test(docId))
        return reply.status(404).send({ error: "version_not_found" });
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;
      const found = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;
        const [doc] = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.id, docId),
              eq(documents.workspaceId, workspaceId),
              isNull(documents.deletedAt)
            )
          );
        const [v] = doc
          ? await tx
              .select()
              .from(fileVersions)
              .where(and(eq(fileVersions.documentId, docId), eq(fileVersions.n, n)))
              .limit(1)
          : [];
        if (!doc || !v) {
          reply.status(404).send({ error: "version_not_found" });
          return null;
        }
        return { doc, v };
      });
      if (!found) return;
      const { doc, v } = found;
      if (isDownloadClick(request)) {
        noteUserFirst(fastify.db, request.log, userId, "export");
        noteCopyExported(fastify, request.log, userId, doc.id);
      }
      // A deck's version is read with its pictures (pictures.ts): their bytes, as data: URIs, for the viewer's frame.
      if (doc.format === "simpleslides") {
        const deck = deckOf(await getFile(v.storagePath));
        if (!deck) return reply.status(404).send({ error: "version_not_found" });
        reply.header("cache-control", "private, no-store");
        return reply.send(await withPictureSrcs(doc.workspaceId, doc.id, deck));
      }
      const dot = doc.title.lastIndexOf(".");
      const title =
        dot > 0
          ? `${doc.title.slice(0, dot)} (version ${n})${doc.title.slice(dot)}`
          : `${doc.title} (version ${n})`;
      await streamDocumentBytes(request, reply, {
        id: `${doc.id}-v${n}`,
        storagePath: v.storagePath,
        mimeType: doc.mimeType,
        title,
        updatedAt: v.createdAt,
      });
    }
  );

  // GET /workspaces/:workspaceId/documents/:docId/content — stream
  // the GCS object body. Replaces the old /files/:fileId/content.
  fastify.get<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/content",
    auth,
    async (request, reply) => {
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const doc = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;

        const [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return row;
      });
      if (!doc) return;
      if (isDownloadClick(request)) {
        noteUserFirst(fastify.db, request.log, userId, "export");
        noteCopyExported(fastify, request.log, userId, doc.id);
      }

      await streamDocumentBytes(request, reply, doc);
    }
  );

  // GET /workspaces/:workspaceId/documents/:docId/signed-url —
  // 7-day signed URL for image documents (so <img> tags can render
  // without re-streaming through our Bearer-authenticated endpoint).
  fastify.get<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/signed-url",
    auth,
    async (request, reply) => {
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const doc = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;

        const [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return row;
      });
      if (!doc) return;

      if (doc.format !== "image") {
        return reply.status(400).send({ error: "signed_url_only_for_image_documents" });
      }
      if (!doc.storagePath) {
        return reply.status(404).send({ error: "document_has_no_content_yet" });
      }
      if (!useGCS) {
        return reply.status(501).send({ error: "signed_urls_require_gcs" });
      }

      const { Storage } = await import("@google-cloud/storage");
      const storage = new Storage();
      const gcsFile = storage.bucket(BUCKET_NAME).file(doc.storagePath);

      const expiresMs = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7d
      const [url] = await gcsFile.getSignedUrl({
        version: "v4",
        action: "read",
        expires: expiresMs,
      });

      return { url, expiresAt: new Date(expiresMs).toISOString() };
    }
  );

  // POST /workspaces/:workspaceId/documents/:docId/extract-tables —
  // structural pdf-parse table extraction. PDFs only.
  fastify.post<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/extract-tables",
    auth,
    async (request, reply) => {
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const doc = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;

        const [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return row;
      });
      if (!doc) return;

      if (doc.format !== "pdf") {
        return reply.status(400).send({ error: "table_extraction_only_for_pdf" });
      }
      if (!doc.storagePath) {
        return reply.status(404).send({ error: "document_has_no_content_yet" });
      }
      if (!useGCS) {
        return reply.status(501).send({ error: "table_extraction_requires_gcs" });
      }

      const { Storage } = await import("@google-cloud/storage");
      const storage = new Storage();
      const gcsFile = storage.bucket(BUCKET_NAME).file(doc.storagePath);

      const [exists] = await gcsFile.exists();
      if (!exists) return reply.status(404).send({ error: "document_not_found_in_storage" });

      const [buffer] = await gcsFile.download();

      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: new Uint8Array(buffer) });

      try {
        const tableResult = await parser.getTable();

        const tables = tableResult.pages.flatMap((page) =>
          page.tables
            .filter((t) => t.length >= 2)
            .map((table) => {
              const headerRow = table[0];
              const columns = headerRow.map((name, i) => ({
                id: `c${i}`,
                name: name.trim() || `Column ${i + 1}`,
                type: "text" as const,
              }));
              const rows = table.slice(1).map((row) => {
                const cells: Record<string, string> = {};
                columns.forEach((col, ci) => {
                  cells[col.id] = (row[ci] || "").trim();
                });
                return { id: crypto.randomUUID(), cells };
              });
              return { columns, rows, pageNumber: page.num };
            })
        );

        await parser.destroy();

        return reply.send({
          fileName: doc.title,
          tables,
          tableCount: tables.length,
        });
      } catch (err) {
        await parser.destroy().catch(() => {});
        // M-1: the library message went straight to the client, and was
        // not logged anywhere. Log it server-side (where it is useful)
        // and return a stable opaque code (which is all the client
        // needs) — `fastify.setErrorHandler` already does this for
        // THROWN 5xx, but a catch-and-`reply.send` bypasses it.
        request.log.error({ err, workspaceId, docId }, "document_table_extraction_failed");
        return reply.status(500).send({ error: "table_extraction_failed" });
      }
    }
  );

  /* ── PDF box-select region extraction (Sprint 15) ──────────────
   *
   * POST /workspaces/:workspaceId/documents/:docId/extract-region
   *
   * Region-bounded extraction via Document AI Form Parser. The
   * client posts a 1-indexed page number + bbox (PDF point space,
   * top-left origin) + kind ("table" or "image"). The route:
   *
   *   1. Validates the body via extractRegionRequestSchema.
   *   2. Verifies workspace access + document is a PDF.
   *   3. Enforces the per-workspace per-hour extraction rate limit.
   *   4. Downloads the PDF from GCS.
   *   5. Slices to the target page (pdf-lib, pure JS — no Cairo).
   *   6. Reads page dimensions + normalizes bbox to 0–1.
   *   7. For kind="table": calls Document AI Form Parser with the
   *      sliced page, filters returned tables by bbox intersection.
   *   8. For kind="image": crops the sliced page to the bbox first,
   *      then calls Document AI; returns the rendered page image
   *      (which IS the bbox region because input was pre-cropped).
   *      Uploads the PNG to GCS at workspaces/{wsid}/extracted-
   *      regions/{uuid}.png and returns a signed URL.
   *   9. Inserts a pdf_extractions row + a moe_citations edge for
   *      the synthesized source id (so existing block badge code
   *      "just works" without change).
   *  10. Returns the structured response.
   *
   * Cost: ~$0.03/call at Document AI Form Parser Standard tier.
   * Recorded on the pdf_extractions row + the Langfuse OTEL span,
   * and metered onto the billing spine (metered_usage_events + an
   * immediate credit-ledger settlement) the moment the Document AI
   * call succeeds — repo-review C3 closed the gap where this paid
   * surface was guarded only by the rate limiter. */
  fastify.post<{
    Params: { workspaceId: string; docId: string };
    Body: unknown;
  }>("/workspaces/:workspaceId/documents/:docId/extract-region", auth, async (request, reply) => {
    const { workspaceId, docId } = request.params;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // 1. Body validation — Zod runs through the shared schema so
    // a drift between client + server surfaces here, not at
    // Document AI's strict parser.
    const parsedBody = extractRegionRequestSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.status(400).send({
        error: "invalid_request",
        details: parsedBody.error.issues,
      });
    }
    const { page, bbox: bboxPoints, kind } = parsedBody.data;

    // 2. Document access + format check inside the RLS context.
    // minRole=editor: extraction writes to GCS + DB, so a
    // viewer-role member should NOT be able to incur Document
    // AI cost on the workspace owner's bill.
    const doc = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
        minRole: "editor",
      });
      if (!access) return null;

      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
      if (!row) {
        reply.status(404).send({ error: "document_not_found" });
        return null;
      }
      return row;
    });
    if (!doc) return;

    if (doc.format !== "pdf") {
      return reply
        .status(400)
        .send({ error: "extract_region_only_for_pdf", actualFormat: doc.format });
    }
    if (!doc.storagePath) {
      return reply.status(404).send({ error: "document_has_no_content_yet" });
    }
    if (!useGCS) {
      return reply.status(501).send({ error: "extract_region_requires_gcs" });
    }

    // 3. Rate limit. Hard ceiling at 30 extractions / wsid / hour
    // bounds Document AI cost at <$1.50/wsid/hour worst case
    // before Sprint 16's credit metering ships.
    const limit = await fastify.extractionRateLimit.check(workspaceId);
    if (!limit.allowed) {
      if (limit.retryAfterSec !== undefined) {
        reply.header("Retry-After", String(limit.retryAfterSec));
      }
      return reply.status(429).send({
        error: "extraction_rate_limit_exceeded",
        used: limit.used,
        cap: limit.cap,
      });
    }

    // 3b. The credit gate, up front like every paid path (launch A-N5, review B1): a company with no shared balance
    // is told who sets it up, an empty balance is told so, and nothing is spent.
    if (
      !(await standaloneCreditGate(
        fastify,
        reply,
        userId,
        orgId,
        1,
        request.authUser!.activeOrgRole ?? null
      ))
    )
      return;

    // 4. Download the PDF from GCS. Mirror the extract-tables
    // route's pattern (lazy-import Storage, read-stream the
    // object). Sprint 15 sends only sliced pages downstream so
    // the full bytes only travel within the API's region.
    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const gcsFile = storage.bucket(BUCKET_NAME).file(doc.storagePath);
    const [exists] = await gcsFile.exists();
    if (!exists) {
      return reply.status(404).send({ error: "document_not_found_in_storage" });
    }
    const [pdfBuffer] = await gcsFile.download();
    const pdfBytes = new Uint8Array(pdfBuffer);

    // 5. Validate page in range; read dims for normalization.
    let pageDims: { widthPt: number; heightPt: number };
    try {
      pageDims = await readPageDimensions(pdfBytes, page);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "page_dim_read_failed";
      if (msg.includes("page_out_of_range")) {
        return reply.status(400).send({ error: "page_out_of_range" });
      }
      return reply.status(500).send({ error: msg });
    }

    // Convert client bbox (PDF points) → normalized 0–1 form.
    const bboxNorm = normalizeBbox(bboxPoints, pageDims);

    addSpanAttributes({
      "pdf_extract.workspace_id": workspaceId,
      "pdf_extract.document_id": docId,
      "pdf_extract.page": page,
      "pdf_extract.kind": kind,
      "pdf_extract.bbox_x0": bboxNorm.x0,
      "pdf_extract.bbox_y0": bboxNorm.y0,
      "pdf_extract.bbox_x1": bboxNorm.x1,
      "pdf_extract.bbox_y1": bboxNorm.y1,
    });

    // 6/7/8. Slice + (crop if image) + Document AI call.
    let costUsd = 0;
    let tableShape: ExtractedTableShape | null = null;
    let imageOutput: {
      bytes: Uint8Array;
      widthPx: number;
      heightPx: number;
      gcsPath: string;
    } | null = null;

    // C3 (repo-review 2026-07-02) — Document AI is a paid call; put it
    // on the billing spine the moment it succeeds. Extraction is not
    // inside a moe_run, so this records + settles a standalone metered
    // event against the user's billing account (org pool preferred,
    // same resolution as the chat path). Fires in BOTH kinds and before
    // the no-tables-matched early return — Google bills the page scan
    // whether or not a table intersected the analyst's box. Metering
    // failures are logged loudly but never block returning the
    // extraction the analyst already paid Google for.
    const meterExtraction = async (docaiCostUsd: number): Promise<void> => {
      // Fixed key, generated once — reused verbatim on #19's retry attempt
      // so a retry can't double-charge (recordAndSettleStandaloneUsage
      // checks settledLedgerId before debiting a repeated key).
      const idempotencyKey = `docai_extract:${crypto.randomUUID()}`;
      await withMeteringRetry(
        () =>
          withRLS(fastify.db, { userId, orgId }, (tx) =>
            recordAndSettleStandaloneUsage(
              tx,
              {
                idempotencyKey,
                userId,
                orgId,
                workspaceId,
                provider: "google_document_ai",
                tool: "pdf_extract",
                operation: "docai.extract",
                units: { pages: 1 },
                providerCostUsd: docaiCostUsd,
                action: "pdf_extract",
                description: "PDF region extraction (Document AI)",
                metadata: { documentId: docId, page, kind },
              },
              { ensureAccount: fastify.ensureUserBillingAccount }
            )
          ),
        {
          site: "documents.meterExtraction",
          operation: "docai.extract",
          providerCostUsd: docaiCostUsd,
          idempotencyKey,
          workspaceId,
        },
        fastify.log
      );
    };

    try {
      if (kind === "table") {
        const slicedPdf = await slicePage(pdfBytes, page);
        const docaiResult = await extractTablesFromSinglePage(slicedPdf);
        costUsd = docaiResult.costUsd;
        await meterExtraction(costUsd);
        // Document AI returns ALL tables on the page; we keep
        // the first one whose bbox intersects the user's
        // selection. Sprint 15 ships single-table-per-region
        // semantics; multi-table-per-region is a 15.X.N follow-up.
        const matched = pickTableForBbox(docaiResult.tables, bboxNorm);
        if (!matched) {
          // Tell the client that no tables were detected in the
          // selected region; the preview UI then suggests
          // re-drawing or switching to kind="image".
          await fastify.extractionRateLimit.credit(workspaceId);
          return reply.status(200).send({
            kind: "table" as const,
            extractionId: crypto.randomUUID(),
            sourceId: "p0",
            pageNumber: page,
            bboxNormalized: bboxNorm,
            columns: [],
            rows: [],
            costUsd,
            warning: "no_tables_detected_in_region",
          });
        }
        tableShape = matched;
      } else {
        // kind === "image"
        const croppedPdf = await slicePageAndCrop(pdfBytes, page, bboxNorm);
        const docaiResult = await extractImageFromSinglePage(croppedPdf);
        costUsd = docaiResult.costUsd;
        await meterExtraction(costUsd);

        // Upload the rendered image to GCS so the canvas block
        // has a stable reference. Storage path format:
        //   workspaces/{wsid}/extracted-regions/{uuid}.png
        const imageId = crypto.randomUUID();
        const gcsImagePath = `workspaces/${workspaceId}/extracted-regions/${imageId}.png`;
        await storage
          .bucket(BUCKET_NAME)
          .file(gcsImagePath)
          .save(Buffer.from(docaiResult.bytes), {
            metadata: { contentType: "image/png" },
            resumable: false,
          });

        imageOutput = {
          bytes: docaiResult.bytes,
          widthPx: docaiResult.widthPx,
          heightPx: docaiResult.heightPx,
          gcsPath: gcsImagePath,
        };
      }
    } catch (err) {
      if (err instanceof DocumentAiNotConfiguredError) {
        // Deployment misconfiguration — the detail names env vars and
        // processor ids. Operators read it in the log, not the client.
        fastify.log.error({ err }, "documentai_not_configured");
        return reply.status(501).send({ error: err.code });
      }
      if (err instanceof DocumentAiCallError) {
        fastify.log.error({ err }, "documentai_call_failed");
        return reply.status(502).send({ error: err.code });
      }
      throw err;
    }

    // 9. Insert pdf_extractions + moe_citations edge. Synthesize
    // the source id by taking the next p\d+ id for this workspace.
    const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Pick next source_id for this workspace by counting
      // existing rows and adding 1. Race-safe under the unique
      // index (workspace_id, source_id); on collision we'd
      // bubble a 500 which is acceptable for the rate-limited
      // extract surface.
      const existing = await tx
        .select({ count: sql<number>`count(*)` })
        .from(pdfExtractions)
        .where(eq(pdfExtractions.workspaceId, workspaceId));
      const nextN = Number(existing[0]?.count ?? 0) + 1;
      const sourceId = `p${nextN}`;

      const [inserted] = await tx
        .insert(pdfExtractions)
        .values({
          workspaceId,
          documentId: docId,
          pageNumber: page,
          bbox: bboxNorm,
          kind,
          sourceId,
          gcsPath: imageOutput?.gcsPath ?? null,
          costUsd: costUsd.toFixed(6),
          extractedBy: userId,
        })
        .returning();

      return inserted;
    });
    if (!result) {
      return reply.status(500).send({ error: "extraction_persist_failed" });
    }

    await fastify.extractionRateLimit.credit(workspaceId);

    // 10. Return the structured response.
    if (kind === "table" && tableShape) {
      return reply.status(200).send({
        kind: "table" as const,
        extractionId: result.id,
        sourceId: result.sourceId,
        pageNumber: page,
        bboxNormalized: bboxNorm,
        columns: tableShape.columns,
        rows: tableShape.rows,
        costUsd,
      });
    }

    if (kind === "image" && imageOutput) {
      // Generate a signed URL valid for 1 hour. The client
      // re-fetches via the documents/:docId/content endpoint
      // pattern when this expires.
      const expiresMs = Date.now() + 60 * 60 * 1000;
      const [signedUrl] = await storage.bucket(BUCKET_NAME).file(imageOutput.gcsPath).getSignedUrl({
        version: "v4",
        action: "read",
        expires: expiresMs,
      });
      return reply.status(200).send({
        kind: "image" as const,
        extractionId: result.id,
        sourceId: result.sourceId,
        pageNumber: page,
        bboxNormalized: bboxNorm,
        gcsPath: imageOutput.gcsPath,
        signedUrl,
        signedUrlExpiresAt: new Date(expiresMs).toISOString(),
        widthPx: imageOutput.widthPx,
        heightPx: imageOutput.heightPx,
        costUsd,
      });
    }

    // Defensive: should be unreachable if validation worked.
    return reply.status(500).send({ error: "extraction_invariant_violation" });
  });

  /* ── OnlyOffice ─────────────────────────────────────────────── */

  // GET /workspaces/:workspaceId/documents/:docId/onlyoffice-config
  fastify.get<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/onlyoffice-config",
    auth,
    async (request, reply) => {
      if (!ONLYOFFICE_ENABLED) {
        return reply.status(404).send({ error: "onlyoffice_disabled" });
      }
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Sprint 12.5h legacy-canvas-block compat: pre-unification,
      // canvas "file" blocks persisted `data.fileId = files.id`. After
      // migration 0017 those values became `documents.file_id` (kept
      // verbatim during backfill). New blocks store `data.fileId =
      // documents.id`. The two universes overlap on legacy data and
      // would 404 if we required the path param to match documents.id
      // exactly. Look up by id first; if no match, fall back to
      // looking up by file_id. This is the cutover window — once
      // canvas_states.blocks is migrated (filed as 12.5h.X.5),
      // this fallback can be dropped.
      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;

        let [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          [row] = await tx
            .select()
            .from(documents)
            .where(and(eq(documents.fileId, docId), eq(documents.workspaceId, workspaceId)));
        }
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return { doc: row, role: access.role };
      });
      if (!result) return;

      if (!result.doc.fileId) {
        return reply.status(404).send({ error: "document_has_no_content_yet" });
      }

      // OnlyOffice fetches this URL server-to-server, so it can't
      // carry our user auth token. The /onlyoffice-download endpoint
      // accepts an HMAC-signed token added by buildEditorConfig.
      // ONLYOFFICE_CALLBACK_URL must be the API's public URL because
      // the Document Server is off-VPC.
      // Sprint 12.5h: routes still keyed by `fileId` because the
      // Document Server caches the document by `key` and changing
      // the key invalidates every live editor session at deploy
      // time. Path is `/documents/:docId/onlyoffice-download` so
      // RLS can validate the owning document; the HMAC token still
      // scopes to (workspaceId, fileId). Use the resolved row id
      // (not the path param) so legacy canvas blocks that pass a
      // file_id resolve correctly downstream.
      const resolvedDocId = result.doc.id;
      const downloadUrl = `${
        process.env.ONLYOFFICE_CALLBACK_URL || process.env.PUBLIC_API_URL || ""
      }/workspaces/${workspaceId}/documents/${resolvedDocId}/onlyoffice-download`;

      // Sprint 12.5h hotfix: derive fileType from `format` (the
      // discriminator column added by migration 0017), NOT from the
      // title's last dot-segment. Title-parsing breaks two ways:
      //   1. "Untitled" → split returns ["Untitled"], pop = "untitled"
      //      — OnlyOffice rejects "invalid fileType".
      //   2. "renamed-docx-12.5h" → split returns ["renamed-docx-12",
      //      "5h"], pop = "5h" — also rejected.
      // The format column is constrained to docx/pptx/xlsx/pdf/image/
      // other (CHECK constraint in 0017), so it's a safe source.
      // image/other shouldn't reach this endpoint (the client routes
      // them to the image viewer / download path), but if they do,
      // 400 explicitly rather than handing OnlyOffice nonsense.
      const fileType = result.doc.format;
      if (!["docx", "pptx", "xlsx", "pdf"].includes(fileType)) {
        return reply.status(400).send({
          error: "format_not_editable",
          format: fileType,
        });
      }

      // K7 — in a workspace of two or more, a Word, Excel or PowerPoint file opens for editing only for the person who
      // has it checked out; everyone else views. A workspace of one edits as before.
      let mode: "edit" | "view" = result.role === "viewer" ? "view" : "edit";
      if (mode === "edit" && leaseTypeOf(result.doc.format) === "file") {
        const w = await writeAccess(fastify, {
          itemId: resolvedDocId,
          workspaceId,
          userId,
        });
        if (!w.ok) mode = "view";
      }
      // Decks S4 — while Moe changes slides of this file (its job holds the check-out), it opens view-only for
      // everyone, in every workspace, with the line saying which slides.
      let moeEditing: string | null = null;
      if (leaseTypeOf(result.doc.format) === "file" && fastify.adminDb) {
        const moe = await moeEditOf(fastify.adminDb, resolvedDocId).catch(() => null);
        if (moe) {
          mode = "view";
          moeEditing = moeChangingLine(moe);
        }
      }

      // Walk 5 Nov b: a save from an editor opened before Moe's change was kept as a version (the save callback), so
      // the newest version is not the file. Said plainly, until the next save of the file itself.
      let keptAside: string | null = null;
      if (
        !moeEditing &&
        result.doc.replacedVersion !== null &&
        leaseTypeOf(result.doc.format) === "file" &&
        fastify.adminDb
      ) {
        const [newest] = await fastify.adminDb
          .select({ n: fileVersions.n, storagePath: fileVersions.storagePath })
          .from(fileVersions)
          .where(eq(fileVersions.documentId, resolvedDocId))
          .orderBy(desc(fileVersions.n))
          .limit(1)
          .catch(() => []);
        if (newest && newest.storagePath !== result.doc.storagePath)
          keptAside = fill(collabLines().kept_aside, { n: String(newest.n) });
      }

      try {
        const cfg = buildEditorConfig({
          fileId: result.doc.fileId,
          docId: resolvedDocId,
          // Sprint 12.6 (D1.1): version folded into the cache key
          // so DS reuses its converted output across re-opens of
          // an unchanged doc. Save callback + rename bump version,
          // which flushes the cache exactly when content/title
          // changes.
          version: result.doc.version,
          workspaceId,
          fileName: result.doc.title,
          fileType,
          downloadUrl,
          userId,
          userName: request.authUser!.displayName || request.authUser!.email || "User",
          mode,
        });
        return reply.send({
          ...cfg,
          ...(moeEditing ? { moeEditing } : {}),
          ...(keptAside ? { keptAside } : {}),
        });
      } catch (err) {
        request.log.error({ err }, "onlyoffice_config_failed");
        return reply.status(500).send({
          error: err instanceof Error ? err.message : "onlyoffice_config_failed",
        });
      }
    }
  );

  // POST /workspaces/:workspaceId/documents/:docId/onlyoffice-saveas
  //
  // Relay for the editor's "Save Copy as…" (DocsAPI `onRequestSaveAs`).
  //
  // The editor's built-in File > Download as streams DS's own bytes
  // straight to the browser, so it bypasses the save callback and its
  // pptx master/theme repair — which is why a downloaded .pptx was
  // unreadable in PowerPoint even after the normaliser shipped. DS's
  // `onRequestSaveAs` instead hands the CLIENT a URL to the file it
  // generated; the client posts that URL here, and we fetch, normalise
  // and return the bytes. Same repair as the save callback, on the
  // path the user actually downloads through.
  //
  // Clerk-authenticated (the browser calls it, not DS) and gated on
  // workspace access. The DS-supplied URL goes through the SAME SSRF
  // checks as the save callback — shared in lib/onlyoffice/ds-url.ts —
  // because this is still "fetch a URL a client handed us".
  fastify.post<{
    Params: { workspaceId: string; docId: string };
    Body: { url?: unknown; fileType?: unknown; title?: unknown };
  }>(
    "/workspaces/:workspaceId/documents/:docId/onlyoffice-saveas",
    auth,
    async (request, reply) => {
      if (!ONLYOFFICE_ENABLED) {
        return reply.status(404).send({ error: "onlyoffice_disabled" });
      }
      const { workspaceId, docId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const doc = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;
        const [row] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
        if (!row) {
          reply.status(404).send({ error: "document_not_found" });
          return null;
        }
        return row;
      });
      if (!doc) return;

      const rawUrl = typeof request.body?.url === "string" ? request.body.url : "";
      if (!rawUrl) {
        return reply.status(400).send({ error: "missing_download_url" });
      }
      const urlCheck = validateDocumentServerUrl(rawUrl);
      if (!urlCheck.ok) {
        request.log.warn(
          {
            workspaceId,
            docId,
            fileHost: urlCheck.host,
            allowedHost: urlCheck.allowedHost,
            protocol: urlCheck.protocol,
          },
          "onlyoffice_saveas_url_rejected"
        );
        return reply.status(400).send({ error: urlCheck.reason });
      }

      // DS names the export format; fall back to the document's own
      // extension when it doesn't.
      const fileType = (
        typeof request.body?.fileType === "string" && request.body.fileType
          ? request.body.fileType
          : doc.title.split(".").pop() || doc.format
      ).toLowerCase();

      let bytes: Buffer;
      try {
        const resp = await fetch(urlCheck.url.toString());
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        bytes = Buffer.from(await resp.arrayBuffer());
      } catch (err) {
        request.log.error({ err, workspaceId, docId }, "onlyoffice_saveas_fetch_failed");
        return reply.status(502).send({ error: "saveas_fetch_failed" });
      }

      // Same repair as the save callback. A failure here must not cost
      // the user their export — serve DS's bytes and log it.
      if (fileType === "pptx") {
        try {
          const normalized = normalizePptxMasterThemes(bytes);
          if (normalized.defects.length > 0) {
            bytes = normalized.bytes;
            request.log.info(
              { workspaceId, docId, defects: normalized.defects },
              "onlyoffice_saveas_pptx_theme_normalized"
            );
          }
        } catch (err) {
          request.log.error({ err, workspaceId, docId }, "onlyoffice_saveas_normalize_failed");
        }
      }

      const baseName = doc.title.replace(/\.[^.]+$/, "") || "document";
      const filename = `${baseName}.${fileType}`;
      noteUserFirst(fastify.db, request.log, request.authUser!.id, "export");
      noteCopyExported(fastify, request.log, request.authUser!.id, doc.id);
      reply.header("Content-Type", "application/octet-stream");
      reply.header("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
      reply.header("Content-Length", String(bytes.length));
      return reply.send(bytes);
    }
  );

  // GET /workspaces/:workspaceId/documents/:docId/onlyoffice-download
  // Document Server fetches the bytes here server-to-server. No
  // user session; HMAC-signed token gates access.
  fastify.get<{
    Params: { workspaceId: string; docId: string };
    Querystring: { token?: string };
  }>("/workspaces/:workspaceId/documents/:docId/onlyoffice-download", async (request, reply) => {
    if (!ONLYOFFICE_ENABLED) {
      return reply.status(404).send({ error: "onlyoffice_disabled" });
    }
    const { workspaceId, docId } = request.params;
    const token = request.query.token;
    if (!token) return reply.status(403).send({ error: "missing_token" });

    const [doc] = await fastify.adminDb
      .select()
      .from(documents)
      .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
    if (!doc) return reply.status(404).send({ error: "document_not_found" });
    if (!doc.fileId || !doc.storagePath) {
      return reply.status(404).send({ error: "document_has_no_content_yet" });
    }

    try {
      verifyDownloadToken(token, workspaceId, doc.fileId);
    } catch (err) {
      request.log.warn({ err }, "onlyoffice_download_token_invalid");
      return reply.status(403).send({
        error: err instanceof Error ? err.message : "token_invalid",
      });
    }

    if (!useGCS) {
      return reply.status(501).send({ error: "onlyoffice_download_requires_gcs" });
    }

    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const gcsFile = storage.bucket(BUCKET_NAME).file(doc.storagePath);
    const [exists] = await gcsFile.exists();
    if (!exists) return reply.status(404).send({ error: "document_not_found_in_storage" });

    reply.header("Content-Type", doc.mimeType);
    reply.header("Content-Disposition", `attachment; filename="${encodeURIComponent(doc.title)}"`);
    reply.header("Content-Length", String(doc.sizeBytes));
    const stream = gcsFile.createReadStream();
    return reply.send(stream);
  });

  // POST /workspaces/:workspaceId/documents/:docId/onlyoffice-save
  fastify.post<{ Params: { workspaceId: string; docId: string } }>(
    "/workspaces/:workspaceId/documents/:docId/onlyoffice-save",
    async (request, reply) => {
      if (!ONLYOFFICE_ENABLED) {
        return reply.status(404).send({ error: 0, message: "onlyoffice_disabled" });
      }
      const { workspaceId, docId } = request.params;
      const body = request.body as Record<string, unknown> | undefined;

      if (!body) return reply.status(400).send({ error: 1, message: "empty_body" });

      // Sprint 17.x — token is mandatory. Pre-17.x the check was
      // `if (token) verify(...)`, which silently accepted requests
      // with no token at all. Combined with the route's use of
      // adminDb (no RLS) and its later fetch(body.url), an
      // unauthenticated POST could overwrite any workspace's
      // document with attacker-controlled bytes. The token is the
      // entire access-control story here (the route is intentionally
      // outside the Clerk authenticate hook because OnlyOffice DS
      // posts to it server-to-server) so it must be present AND
      // verified.
      const token = body.token as string | undefined;
      if (!token) {
        request.log.warn({ workspaceId, docId }, "onlyoffice_save_token_missing");
        return reply.status(401).send({ error: 1, message: "jwt_required" });
      }
      // The verified payload is KEPT, not discarded. A valid signature
      // only proves the token was minted by something holding the
      // shared secret — it says nothing about WHICH document the token
      // was minted for. The scope bind happens below, once we know the
      // document's fileId.
      let jwtPayload: Record<string, unknown> | null;
      try {
        jwtPayload = verifyOnlyOfficeJwt(token);
      } catch (err) {
        request.log.warn({ err, workspaceId, docId }, "onlyoffice_save_jwt_invalid");
        return reply.status(403).send({ error: 1, message: "jwt_invalid" });
      }

      const status = typeof body.status === "number" ? body.status : 0;
      const shouldSave = status === 2 || status === 6;
      // Sprint 12.6 (D1.2). Pre-12.6 only save (2) + force-save
      // (6) were processed; statuses 3 (save error) + 7 (force-save
      // error / corruption) fell through and we ack'd 200 → DS
      // discarded the bytes thinking we'd persisted them → silent
      // data loss. Now those branches log + persist a
      // `last_save_error` timestamp + return error: 1 so DS retries.
      // Statuses 1 (editing) + 4 (closed-no-changes) still ack 200
      // — those are not failure cases.
      const isSaveError = status === 3 || status === 7;

      const [doc] = await fastify.adminDb
        .select()
        .from(documents)
        .where(and(eq(documents.id, docId), eq(documents.workspaceId, workspaceId)));
      if (!doc && (shouldSave || isSaveError)) {
        return reply.status(404).send({ error: 1, message: "document_not_found" });
      }

      // M-2 (2026-09-02) — bind the verified token to THIS document.
      //
      // Signature-only verification made every validly-signed token
      // interchangeable across documents AND workspaces. This route runs
      // outside the Clerk hook and writes through `adminDb` (no RLS), so
      // the token is the entire access-control story: a token minted for
      // document A was accepted on document B's save URL and overwrote
      // it with attacker-supplied bytes. The editor config we sign is
      // handed to the BROWSER, so any signed-in user who can open any
      // document — including a read-only viewer — held such a token.
      //
      // `verifyOnlyOfficeJwt` returns null ONLY when no secret is
      // configured (local dev, verification deliberately skipped). The
      // bind follows verification: if we did not verify, there is
      // nothing to bind against.
      // The editing session's key (verified above when a secret is set): which file, and which copy it opened.
      const presentedKey = jwtPayload
        ? extractOnlyOfficeDocumentKey(jwtPayload)
        : typeof body.key === "string"
          ? body.key
          : null;
      if (jwtPayload && doc) {
        if (!doc.fileId || !presentedKey || !onlyOfficeKeyMatchesFile(presentedKey, doc.fileId)) {
          request.log.warn(
            {
              event: "onlyoffice_save_jwt_scope_mismatch",
              workspaceId,
              docId,
              expectedFileId: doc.fileId,
              // The key names a document, not a secret — safe to log,
              // and it is the field an operator needs to triage.
              presentedKey,
            },
            "onlyoffice_save_jwt_scope_mismatch"
          );
          return reply.status(403).send({ error: 1, message: "jwt_scope_mismatch" });
        }
      }

      if (isSaveError && doc) {
        // The DS payload usually includes `error` + `description`;
        // copy what's there into the structured log so operators
        // can correlate. Persist last_save_error so the next editor
        // open can warn the user.
        const userIdsBlob = body.users as unknown[] | undefined;
        request.log.error(
          {
            event: "onlyoffice_save_error",
            workspaceId,
            docId,
            fileId: doc.fileId,
            status,
            users: userIdsBlob,
            description: body.description,
            url: body.url,
            key: body.key,
          },
          "onlyoffice_save_error"
        );
        try {
          await fastify.adminDb
            .update(documents)
            .set({ lastSaveError: new Date() })
            .where(eq(documents.id, docId));
        } catch (err) {
          // The error column landed in migration 0018; tolerate the
          // race where this handler runs against a not-yet-migrated
          // database (e.g. the deploy ordering window).
          request.log.warn({ err }, "last_save_error_persist_failed");
        }
        addSpanAttributes({
          "save.status": status,
          "save.error": true,
        });
        // Telling DS "error: 1" makes it retry the save attempt
        // rather than dropping the in-flight bytes.
        return reply.status(500).send({ error: 1, message: `save_error_status_${status}` });
      }

      // K7 — a save from someone who does not hold the file's check-out, while someone else does, is not kept. It is
      // acknowledged (error 0) so the Document Server does not retry it for ever, and logged. The last holder's save
      // that lands after they checked in (nobody holds it now) is kept: it carries what they did while holding it.
      // Decks S4b — Moe is changing slides of this file: a save that lands meanwhile (an editor that was open before the
      // change started) is never thrown away. It is kept as a version of its own, and the file stays as Moe's job will
      // leave it, so nothing races the change and nothing of the analyst's is lost.
      // Walk 5 Nov b — and after Moe's change is in: a save from an editor session opened before it (keyed below the
      // version the change left the file at, documents.replaced_version) carries the copy from before the change. The
      // Document Server sends it when that session closes, which is after the job ended and its hold went. It is kept
      // as a version of its own the same way, and Moe's change stays the file.
      let keepAside = false;
      if (shouldSave && doc && leaseTypeOf(doc.format) === "file") {
        keepAside = !!(await moeEditOf(fastify.adminDb, doc.id).catch(() => null));
        if (keepAside)
          request.log.warn({ workspaceId, docId }, "onlyoffice_save_kept_aside_moe_editing");
        else if (staleAfterReplace(doc, presentedKey)) {
          keepAside = true;
          request.log.warn(
            { workspaceId, docId, presentedKey, replacedVersion: doc.replacedVersion },
            "onlyoffice_save_kept_aside_before_moe_change"
          );
        }
        const savers = Array.isArray(body.users)
          ? body.users.filter((u): u is string => typeof u === "string")
          : [];
        const lease = await liveLeaseOf(fastify, doc.id);
        if (lease && !savers.includes(lease.holderId)) {
          request.log.warn(
            { workspaceId, docId, savers, holder: lease.holderId },
            "onlyoffice_save_refused_not_holder"
          );
          return reply.send({ error: 0 });
        }
      }

      if (shouldSave && doc) {
        const fileUrl = body.url as string | undefined;
        if (!fileUrl) {
          return reply.status(400).send({ error: 1, message: "missing_download_url" });
        }

        // Sprint 17.x — SSRF guard. Pre-17.x the handler called
        // `fetch(fileUrl)` against arbitrary URLs. With the token gate
        // (above) tightened, the remaining defence-in-depth is
        // requiring body.url to point at our configured OnlyOffice
        // Document Server. Anything else is either a misconfigured
        // DS, a stale token replayed against a different deployment,
        // or an attempt to make our server fetch attacker content.
        // Refuses scheme=http in production for the same reason —
        // DS↔API hops must run over TLS once the deploy is real.
        // Checks live in lib/onlyoffice/ds-url.ts so this handler and the
        // browser-initiated Save-Copy-as relay cannot drift apart.
        const urlCheck = validateDocumentServerUrl(fileUrl);
        if (!urlCheck.ok) {
          const logEvent =
            urlCheck.reason === "malformed_download_url"
              ? "onlyoffice_save_url_malformed"
              : urlCheck.reason === "disallowed_download_host"
                ? "onlyoffice_save_host_disallowed"
                : "onlyoffice_save_insecure_url";
          request.log.warn(
            {
              workspaceId,
              docId,
              fileUrl,
              fileHost: urlCheck.host,
              allowedHost: urlCheck.allowedHost,
              protocol: urlCheck.protocol,
            },
            logEvent
          );
          return reply.status(400).send({ error: 1, message: urlCheck.reason });
        }

        const fileFormat = (doc.title.split(".").pop() || doc.format).toLowerCase();
        const saveStart = Date.now();
        try {
          await withSpan(
            "onlyoffice.save",
            {
              "workspace.id": workspaceId,
              "document.id": docId,
              "file.format": fileFormat,
              "file.bytes_in": doc.sizeBytes,
              "save.status": status,
            },
            async () => {
              const resp = await fetch(fileUrl);
              if (!resp.ok) {
                throw new Error(`onlyoffice_download_failed: HTTP ${resp.status}`);
              }
              // Annotated (rather than inferred) because the pptx
              // normaliser below may reassign it. `Buffer.from(ArrayBuffer)`
              // infers the narrower `Buffer<ArrayBuffer>`, which a
              // re-zipped `Buffer<ArrayBufferLike>` cannot be assigned to.
              let buffer: Buffer = Buffer.from(await resp.arrayBuffer());

              // DS's PresentationML writer never gives the notes master
              // its own theme part, which makes PowerPoint reject every
              // .pptx it produces. Repair before the bytes land in GCS
              // so downloads, share links, renditions and DS re-opens
              // are all correct at rest. See lib/onlyoffice/normalize-pptx.ts.
              //
              // A normalisation failure must never fail the save: a
              // deck that opens badly beats losing the analyst's edit.
              if (fileFormat === "pptx") {
                try {
                  const normalized = normalizePptxMasterThemes(buffer);
                  if (normalized.defects.length > 0) {
                    buffer = normalized.bytes;
                    addSpanAttributes({
                      "pptx.normalized": true,
                      "pptx.defect_kinds": normalized.defects.map((d) => d.kind).join(","),
                      "pptx.added_parts": normalized.addedParts.join(","),
                    });
                    request.log.info(
                      { workspaceId, docId, defects: normalized.defects },
                      "onlyoffice_pptx_theme_normalized"
                    );
                  }
                } catch (err) {
                  addSpanAttributes({ "pptx.normalize_failed": true });
                  request.log.error(
                    { err, workspaceId, docId },
                    "onlyoffice_pptx_normalize_failed"
                  );
                }
              }

              addSpanAttributes({
                "file.bytes_out": buffer.length,
                duration_ms: Date.now() - saveStart,
              });

              // K7 — every save keeps its own stored copy: a new object each time, never the one before
              // overwritten, so each version (file_versions) stays readable. First save: a fileId too.
              const previousPath = doc.storagePath;
              const fileId = doc.fileId ?? crypto.randomUUID();
              const storagePath = fileVersionPath(workspaceId, docId, doc.title);

              if (useGCS) {
                await uploadToGCS(storagePath, buffer, doc.mimeType);
              } else {
                request.log.warn({ storagePath }, "onlyoffice_local_save_not_implemented");
              }

              // Sprint 12.6 (D1.1) — atomic version bump on every
              // successful save. Drives the OnlyOffice cache key
              // (see onlyoffice-config.ts:buildEditorConfig). The
              // SQL `version + 1` happens inside the database in a
              // single UPDATE so concurrent saves can't both read
              // the same baseline and produce duplicate keys.
              // last_save_error cleared on a successful save so a
              // prior failure stops surfacing in the next editor
              // open's warning banner.
              if (!keepAside)
                await fastify.adminDb
                  .update(documents)
                  .set({
                    sizeBytes: buffer.length,
                    storagePath,
                    fileId,
                    version: sql`${documents.version} + 1`,
                    lastSaveError: null,
                    updatedAt: new Date(),
                  })
                  .where(eq(documents.id, docId));

              // The version list: the copy as first uploaded (once, so it stays reachable), then this save.
              if (useGCS && leaseTypeOf(doc.format) === "file") {
                const saver = Array.isArray(body.users)
                  ? body.users.find((u) => typeof u === "string")
                  : null;
                const savedBy =
                  typeof saver === "string" && /^[0-9a-f-]{36}$/i.test(saver) ? saver : null;
                noteUserFirst(fastify.db, request.log, savedBy, "edit");
                try {
                  const [any] = await fastify.adminDb
                    .select({ n: fileVersions.n })
                    .from(fileVersions)
                    .where(eq(fileVersions.documentId, docId))
                    .limit(1);
                  if (!any && previousPath)
                    await recordFileVersion(fastify.adminDb, {
                      documentId: docId,
                      workspaceId,
                      storagePath: previousPath,
                      sizeBytes: doc.sizeBytes,
                      reason: "save",
                      userId: doc.uploadedBy ?? null,
                    });
                  await recordFileVersion(fastify.adminDb, {
                    documentId: docId,
                    workspaceId,
                    storagePath,
                    sizeBytes: buffer.length,
                    reason: "save",
                    userId: savedBy,
                  });
                } catch (err) {
                  // The save itself landed; a missing version row only shortens the list. A save kept aside while Moe
                  // changes the file has only its version row: without it the save is not kept, so the Document Server
                  // is asked to send it again.
                  request.log.error({ err, workspaceId, docId }, "onlyoffice_file_version_failed");
                  if (keepAside) throw err;
                }
              }
            }
          );
        } catch (err) {
          request.log.error({ err }, "onlyoffice_save_failed");
          // Mirror the same last_save_error persistence so a
          // network blip during the GCS upload still surfaces to
          // the user on next open.
          try {
            await fastify.adminDb
              .update(documents)
              .set({ lastSaveError: new Date() })
              .where(eq(documents.id, docId));
          } catch {
            /* tolerate not-yet-migrated database */
          }
          return reply.status(500).send({ error: 1, message: "save_failed" });
        }
      }

      return reply.send({ error: 0 });
    }
  );

  /* ── Legacy single-doc compat shims ─────────────────────────── */
  //
  // These back the old client (`GET/PUT /workspaces/:id/document`).
  // Operate on the first doc (lowest position) of the workspace.

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/document",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const [doc] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
          .orderBy(asc(documents.position), asc(documents.createdAt))
          .limit(1);

        if (!doc) {
          return reply.send({
            workspaceId,
            title: "Untitled Document",
            fileId: null,
            version: 0,
            updatedAt: null,
          });
        }

        return reply.send({
          workspaceId: doc.workspaceId,
          title: doc.title,
          fileId: doc.fileId,
          version: doc.version,
          updatedAt: doc.updatedAt.toISOString(),
        });
      });
    }
  );

  fastify.put<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/document",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = saveDocumentSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403/409 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const { title, fileId = null, version } = parsed.data;

        const [existing] = await tx
          .select()
          .from(documents)
          .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
          .orderBy(asc(documents.position), asc(documents.createdAt))
          .limit(1);

        if (existing && existing.version >= version) {
          reply.status(409).send({
            error: "Version conflict",
            serverVersion: existing.version,
          });
          return null;
        }

        if (existing) {
          await tx
            .update(documents)
            .set({
              title,
              fileId,
              version,
              updatedAt: new Date(),
              updatedBy: userId,
            })
            .where(eq(documents.id, existing.id));
        } else {
          await tx.insert(documents).values({
            workspaceId,
            title,
            format: "docx",
            mimeType: DOCX_MIME,
            sizeBytes: 0,
            fileId,
            uploadedBy: userId,
            position: 0,
            version,
            updatedBy: userId,
          });
        }

        return {
          workspaceId,
          version,
          updatedAt: new Date().toISOString(),
        };
      });
      if (!saved) return;
      return reply.send(saved);
    }
  );

  // Sprint 13 (C3): the /workspaces/:wsid/files/:fileId/* compat
  // shims (12.5h-era) retired here. Pre-13 they backed legacy
  // callers that surfaced a documents.file_id from Moe tool
  // outputs; the C3 audit confirmed every web caller now uses
  // apiDownloadDocument(workspaceId, docId) directly. The
  // OnlyOffice config endpoint's `(id OR file_id)` lookup
  // remains for legacy canvas blocks (12.5h.X.6 in flight).
}
