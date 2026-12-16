/**
 * Doc-sharing public reader routes — no auth (PR B / migration 0105).
 *
 * Every route here is reachable by anyone with a share link; there is
 * no session, no workspace context, no RLS. Each handler:
 *   - resolves the row by `sha256(token)` alone — never accepts a
 *     workspace or document id from the caller;
 *   - treats `revoked_at IS NOT NULL` identically to "row doesn't
 *     exist" (404 either way, same body) — distinguishing the two
 *     would let a prober enumerate valid-but-revoked tokens;
 *   - reads via `adminDb` (BYPASSRLS) — there is no user session to
 *     scope RLS against;
 *   - never returns `workspaceId`, `documentId`, `createdBy`, or any
 *     other internal id.
 *
 * `X-Robots-Tag: noindex, nofollow` is set on every response from
 * this plugin, success or error, via the `onSend` hook below — so a
 * leaked link can never get indexed, and no individual handler can
 * forget the header on an error path.
 *
 * The GCS rendition PDF is the ONLY thing an anonymous viewer ever
 * touches — OnlyOffice Document Server sits behind these routes and
 * is never reached (see `lib/onlyoffice/rendition.ts`'s module doc
 * for why that boundary exists).
 *
 * Invariant: no auth, no email capture, no signup wall in front of
 * reading, downloading, or sharing onward. Do not add one — the free
 * anonymous reader is what makes the standard trial the correct
 * choice for whoever eventually signs up.
 *
 * A simpleslides deck is shared live, like a simpledoc: `/simpleslides` serves its pages' HTML (nothing else of the
 * deck, see lib/document-shares/deck-share.ts), `/pdf` prints it, and the link preview reads `/preview` (title and
 * format, counting nothing) and `/cover.png` (the deck's first page, drawn by the slide renderer and cached).
 *
 * ── The one exception: POST .../copy (PR D, doc-reader-share) ──────
 * Claiming a share into your own workspace requires knowing who "your
 * own workspace" is, so this single route in the family carries
 * `fastify.authenticate` as a route-level `onRequest` (not the
 * plugin-wide hook every other route here deliberately omits). See
 * its own doc comment below for the 4.1 "don't clone the whole
 * workspace" trap and the three-phase shape.
 */

import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { docToMarkdown } from "@simplesurface/simpledoc";
import { documents, documentShares, type DocumentShareRow } from "../../db/schema.js";
import { markCameFrom } from "../../lib/user-firsts.js";
import { isShareIdleExpired } from "../../lib/document-shares/expiry.js";
import { deckCoverPng, publicDeck, sharedDeckPdf } from "../../lib/document-shares/deck-share.js";
import { attachmentHeader, deckPdf, exportFileName } from "../../simpleslides/export-pdf.js";
import { readDeckKit, readShownDeck } from "../../simpleslides/store.js";
import { figurePassagesAt } from "../../simpleslides/figure-passages.js";
import { boxesFor } from "../../lib/slide-boxes.js";
import { measureSlides, slideRenderAvailable } from "../../lib/slide-render.js";
import {
  shownDeck,
  slideCss,
  type SimpleSlidesBoxesRead,
  type SimpleSlidesFiguresRead,
} from "@simplesurface/shared";
import { forRenderer, withPictureSrcs } from "../../simpleslides/pictures.js";
import {
  loadShareImageRow,
  loadSharedDeck,
  loadSharedDeckRow,
  loadSharedSimpleDoc,
} from "../../lib/document-shares/shared-doc.js";
import {
  copyDocumentToNewWorkspace,
  existingCopy,
} from "../../lib/document-shares/copy-document.js";

/** The shared document's workspace (a deck's pictures are stored by workspace and document). */
const shareWs = (share: DocumentShareRow): string => share.workspaceId;
import { publicSimpleDocJSON } from "../../lib/document-shares/simpledoc-share.js";
import { imageReader } from "../../lib/report-images.js";
import { writerFor } from "../../moe-next/writers/index.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type ShareLookup =
  | { status: "not_found" }
  | { status: "expired" }
  | { status: "live"; share: DocumentShareRow };

/**
 * Resolves a share by token hash, distinguishing "expired" from
 * "revoked/nonexistent" (reader-polish brief §2.5). Revoked still
 * collapses into `not_found` here — that anti-enumeration guarantee
 * is unchanged and applies ONLY to revoked, never to expired: expiry
 * is automatic and announces itself so a recipient knows to ask the
 * owner to reactivate, rather than assume they mistyped the link.
 */
async function loadShareOrExpired(fastify: FastifyInstance, token: string): Promise<ShareLookup> {
  const [row] = await fastify.adminDb
    .select()
    .from(documentShares)
    .where(eq(documentShares.tokenHash, hashToken(token)))
    .limit(1);
  if (!row || row.revokedAt !== null) return { status: "not_found" };
  // A document moved to the Bin (or hard-deleted) stops being served,
  // exactly like a revoked link — 404 on every route that goes through
  // this lookup, so no route can forget the check. The share row is NOT
  // revoked on delete: restoring the document from the Bin makes the
  // same link work again. Checked before expiry so a binned document is
  // never distinguishable from a missing one.
  const [sharedDoc] = await fastify.adminDb
    .select({ deletedAt: documents.deletedAt })
    .from(documents)
    .where(eq(documents.id, row.documentId))
    .limit(1);
  if (!sharedDoc || sharedDoc.deletedAt) return { status: "not_found" };
  if (row.expiredAt !== null) return { status: "expired" };
  // F1 (2026-09-02) — apply the 30-day idle clock at READ time, not
  // only in the sweep. `expired_at` is materialised by a Cloud
  // Scheduler job that is annotated NOT YET APPLIED, so relying on it
  // alone meant a healthy API served stale links indefinitely. Same
  // predicate as `sweepExpiredShares`, sharing one constant.
  if (isShareIdleExpired(row)) return { status: "expired" };
  return { status: "live", share: row };
}

/**
 * Resolves a live (non-revoked, non-expired) share by token hash.
 * Returns `null` for "no such token", "revoked", AND "expired" —
 * the collapsed behavior every route had before migration 0107.
 * Reader-polish brief §2.5 only reverses that collapse for expiry on
 * three specific routes (metadata/rendition/download, below); every
 * other route in this file keeps treating an expired share exactly
 * like a nonexistent one, unchanged.
 */
async function loadLiveShare(
  fastify: FastifyInstance,
  token: string
): Promise<DocumentShareRow | null> {
  const result = await loadShareOrExpired(fastify, token);
  return result.status === "live" ? result.share : null;
}

async function getBucket() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(BUCKET_NAME);
}

/**
 * Anonymous budgets, by address (no one is signed in). `/pdf` is asked by the visitor's own browser: printing draws
 * every page in the renderer (cached per share and stored copy), so 10 a minute per visitor.
 *
 * `/preview` and `/cover.png` are asked only by the web server (the share page's tags and its preview picture), so here
 * the address is the web server's, one for every visitor. The visitor is counted on the web side instead
 * (apps/web/lib/visitor-limit.ts: 60 preview reads and 20 pictures a minute per visitor, per web instance, at most 10
 * instances): one visitor reaches at most 600 preview reads and 200 pictures a minute here. These ceilings sit well
 * above that, so one abuser cannot use them up for everyone; they only stop a runaway web server. The picture is cached
 * by stored copy, so its cost is one drawing per deck version whatever the count.
 */
const byAddress = (req: { ip: string }) => req.ip;
const PDF_LIMIT = { max: 10, timeWindow: "1 minute", keyGenerator: byAddress };
const COVER_LIMIT = { max: 1200, timeWindow: "1 minute", keyGenerator: byAddress };
const PREVIEW_LIMIT = { max: 3000, timeWindow: "1 minute", keyGenerator: byAddress };
/**
 * A figure clicked on a shared deck (3.5.14) is asked by the visitor's own browser: its figures once per deck, and each
 * page's boxes once per page shown (kept by page content, slide-boxes.ts, so a page is measured once whoever asks).
 */
const FIGURES_LIMIT = { max: 30, timeWindow: "1 minute", keyGenerator: byAddress };
const BOXES_LIMIT = { max: 120, timeWindow: "1 minute", keyGenerator: byAddress };
const SLIDE_ID = /^[A-Za-z0-9_-]{1,40}$/;

export default async function publicSharesRoutes(fastify: FastifyInstance) {
  // Every response from this plugin — success or error — is marked
  // non-indexable. Deliberately a hook, not per-handler, so an error
  // path can't accidentally skip it.
  fastify.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Robots-Tag", "noindex, nofollow");
    return payload;
  });

  /* ── GET /public/shares/:token — metadata ─────────────────────────── */
  fastify.get<{ Params: { token: string } }>("/public/shares/:token", async (request, reply) => {
    const result = await loadShareOrExpired(fastify, request.params.token);
    if (result.status === "not_found") return reply.status(404).send({ error: "share_not_found" });
    if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
    const share = result.share;

    const [doc] = await fastify.adminDb
      .select({ title: documents.title, format: documents.format })
      .from(documents)
      .where(eq(documents.id, share.documentId))
      .limit(1);
    if (!doc) return reply.status(404).send({ error: "share_not_found" });

    // §2.3 — bump view_count AND set last_viewed_at in the same
    // UPDATE (no extra query). last_viewed_at is the expiry clock:
    // the sweep reads THIS column, not created_at, so an actively-
    // viewed link never expires mid-use.
    await fastify.adminDb
      .update(documentShares)
      .set({ viewCount: sql`${documentShares.viewCount} + 1`, lastViewedAt: sql`now()` })
      .where(eq(documentShares.id, share.id));

    return reply.send({
      title: doc.title,
      format: doc.format,
      allowOriginalDownload: share.allowOriginalDownload,
      renditionAvailable: share.renditionPath !== null,
      // Always false here — a revoked share never reaches this
      // point (see loadLiveShare). Kept in the shape for the reader
      // UI's convenience, not as a live signal.
      revoked: false,
    });
  });

  /* ── GET /public/shares/:token/simpledoc — a shared simpledoc's content ─ */
  // Live: the document as it is now (the owner's later edits show here); revoking the link stops it. Only the
  // document's own content goes out — no comments, chats, versions, member names or workspace data.
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/simpledoc",
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found") {
        return reply.status(404).send({ error: "share_not_found" });
      }
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const doc = await loadSharedSimpleDoc(fastify, result.share);
      if (!doc) return reply.status(404).send({ error: "share_not_found" });
      reply.header("Cache-Control", "no-store");
      return reply.send({ title: doc.title, json: publicSimpleDocJSON(doc.json) });
    }
  );

  /* ── GET /public/shares/:token/images/:imageId — a picture in it ──── */
  fastify.get<{ Params: { token: string; imageId: string } }>(
    "/public/shares/:token/images/:imageId",
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found") {
        return reply.status(404).send({ error: "share_not_found" });
      }
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const doc = await loadSharedSimpleDoc(fastify, result.share);
      if (!doc) return reply.status(404).send({ error: "image_not_found" });
      const row = await loadShareImageRow(fastify, result.share, doc.json, request.params.imageId);
      if (!row) return reply.status(404).send({ error: "image_not_found" });

      const bucket = await getBucket();
      const gcsFile = bucket.file(row.gcsPath);
      const [exists] = await gcsFile.exists();
      if (!exists) return reply.status(404).send({ error: "image_not_found" });

      reply.header("Content-Type", row.mimeType);
      reply.header("Content-Length", String(row.sizeBytes));
      // Short and private, never `immutable`: a revoked link must stop showing its pictures.
      reply.header("Cache-Control", "private, max-age=60");
      return reply.send(gcsFile.createReadStream());
    }
  );

  /* ── GET /public/shares/:token/rendition ──────────────────────────── */
  // Deliberately does NOT check allowOriginalDownload — that flag
  // governs only the original file below. Viewing means serving
  // bytes; gating the rendition here would break the feature.
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/rendition",
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found") {
        return reply.status(404).send({ error: "share_not_found" });
      }
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const share = result.share;
      if (!share.renditionPath) {
        return reply.status(404).send({ error: "rendition_not_available" });
      }

      const bucket = await getBucket();
      const gcsFile = bucket.file(share.renditionPath);
      const [exists] = await gcsFile.exists();
      if (!exists) return reply.status(404).send({ error: "rendition_not_available" });

      reply.header("Content-Type", "application/pdf");
      return reply.send(gcsFile.createReadStream());
    }
  );

  /* ── GET /public/shares/:token/download ───────────────────────────── */
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/download",
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found") {
        return reply.status(404).send({ error: "share_not_found" });
      }
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const share = result.share;
      if (!share.allowOriginalDownload) {
        return reply.status(403).send({ error: "download_not_allowed" });
      }

      const [doc] = await fastify.adminDb
        .select({
          title: documents.title,
          format: documents.format,
          mimeType: documents.mimeType,
          storagePath: documents.storagePath,
          sizeBytes: documents.sizeBytes,
        })
        .from(documents)
        .where(eq(documents.id, share.documentId))
        .limit(1);

      // A deck's download is its PDF (/pdf): its stored file holds more than the deck shows (written forms, plan,
      // Moe's marks), so it is never served as it is stored.
      if (doc?.format === "simpleslides")
        return reply.status(404).send({ error: "share_not_found" });

      // A simpledoc downloads as a Word file made now (the same writer as Export DOCX), with its own pictures.
      if (doc?.format === "simpledoc") {
        const sd = await loadSharedSimpleDoc(fastify, share);
        if (!sd) return reply.status(404).send({ error: "share_not_found" });
        const json = publicSimpleDocJSON(sd.json);
        const markdown = docToMarkdown(json, { ids: true }).trim();
        if (!markdown) return reply.status(422).send({ error: "document_empty" });
        const readImage = imageReader({
          loadRow: (imageId) => loadShareImageRow(fastify, share, sd.json, imageId),
        });
        const made = await writerFor("docx")({ title: sd.title, markdown, readImage });
        if (!made.ok) return reply.status(422).send({ error: "export_failed" });
        await fastify.adminDb
          .update(documentShares)
          .set({ downloadCount: sql`${documentShares.downloadCount} + 1` })
          .where(eq(documentShares.id, share.id));
        return reply
          .header("Content-Type", made.mimeType)
          .header(
            "Content-Disposition",
            `attachment; filename*=UTF-8''${encodeURIComponent(made.fileName)}`
          )
          .header("Cache-Control", "no-store")
          .send(Buffer.from(made.bytes));
      }

      if (!doc || !doc.storagePath) {
        return reply.status(404).send({ error: "share_not_found" });
      }

      const bucket = await getBucket();
      const gcsFile = bucket.file(doc.storagePath);
      const [exists] = await gcsFile.exists();
      if (!exists) return reply.status(404).send({ error: "share_not_found" });

      await fastify.adminDb
        .update(documentShares)
        .set({ downloadCount: sql`${documentShares.downloadCount} + 1` })
        .where(eq(documentShares.id, share.id));

      reply.header("Content-Type", doc.mimeType);
      reply.header(
        "Content-Disposition",
        `attachment; filename="${encodeURIComponent(doc.title)}"`
      );
      reply.header("Content-Length", String(doc.sizeBytes));
      return reply.send(gcsFile.createReadStream());
    }
  );

  /* ── GET /public/shares/:token/preview — title and format, for link previews ─ */
  // What a link preview shows (the web page's Open Graph tags and its picture). Counts nothing and moves no clock: a
  // crawler unfurling the link is not a view, and must not keep an idle link alive.
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/preview",
    { config: { rateLimit: PREVIEW_LIMIT } },
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found")
        return reply.status(404).send({ error: "share_not_found" });
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const [doc] = await fastify.adminDb
        .select({ title: documents.title, format: documents.format })
        .from(documents)
        .where(eq(documents.id, result.share.documentId))
        .limit(1);
      if (!doc) return reply.status(404).send({ error: "share_not_found" });
      reply.header("Cache-Control", "no-store");
      return reply.send({ title: doc.title, format: doc.format });
    }
  );

  /* ── GET /public/shares/:token/simpleslides — a shared deck's pages ── */
  // Live: the deck as stored now. Only its title, stylesheet and pages' HTML go out (lib/document-shares/deck-share.ts).
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/simpleslides",
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found")
        return reply.status(404).send({ error: "share_not_found" });
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const shared = await loadSharedDeck(fastify, result.share);
      if (!shared) return reply.status(404).send({ error: "share_not_found" });
      reply.header("Cache-Control", "no-store");
      // Its pictures in their slots, as data: URIs (the reader's frame stays offline, as the signed-in viewer's).
      return reply.send(
        publicDeck(
          shared.title,
          await withPictureSrcs(shareWs(result.share), result.share.documentId, shared.deck)
        )
      );
    }
  );

  /* ── GET /public/shares/:token/simpleslides/figures — each figure's passage ── */
  // Click a figure to see the passage it comes from (3.5.14). Only a web page's passage goes out: one from the sharer's
  // own material is withheld, its source still named as the slide's foot names it (simpleslides/figure-passages.ts).
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/simpleslides/figures",
    { config: { rateLimit: FIGURES_LIMIT } },
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found")
        return reply.status(404).send({ error: "share_not_found" });
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const share = result.share;
      const row = await loadSharedDeckRow(fastify, share);
      if (!row) return reply.status(404).send({ error: "share_not_found" });
      const figures = await figurePassagesAt(row.storagePath, "link", async () => {
        const deck = await readShownDeck(row.storagePath, shareWs(share), share.documentId);
        if (!deck) return null;
        const kit = await readDeckKit(shareWs(share), share.documentId, deck).catch(() => null);
        return { deck, kit };
      });
      if (!figures) return reply.status(404).send({ error: "share_not_found" });
      reply.header("Cache-Control", "no-store");
      return reply.send({ figures } satisfies SimpleSlidesFiguresRead);
    }
  );

  /* ── GET /public/shares/:token/simpleslides/boxes?slide= — where a page draws its figures ── */
  // As the signed-in viewer's (routes/documents/simpleslides.ts): the stored page measured by the renderer, never HTML
  // from the caller; null when the renderer can't measure now. A page the link doesn't show (hidden) is not found.
  fastify.get<{ Params: { token: string }; Querystring: { slide?: string } }>(
    "/public/shares/:token/simpleslides/boxes",
    { config: { rateLimit: BOXES_LIMIT } },
    async (request, reply) => {
      const slideId = request.query.slide;
      if (typeof slideId !== "string" || !SLIDE_ID.test(slideId))
        return reply.status(400).send({ error: "invalid_query" });
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found")
        return reply.status(404).send({ error: "share_not_found" });
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const shared = await loadSharedDeck(fastify, result.share);
      const slide = shared ? shownDeck(shared.deck).slides.find((s) => s.id === slideId) : null;
      if (!shared || !slide) return reply.status(404).send({ error: "share_not_found" });
      const boxes = slideRenderAvailable()
        ? await boxesFor(slideCss(shared.deck.css, slide.faces), slide.html, (d) =>
            measureSlides(d)
          )
        : null;
      reply.header("Cache-Control", "no-store");
      return reply.send({ slide: slide.id, boxes } satisfies SimpleSlidesBoxesRead);
    }
  );

  /* ── GET /public/shares/:token/cover.png — a deck's first page ─────── */
  // For link previews. 404 for anything but a live deck share; 503 when the renderer can't draw it now (the web
  // shows its title card then). Public but short-lived in caches: a revoked link must stop showing it.
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/cover.png",
    { config: { rateLimit: COVER_LIMIT } },
    async (request, reply) => {
      const share = await loadLiveShare(fastify, request.params.token);
      if (!share) return reply.status(404).send({ error: "share_not_found" });
      // The row only: the deck itself (fonts and all) is read only when its picture is not cached yet.
      const doc = await loadSharedDeckRow(fastify, share);
      if (!doc) return reply.status(404).send({ error: "share_not_found" });
      const at = doc.storagePath;
      const png = await deckCoverPng(at, async () => {
        const d = await readShownDeck(at, shareWs(share), share.documentId);
        return d ? forRenderer(await withPictureSrcs(shareWs(share), share.documentId, d)) : null;
      });
      if (!png) return reply.status(503).send({ error: "preview_unavailable" });
      return reply
        .header("Content-Type", "image/png")
        .header("Cache-Control", "public, max-age=60")
        .send(png);
    }
  );

  /* ── GET /public/shares/:token/pdf — a shared deck as a PDF ────────── */
  // The deck's download: the signed-in viewer's PDF (simpleslides/export-pdf.ts), when the link allows downloads.
  fastify.get<{ Params: { token: string } }>(
    "/public/shares/:token/pdf",
    { config: { rateLimit: PDF_LIMIT } },
    async (request, reply) => {
      const result = await loadShareOrExpired(fastify, request.params.token);
      if (result.status === "not_found")
        return reply.status(404).send({ error: "share_not_found" });
      if (result.status === "expired") return reply.status(410).send({ error: "share_expired" });
      const share = result.share;
      if (!share.allowOriginalDownload) {
        return reply.status(403).send({ error: "download_not_allowed" });
      }
      // The row only: the deck is read and printed only when this share's PDF of this stored copy is not cached yet.
      const shared = await loadSharedDeckRow(fastify, share);
      if (!shared) return reply.status(404).send({ error: "share_not_found" });
      const at = shared.storagePath;
      const pdf = await sharedDeckPdf(`${share.id}:${at}`, async () => {
        const deck = await readShownDeck(at, shareWs(share), share.documentId);
        return deck
          ? deckPdf(
              await forRenderer(await withPictureSrcs(shareWs(share), share.documentId, deck)),
              {
                log: (msg, fields) => request.log.warn({ ...fields, shareId: share.id }, msg),
              }
            )
          : null;
      });
      if (!pdf) return reply.status(503).send({ error: "export_unavailable" });
      await fastify.adminDb
        .update(documentShares)
        .set({ downloadCount: sql`${documentShares.downloadCount} + 1` })
        .where(eq(documentShares.id, share.id));
      return reply
        .header("Content-Type", "application/pdf")
        .header("Content-Disposition", attachmentHeader(exportFileName(shared.title, "pdf")))
        .header("Cache-Control", "no-store")
        .send(pdf);
    }
  );

  /* ── POST /public/shares/:token/onward — counter only ─────────────── */
  // No auth, no identity, no rate limiting — anyone holding the link
  // can call this an unbounded number of times, so onward_share_count
  // (and copy_click_count below) are trivially inflatable and should
  // be read as an upper-bound signal, not a trusted metric. Rate
  // limiting is explicitly out of scope for this slice (Joshua's call).
  fastify.post<{ Params: { token: string } }>(
    "/public/shares/:token/onward",
    async (request, reply) => {
      const share = await loadLiveShare(fastify, request.params.token);
      if (!share) return reply.status(404).send({ error: "share_not_found" });

      await fastify.adminDb
        .update(documentShares)
        .set({ onwardShareCount: sql`${documentShares.onwardShareCount} + 1` })
        .where(eq(documentShares.id, share.id));
      return reply.status(204).send();
    }
  );

  /* ── POST /public/shares/:token/copy-click — counter only ─────────── */
  fastify.post<{ Params: { token: string } }>(
    "/public/shares/:token/copy-click",
    async (request, reply) => {
      const share = await loadLiveShare(fastify, request.params.token);
      if (!share) return reply.status(404).send({ error: "share_not_found" });

      await fastify.adminDb
        .update(documentShares)
        .set({ copyClickCount: sql`${documentShares.copyClickCount} + 1` })
        .where(eq(documentShares.id, share.id));
      return reply.status(204).send();
    }
  );

  /* ── POST /public/shares/:token/copy — claim the shared document ─── */
  /**
   * The one route in the share family requiring a session (§4.4).
   * Copies exactly ONE document — the one the sharer actually shared
   * — into a brand-new, otherwise-empty workspace owned by the
   * caller. Deliberately NOT `lib/workspace-template-clone.ts`'s
   * `cloneWorkspaceFromSource`: that clones canvas state, every Moe
   * run/message/citation/source, and EVERY document in the sharer's
   * workspace. A stranger who clicks one shared document must not
   * walk away with the sharer's other files and research history —
   * see the sprinter brief §4.1. Nothing here reads or writes any
   * table `cloneWorkspaceFromSource` touches.
   *
   * Three phases, same reasoning as `documents/shares.ts`:
   *   1. Resolve the share + source document (adminDb — the caller
   *      has no membership on the sharer's workspace to RLS against).
   *      Idempotency check first: a caller who already claimed this
   *      share gets their existing workspace back, not a second one
   *      (every copy also duplicates the GCS object, so repeat clicks
   *      must not silently multiply storage).
   *   2. No transaction — copy the GCS object. Fast compared to the
   *      up-to-30s OnlyOffice conversion `shares.ts` guards against,
   *      but still an external call; kept out of the transaction on
   *      the same principle (see the warning below on
   *      `POST /documents/:docId/duplicate`, which does NOT follow
   *      this pattern — pre-existing, lower severity, intentionally
   *      left alone rather than replicated).
   *   3. Short transaction, RLS-scoped to the CALLER: create their
   *      workspace, one document, `created_from_share_id`. Never
   *      grants membership on the sharer's workspace; never writes to
   *      any row the sharer owns.
   *
   * ── The race the phase-1 idempotency check doesn't close ──────────
   * Phase 1's check is check-then-act: two concurrent calls (two tabs,
   * a client retry) can both pass it before either inserts. Migration
   * 0106's partial unique index on `workspaces
   * (created_from_share_id, owner_id)` is the DB-level backstop — the
   * loser's phase-3 insert raises a unique violation instead of
   * creating a duplicate. That's caught below: the loser deletes the
   * GCS object it just copied in phase 2 (nothing will ever reference
   * it — an orphan there is a storage leak, not just a wasted write)
   * and re-reads the winner's row so both callers return the same
   * `workspaceId`/`documentId`. The whole copy is never retried from
   * scratch — retrying would re-run phase 2 pointlessly and risks
   * looping on a constraint that won't stop failing for this caller.
   */
  fastify.post<{ Params: { token: string } }>(
    "/public/shares/:token/copy",
    { onRequest: [fastify.authenticate] },
    async (request, reply) => {
      const share = await loadLiveShare(fastify, request.params.token);
      if (!share) return reply.status(404).send({ error: "share_not_found" });

      const callerId = request.authUser!.id;
      const callerOrgId = request.authUser!.activeOrgId;
      if (!callerOrgId) {
        return reply.status(400).send({ error: "active_org_required" });
      }

      // Phase 1's idempotency check: a caller who already claimed this share gets their existing workspace back.
      const origin = { shareId: share.id };
      const existing = await existingCopy(fastify, origin, callerId);
      if (existing) return reply.send(existing);

      // Phases 2 and 3 (lib/document-shares/copy-document.ts): the share's own document, into the caller's workspace.
      const made = await copyDocumentToNewWorkspace(fastify, {
        source: share,
        callerId,
        callerOrgId,
        origin,
        log: request.log,
        logFields: { shareId: share.id },
      });
      if (made.status === "not_found") return reply.status(404).send({ error: "share_not_found" });

      let result: { workspaceId: string; documentId: string };
      let raceLost = false;
      if (made.status === "race_lost") {
        // Lost the race (migration 0106) — re-read the winner's row so both callers return the same ids.
        raceLost = true;
        const winner = await existingCopy(fastify, origin, callerId);
        if (!winner) throw made.error;
        result = winner;
      } else {
        result = { workspaceId: made.workspaceId, documentId: made.documentId };
      }

      // 201 for the caller that actually created the workspace; 200 for
      // a race-loser (or the phase-1 idempotency short-circuit above) —
      // both mean "here's your existing copy," not "just made a new one."
      // Migration 0151: a new account that copied a share came from it (set once, for an account made today only).
      await markCameFrom(fastify.db, callerId, "share").catch((err) =>
        request.log.warn({ err, userId: callerId }, "user firsts: came_from not recorded")
      );
      return reply.status(raceLost ? 200 : 201).send(result);
    }
  );
}
