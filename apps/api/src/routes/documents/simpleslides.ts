/**
 * simpleslides editing: a deck changed after it was made, by code (phase 0) and by hand (phase 1), and its versions.
 *
 *   GET   /documents/simpleslides/lines           → copy:slides.CHANGE_LINES as the Bench has it (the editor's words)
 *   GET   /documents/:id/simpleslides             → { version, deck }   (any member: the deck as stored)
 *   PATCH /documents/:id/simpleslides             { op: "move", slide, to } | { op: "delete", slide }
 *                                                 | { op: "duplicate", slide } | { op: "add", slide } (a blank
 *                                                 slide after it, the cover too), optional { version }
 *                                                 | { op: "words", slide, pieces: [{ k, was, now }], version }
 *                                                 → { version, n, slide, line, deck, typed?, long? }
 *                                                 | { op: "hide", slide, hidden } (3.5.12: a page left out of the
 *                                                 deck as shown, or shown again) | { op: "look", look } (3.5.12: the
 *                                                 deck drawn in another look, its words and figures unchanged)
 *   GET   /documents/simpleslides/looks           → { looks: [{ id, name }] }   the looks a deck can be drawn in
 *   POST  /documents/:id/simpleslides/spell       → { n }   the editing spell's version, when hand edits wait for one
 *   GET   /documents/:id/simpleslides/boxes?slide=…  → { slide, boxes }   each run of the slide's words, figure and
 *                                                   chart where the page draws them (editing on the slide), measured by
 *                                                   the slide renderer; boxes null when it can't measure now
 *   GET   /documents/:id/simpleslides/pdf         → the deck as a PDF (application/pdf, an attachment): one page per
 *                                                   slide, exactly as the viewer draws it, printed by the slide
 *                                                   renderer (simpleslides/export-pdf.ts). 503 { error: "export_unavailable",
 *                                                   message } when it can't be made now: never a broken file
 *   GET   /documents/:id/simpleslides/pptx        → the deck as an editable PowerPoint (simpleslides/export-pptx.ts):
 *                                                   its words as text boxes, tables as tables, charts as pictures
 *                                                   (as words when the renderer is down); 503 as /pdf if it fails
 *         …/pdf and …/pptx take an optional ?version=n: the version the deck keeps as n (file_versions), made the
 *                                                   same way (the change card's "Earlier version"); 404 no_version
 *                                                   when it keeps none, 400 for an n that is no number
 *   POST  /documents/:id/simpleslides/pptx-file   optional { fresh: true } → SimpleSlidesPptxFileReply   Open as
 *                                                   PPTX: the same file saved as a new .pptx document in the deck's
 *                                                   workspace, named "<deck>.pptx", naming the deck it was made from
 *                                                   (documents.made_from_document_id). One way: the deck is not
 *                                                   changed. A PPTX made from this deck before is offered instead of
 *                                                   a new one unless `fresh`; a fresh one never replaces it. Editors
 *                                                   only (a viewer can't add files); no model is called, so it costs
 *                                                   nothing. 503 as /pdf if it fails
 *   PATCH /documents/:id/simpleslides             { op: "picture", slide, slot?, from: { image } | { document } | null,
 *                                                 version } → as above: a picture placed by hand (Add, Replace,
 *                                                 Remove; simpleslides/hand-picture.ts). `image` is one the analyst just
 *                                                 uploaded (POST /workspaces/:ws/images/upload), `document` an image
 *                                                 file of the deck's workspace (a logo). Its bytes are re-encoded and
 *                                                 stored beside the deck (simpleslides/pictures.ts); it costs nothing.
 *   PATCH /documents/:id/simpleslides             { op: "figure", slide, from, nth, to, version } → as above: one figure
 *                                                 swapped by hand for another sourced figure (3.5.13;
 *                                                 simpleslides/hand-figure.ts). `to` must be one of the slide's choices:
 *   GET   /documents/:id/simpleslides/figure-choices?slide=…&ref=… → SimpleSlidesFigureChoicesRead: the kit's figures from the
 *                                                 slide's own sources, the same kind first. No model is called.
 *   GET   /documents/:id/file/versions            → [{ n, reason, note, createdAt, by, sizeBytes, current }], newest first
 *                                                   (every file with check-out: a deck, a Word, Excel or PowerPoint file)
 *   POST  /documents/:id/file/versions/:n/restore optional { version } → { version, n, line }   (a deck, or a
 *                                                   simplesheet: its bytes back through the one file lifecycle)
 *
 * The shapes mirror a simpledoc's (/documents/:id/simpledoc/versions …). Who may change a deck: someone who can edit
 * the workspace, and who holds its check-out when the workspace has two or more people (the same rule as an Office
 * file, lib/collab/leases.ts writeAccess); a restore also the owner's, as a simpledoc's. A version's content is read
 * with GET /workspaces/:workspaceId/documents/:docId/versions/:n/content (documents/index.ts).
 *
 * A change is the slides' order or count, by stable id; code draws the deck again from what was written
 * (simpleslides/deck.ts rebuildDeck, no model call) and saves it as a new version (simpleslides/store.ts saveDeck). A
 * deck made before editing (v1), or one whose material is missing, is refused with its line. Refusals carry the line
 * the analyst reads: `line` (its key) and `message` (copy:slides.CHANGE_LINES, filled), or a copy:collab.LINES key
 * for who holds the deck.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import {
  SIMPLE_PART_KEY,
  SIMPLE_PICTURE_ID,
  readPartPlace,
  simpleDeckEditable,
  slideCss,
  type SimplePicture,
  type SimplePictureSource,
  type FileVersionRow,
  type SimpleDeck,
  type SimpleSlidesBoxesRead,
  type SimpleSlidesChangeReply,
  type SimpleSlidesFigureChoicesRead,
  type SimpleSlidesFiguresRead,
  type SimpleSlidesOp,
  type SimpleSlidesPptxFileReply,
  type SimpleSlidesRead,
} from "@simplesurface/shared";
import { documents, fileVersions, images, simplesheets } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { deleteFile, getFile, putFile } from "../../lib/file-store.js";
import { distinctName } from "../../file-maker/moe-made.js";
import { boxesFor } from "../../lib/slide-boxes.js";
import { measureSlides, slideRenderAvailable } from "../../lib/slide-render.js";
import { attachmentHeader, deckPdf, exportFileName } from "../../simpleslides/export-pdf.js";
import { deckPptx } from "../../simpleslides/export-pptx.js";
import {
  finishExpired,
  leaseTypeOf,
  leaseWire,
  liveLeaseOf,
  namesOf,
  writeAccess,
} from "../../lib/collab/leases.js";
import { saveFileVersion, StaleFile } from "../../lib/collab/file-save.js";
import { moeChangingLine } from "../../lib/deck-edit-hold.js";
import { moeEditOn } from "../moe/deck-edit-services.js";
import { fill } from "../../moe-content/store.js";
import { simplesheetWebLines } from "../../sheets/web-lines.js";
import { maxSlides } from "../../document-agents/pptx.js";
import { changeLines } from "../../simpleslides/change-lines.js";
import {
  applySlideOp,
  lastPlace,
  placeOfOp,
  rebuildDeck,
  warnSourceFaults,
  type Rebuilt,
  type SlideKit,
  type SlideOp,
  withChartsRedrawn,
} from "../../simpleslides/deck.js";
import { applyWords, longerNow, piecesOf } from "../../simpleslides/hand.js";
import { placePicture } from "../../simpleslides/hand-picture.js";
import { applyFigure, figureChoices, SIMPLE_REF } from "../../simpleslides/hand-figure.js";
import {
  encodePicture,
  forRenderer,
  MAX_DECK_PICTURES,
  newPictureId,
  PictureRefused,
  pictureRecord,
  storePictures,
  slidePicturesOn,
  withPictureSrcs,
} from "../../simpleslides/pictures.js";
import { applyHide, applyLook, applyPlace, kitPath } from "../../simpleslides/deck.js";
import { slideLooks } from "../../slide-maker/theme.js";
import { offeredLooks, type LookSummary } from "../../simpleslides/bench/looks.js";
import { inWorkspaceLooks, loadWorkspaceLooks } from "../../simpleslides/bench/workspace-looks.js";
import {
  cutSpell,
  deckOf,
  readDeckAt,
  readShownDeck,
  readDeckKit,
  saveDeck,
  saveWorkingDeck,
  StaleDeck,
} from "../../simpleslides/store.js";
import { noteUserFirst } from "../../lib/user-firsts.js";
import { figurePassagesAt } from "../../simpleslides/figure-passages.js";
import { noteCopyExported } from "../../lib/library/export-event.js";

type Ctx = { userId: string; orgId: string | null };
type Line = keyof ReturnType<typeof changeLines>;

const UUID = /^[0-9a-f-]{36}$/i;
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SLIDE_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A download draws every page in the renderer: a few a minute per person is plenty. */
const EXPORT_LIMIT = { max: 10, timeWindow: "1 minute" } as const;
/** What the analyst reads when a download can't be made now (the web shows it as is). */
const EXPORT_UNAVAILABLE = {
  pdf: "The PDF couldn't be made just now. Try again in a minute.",
  pptx: "The PPTX couldn't be made just now. Try again in a minute.",
} as const;

/** Where a hand picture comes from, from a request's body: null (Remove), or undefined when it is not one. */
function sourceOf(v: unknown): SimplePictureSource | null | undefined {
  if (v === null) return null;
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (o && typeof o.image === "string" && UUID.test(o.image)) return { image: o.image };
  if (o && typeof o.document === "string" && UUID.test(o.document)) return { document: o.document };
  return undefined;
}

/** A change of the slides' order or count, from a request's body, or null when it is not one. */
function slideOpOf(body: unknown): SlideOp | null {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!b || typeof b.slide !== "string" || !SLIDE_ID.test(b.slide)) return null;
  if (b.op === "move")
    return typeof b.to === "number" && Number.isInteger(b.to)
      ? { op: "move", slide: b.slide, to: b.to }
      : null;
  if (b.op === "delete" || b.op === "duplicate") return { op: b.op, slide: b.slide };
  // A blank slide's words are the Bench's, never the caller's.
  if (b.op === "add") {
    const w = changeLines();
    return { op: "add", slide: b.slide, title: w.new_title, body: w.new_body };
  }
  return null;
}

/**
 * The looks a deck can be switched to, the default first (looks engine: the Bench's slides:look records), each named by
 * its record; a look with no record (classic, should the Bench lose it) by its line (`look_<id>`), else by its id.
 */
function lookList(): LookSummary[] {
  const lines = changeLines() as Record<string, string>;
  const offered = new Map(offeredLooks().map((l) => [l.id, l]));
  return slideLooks().map(
    (id) =>
      offered.get(id) ?? { id, name: lines[`look_${id}`] ?? id, when: "", tags: [], swatches: [] }
  );
}

/** The line each change writes (copy:slides.CHANGE_LINES). */
const OP_LINE = {
  move: "moved",
  delete: "deleted",
  duplicate: "duplicated",
  add: "added",
} as const satisfies Record<SlideOp["op"], Line>;

const simpleslidesRoutes: FastifyPluginAsync = async (fastify) => {
  const auth = { onRequest: [fastify.authenticate] };
  // Cohort first_edit_at (lib/user-firsts.ts): any deck change the person saved (every op of PATCH /simpleslides).
  fastify.addHook("onResponse", async (request, reply) => {
    if (
      request.method === "PATCH" &&
      request.routeOptions.url === "/documents/:id/simpleslides" &&
      reply.statusCode < 300
    )
      noteUserFirst(fastify.db, request.log, request.authUser?.id, "edit");
  });
  const ctxOf = (request: { authUser?: { id: string; activeOrgId: string | null } }): Ctx => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId,
  });

  /** A refusal in the deck's words (copy:slides.CHANGE_LINES). */
  const refuse = (
    reply: FastifyReply,
    status: number,
    line: Line,
    vars: Record<string, string> = {}
  ) => reply.status(status).send({ error: line, line, message: fill(changeLines()[line], vars) });

  /**
   * Looks S7: runs `fn` with the document's workspace's own looks (its templates) in the catalogue, read under the
   * caller's RLS (a member reads them; anyone else none), so the Look menu can switch a deck to one (`ws-…`) and a deck
   * in one keeps its logo through every change, as it was made. A document not found, or looks that can't be read, run
   * `fn` as before (the Bench's looks only).
   */
  async function inDocWorkspaceLooks<T>(ctx: Ctx, id: string, fn: () => Promise<T>): Promise<T> {
    if (!UUID.test(id)) return fn();
    const found = await withRLS(fastify.db, ctx, async (tx) => {
      const [doc] = await tx
        .select({ workspaceId: documents.workspaceId })
        .from(documents)
        .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
        .limit(1);
      return doc
        ? { workspaceId: doc.workspaceId, looks: await loadWorkspaceLooks(tx, doc.workspaceId) }
        : null;
    }).catch((err: unknown) => {
      fastify.log.warn({ err, documentId: id }, "looks.workspace_looks_unread");
      return null;
    });
    return found?.looks.length ? inWorkspaceLooks(found.workspaceId, found.looks, fn) : fn();
  }

  /** The document and the caller's role, under the caller's RLS. Sends the refusal. */
  async function docOf(reply: FastifyReply, ctx: Ctx, id: string) {
    if (!UUID.test(id)) {
      reply.status(404).send({ error: "document_not_found" });
      return null;
    }
    const found = await withRLS(fastify.db, ctx, async (tx) => {
      const [doc] = await tx
        .select({
          id: documents.id,
          workspaceId: documents.workspaceId,
          format: documents.format,
          storagePath: documents.storagePath,
          title: documents.title,
          sizeBytes: documents.sizeBytes,
          version: documents.version,
          uploadedBy: documents.uploadedBy,
          updatedBy: documents.updatedBy,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
        .limit(1);
      if (!doc) return null;
      const role = await getWorkspaceRole(tx, doc.workspaceId, ctx.userId);
      return role ? { ...doc, role } : null;
    });
    if (!found) reply.status(404).send({ error: "document_not_found" });
    return found;
  }

  /**
   * The caller may change this file now: theirs to edit (not a viewer), and its check-out theirs when the workspace has
   * two or more people (or the owner's, when `owner` allows it). Sends the refusal. A deck's rule, and a simplesheet's.
   */
  async function mayWrite(
    reply: FastifyReply,
    ctx: Ctx,
    doc: { id: string; workspaceId: string; role: string },
    opts: { owner?: boolean }
  ): Promise<boolean> {
    if (doc.role === "viewer") {
      reply.status(403).send({ error: "can_view", line: "can_view" });
      return false;
    }
    await finishExpired(fastify, { itemIds: [doc.id] }).catch(() => undefined);
    const w = await writeAccess(fastify, {
      itemId: doc.id,
      workspaceId: doc.workspaceId,
      userId: ctx.userId,
    });
    if (!w.ok && !(opts.owner && doc.role === "owner")) {
      const now = w.holder ? await liveLeaseOf(fastify, doc.id) : null;
      reply.status(409).send(
        w.holder
          ? {
              error: "checked_out",
              line: "holder",
              lease: now ? await leaseWire(fastify, now) : null,
            }
          : { error: "check_out_first", line: "check_out" }
      );
      return false;
    }
    return true;
  }

  /** Whether the document is a simplesheet (an xlsx Moe built, migration 0142), read under the caller's RLS. */
  async function isSimplesheet(ctx: Ctx, doc: { id: string; format: string }): Promise<boolean> {
    if (doc.format !== "xlsx") return false;
    const [row] = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({ id: simplesheets.documentId })
        .from(simplesheets)
        .where(eq(simplesheets.documentId, doc.id))
        .limit(1)
    );
    return !!row;
  }

  /**
   * A deck the caller may change now: theirs to edit (not a viewer), its check-out theirs when the workspace has two or
   * more people (or the owner's, when `owner` allows it), made since editing (v2, its kit stored), and at the version
   * they read when they say one. Sends the refusal; returns the document, its deck and its kit.
   */
  async function changeable(
    reply: FastifyReply,
    ctx: Ctx,
    id: string,
    version: unknown,
    opts: { owner?: boolean } = {}
  ) {
    const doc = await docOf(reply, ctx, id);
    if (!doc) return null;
    if (doc.format !== "simpleslides") {
      reply.status(400).send({ error: "not_simpleslides" });
      return null;
    }
    if (!(await mayWrite(reply, ctx, doc, opts))) return null;
    // Moe is changing this deck (a change asked in the chat holds its check-out): nothing else changes it meanwhile,
    // so the change saves over the deck it read (copy:collab.LINES moe_changing).
    const moe = await moeEditOn(fastify, doc.id);
    if (moe) {
      reply
        .status(409)
        .send({ error: "moe_changing", line: "moe_changing", message: moeChangingLine(moe) });
      return null;
    }
    if (typeof version === "number" && version !== doc.version) {
      refuse(reply, 409, "stale");
      return null;
    }
    const deck = await readDeckAt(doc.storagePath);
    if (!deck) {
      reply.status(404).send({ error: "document_not_found" });
      return null;
    }
    if (deck.v !== 2) {
      refuse(reply, 409, "before_editing");
      return null;
    }
    const kit = simpleDeckEditable(deck)
      ? await readDeckKit(doc.workspaceId, doc.id, deck).catch(() => null)
      : null;
    if (!kit) {
      refuse(reply, 409, "no_kit");
      return null;
    }
    return { doc, deck, kit };
  }

  // The editor's words: the Bench's version of copy:slides.CHANGE_LINES (the web starts from the shared defaults).
  fastify.get("/documents/simpleslides/lines", auth, async () => changeLines());

  // The looks a deck can be drawn in (slide-maker/theme.ts), the default first, each named by its Bench line.
  fastify.get("/documents/simpleslides/looks", auth, async () => lookList());

  fastify.get<{ Params: { id: string } }>(
    "/documents/:id/simpleslides",
    auth,
    async (request, reply) => {
      const doc = await docOf(reply, ctxOf(request), request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      const deck = await readShownDeck(doc.storagePath, doc.workspaceId, doc.id);
      if (!deck) return reply.status(404).send({ error: "document_not_found" });
      // Its pictures with their bytes (data: URIs): the frame shows them with no request of its own.
      return reply.send({
        version: doc.version,
        deck: await withPictureSrcs(doc.workspaceId, doc.id, deck),
        max: maxSlides(),
        pictures: slidePicturesOn() === 1,
      } satisfies SimpleSlidesRead);
    }
  );

  /**
   * Editing on the slide: the slide's boxes as the renderer measures the stored page (never HTML from the caller). A
   * renderer that is not configured, down, busy past its retries or from before /measure gives null, and the editor
   * types in its list instead. Any member may read them, as they may read the deck.
   */
  fastify.get<{ Params: { id: string }; Querystring: { slide?: string } }>(
    "/documents/:id/simpleslides/boxes",
    auth,
    async (request, reply) => {
      const slideId = request.query.slide;
      if (typeof slideId !== "string" || !SLIDE_ID.test(slideId))
        return reply.status(400).send({ error: "invalid_query" });
      const doc = await docOf(reply, ctxOf(request), request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      const deck = await readShownDeck(doc.storagePath, doc.workspaceId, doc.id);
      const slide = deck?.slides.find((s) => s.id === slideId);
      if (!deck || !slide) return refuse(reply, 404, "not_found");
      // Measured with the faces the page draws in only, as its frame embeds them (shared slideCss): the renderer is sent
      // and decodes one page's faces, not every face of the deck's look (a template's own can run to megabytes).
      const boxes = slideRenderAvailable()
        ? await boxesFor(slideCss(deck.css, slide.faces), slide.html, (d) => measureSlides(d))
        : null;
      return reply.send({ slide: slide.id, boxes } satisfies SimpleSlidesBoxesRead);
    }
  );

  /**
   * Click a figure to see the passage it comes from (3.5.14): every figure the deck's pages show, by ref, with the
   * passage it was read from, its period and its sources, worked out by code from the deck's kit (figure-passages.ts).
   * Any member may read them, as they may read the deck.
   */
  fastify.get<{ Params: { id: string } }>(
    "/documents/:id/simpleslides/figures",
    auth,
    async (request, reply) => {
      const doc = await docOf(reply, ctxOf(request), request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      if (!doc.storagePath) return reply.status(404).send({ error: "document_not_found" });
      const figures = await figurePassagesAt(doc.storagePath, "workspace", async () => {
        const deck = await readShownDeck(doc.storagePath, doc.workspaceId, doc.id);
        if (!deck) return null;
        const kit = await readDeckKit(doc.workspaceId, doc.id, deck).catch(() => null);
        return { deck, kit };
      });
      if (!figures) return reply.status(404).send({ error: "document_not_found" });
      return reply.send({ figures } satisfies SimpleSlidesFiguresRead);
    }
  );

  /**
   * 3.5.13: the sourced figures a slide's figure may be swapped for by hand (simpleslides/hand-figure.ts): the facts of
   * the deck's kit from the slide's own sources, the same kind first. Any member may read them, as they may read the
   * deck; a deck with no kit, or a slide that takes none, lists none.
   */
  fastify.get<{ Params: { id: string }; Querystring: { slide?: string; ref?: string } }>(
    "/documents/:id/simpleslides/figure-choices",
    auth,
    async (request, reply) => {
      const { slide: slideId, ref } = request.query;
      if (
        typeof slideId !== "string" ||
        !SLIDE_ID.test(slideId) ||
        typeof ref !== "string" ||
        ref.length > 80
      )
        return reply.status(400).send({ error: "invalid_query" });
      const doc = await docOf(reply, ctxOf(request), request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      const deck = await readDeckAt(doc.storagePath);
      if (!deck || !deck.slides.some((s) => s.id === slideId))
        return refuse(reply, 404, "not_found");
      const kit =
        deck.v === 2 && simpleDeckEditable(deck)
          ? await readDeckKit(doc.workspaceId, doc.id, deck).catch(() => null)
          : null;
      const choices = kit && SIMPLE_REF.test(ref) ? figureChoices(deck, kit, slideId, ref) : null;
      return reply.send({
        slide: slideId,
        ref,
        choices: choices ?? [],
      } satisfies SimpleSlidesFigureChoicesRead);
    }
  );

  /**
   * The deck a download is made from, as a reader is shown it (store.ts readShownDeck: its charts drawn again from its
   * kit when code now reads their values differently): as stored now, or, with `?version=n`, the version kept as n
   * (file_versions, read under the caller's RLS: the change card's "Earlier version"). Sends the refusal: 400 for a version that is no
   * number, 404 for one this deck does not keep or whose bytes are not a deck. Never the stored bytes themselves.
   */
  async function exportDeck(
    reply: FastifyReply,
    ctx: Ctx,
    doc: { id: string; workspaceId: string; storagePath: string | null },
    version: string | undefined
  ): Promise<SimpleDeck | null> {
    if (version === undefined) {
      const deck = await readShownDeck(doc.storagePath, doc.workspaceId, doc.id);
      if (!deck) reply.status(404).send({ error: "document_not_found" });
      return deck;
    }
    const n = /^[1-9][0-9]{0,8}$/.test(version) ? Number(version) : NaN;
    if (!Number.isInteger(n)) {
      reply.status(400).send({ error: "invalid_query" });
      return null;
    }
    const [v] = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({ storagePath: fileVersions.storagePath })
        .from(fileVersions)
        .where(and(eq(fileVersions.documentId, doc.id), eq(fileVersions.n, n)))
        .limit(1)
    );
    const deck = v ? await readShownDeck(v.storagePath, doc.workspaceId, doc.id) : null;
    if (!deck) refuse(reply, 404, "no_version");
    return deck;
  }

  /**
   * Download: the deck as stored, as a PDF. Any member may, as they may read the deck. The renderer's work is the cost,
   * so the route has its own small budget. A PDF that can't be made now is a 503 with the analyst's line (the web
   * shows it in our own UI), never a partial or empty file.
   */
  fastify.get<{ Params: { id: string }; Querystring: { version?: string } }>(
    "/documents/:id/simpleslides/pdf",
    { ...auth, config: { rateLimit: EXPORT_LIMIT } },
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docOf(reply, ctx, request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      const deck = await exportDeck(reply, ctx, doc, request.query.version);
      if (!deck) return;
      const pdf = await deckPdf(
        await forRenderer(await withPictureSrcs(doc.workspaceId, doc.id, deck)),
        {
          log: (msg, fields) => request.log.warn({ ...fields, documentId: doc.id }, msg),
        }
      );
      if (!pdf)
        return reply
          .status(503)
          .send({ error: "export_unavailable", message: EXPORT_UNAVAILABLE.pdf });
      noteUserFirst(fastify.db, request.log, request.authUser!.id, "export");
      noteCopyExported(fastify, request.log, request.authUser!.id, doc.id);
      return reply
        .header("content-type", "application/pdf")
        .header("content-disposition", attachmentHeader(exportFileName(doc.title, "pdf")))
        .header("cache-control", "private, no-store")
        .send(pdf);
    }
  );

  /**
   * Download: the deck as stored, as an editable PowerPoint. Made from the stored pages, placed where the renderer's
   * browser draws them (its /layout), each chart native when the deck's kit gives its values; the file is made without
   * the renderer too (laid out from the HTML, each chart then its words). Any member may, as for the PDF.
   */
  fastify.get<{ Params: { id: string }; Querystring: { version?: string } }>(
    "/documents/:id/simpleslides/pptx",
    { ...auth, config: { rateLimit: EXPORT_LIMIT } },
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docOf(reply, ctx, request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      const deck = await exportDeck(reply, ctx, doc, request.query.version);
      if (!deck) return;
      const pptx = await pptxOf(doc, deck, (msg, fields) =>
        request.log.warn({ ...fields, documentId: doc.id }, msg)
      );
      if (!pptx)
        return reply
          .status(503)
          .send({ error: "export_unavailable", message: EXPORT_UNAVAILABLE.pptx });
      noteUserFirst(fastify.db, request.log, request.authUser!.id, "export");
      noteCopyExported(fastify, request.log, request.authUser!.id, doc.id);
      return reply
        .header("content-type", PPTX_MIME)
        .header("content-disposition", attachmentHeader(exportFileName(doc.title, "pptx")))
        .header("cache-control", "private, no-store")
        .send(pptx);
    }
  );

  /**
   * The deck as an editable PowerPoint, as Download and Open as PPTX both hand it out; null when it can't be made now
   * (logged). The kit gives each chart its values (a native chart) and each slide its sources (its notes); without it
   * the file is still made, its charts as pictures.
   */
  async function pptxOf(
    doc: { id: string; workspaceId: string },
    deck: SimpleDeck,
    log: (msg: string, fields?: Record<string, unknown>) => void
  ): Promise<Buffer | null> {
    try {
      const kit = deck.kit
        ? await readDeckKit(doc.workspaceId, doc.id, deck).catch(() => null)
        : null;
      return await deckPptx(await withPictureSrcs(doc.workspaceId, doc.id, deck), { log, kit });
    } catch (e) {
      log("deck pptx could not be made", { error: (e as Error).message });
      return null;
    }
  }

  /**
   * Open as PPTX (24 Nov): the deck converted into a new .pptx document beside it, which the web opens in the editor
   * straight away. The new row names the deck (made_from_document_id); the deck itself is not touched, so it stays the
   * sourced original. Asked again, the newest PPTX made from this deck is offered (nothing made) unless the analyst
   * chose a fresh one, which is always a new file: the one before may hold edits made in the editor.
   */
  fastify.post<{ Params: { id: string }; Body: { fresh?: unknown } | null }>(
    "/documents/:id/simpleslides/pptx-file",
    { ...auth, config: { rateLimit: EXPORT_LIMIT } },
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docOf(reply, ctx, request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      // A viewer can't add files to the workspace (K2); Download is theirs.
      if (doc.role === "viewer")
        return reply.status(403).send({ error: "can_view", line: "can_view" });
      const fresh = request.body?.fresh === true;
      // The newest PPTX made from this deck, if any (run inside the lock below too, so two asks make one file).
      const madeBefore = async (tx: Database) => {
        const [row] = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(
            and(
              eq(documents.madeFromDocumentId, doc.id),
              eq(documents.workspaceId, doc.workspaceId),
              eq(documents.format, "pptx"),
              isNull(documents.deletedAt)
            )
          )
          .orderBy(desc(documents.createdAt))
          .limit(1);
        return row ?? null;
      };
      const offer = (before: { id: string; title: string }) =>
        reply.send({
          made: false,
          existing: { documentId: before.id, title: before.title },
        } satisfies SimpleSlidesPptxFileReply);
      if (!fresh) {
        const before = await withRLS(fastify.db, ctx, madeBefore);
        if (before) return offer(before);
      }
      const deck = await readShownDeck(doc.storagePath, doc.workspaceId, doc.id);
      if (!deck) return reply.status(404).send({ error: "document_not_found" });
      const log = (msg: string, fields?: Record<string, unknown>) =>
        request.log.warn({ ...fields, documentId: doc.id }, msg);
      const pptx = await pptxOf(doc, deck, log);
      const unavailable = () =>
        reply.status(503).send({ error: "export_unavailable", message: EXPORT_UNAVAILABLE.pptx });
      if (!pptx) return unavailable();
      const fileName = exportFileName(doc.title, "pptx");
      // A random id per file: two made in the same millisecond never share (and overwrite) one stored object.
      const storagePath = `workspaces/${doc.workspaceId}/${randomUUID()}-${fileName}`;
      try {
        await putFile(storagePath, pptx, PPTX_MIME);
      } catch (e) {
        log("deck pptx could not be saved", { error: (e as Error).message });
        return unavailable();
      }
      // The check, the name and the new row in one transaction, one ask per deck at a time: two asks at once make one
      // file (not fresh) or two with distinct names (fresh), never two rows with one title.
      let created: { made: boolean; id: string; title: string };
      try {
        created = await withRLS(fastify.db, ctx, async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`simpleslides-pptx-file:${doc.id}`}))`
          );
          if (!fresh) {
            const before = await madeBefore(tx);
            if (before) return { made: false as const, ...before };
          }
          const rows = await tx
            .select({
              position: documents.position,
              title: documents.title,
              deletedAt: documents.deletedAt,
            })
            .from(documents)
            .where(eq(documents.workspaceId, doc.workspaceId));
          const position = rows.length ? Math.max(...rows.map((r) => r.position)) + 1 : 0;
          // A fresh PPTX never takes the name of a file the workspace holds: "<deck> (2).pptx".
          const title = distinctName(
            fileName,
            rows.filter((r) => !r.deletedAt).map((r) => r.title)
          );
          const [row] = await tx
            .insert(documents)
            .values({
              workspaceId: doc.workspaceId,
              title,
              format: "pptx",
              mimeType: PPTX_MIME,
              sizeBytes: pptx.length,
              storagePath,
              fileId: randomUUID(),
              uploadedBy: ctx.userId,
              position,
              version: 1,
              updatedBy: ctx.userId,
              madeFromDocumentId: doc.id,
            })
            .returning({ id: documents.id, title: documents.title });
          return { made: true as const, ...row! };
        });
      } catch (e) {
        // No row names the stored file: remove it, and say the file can't be made now (never a raw 500).
        log("deck pptx could not be recorded", { error: (e as Error).message });
        await deleteFile(storagePath).catch((err: Error) =>
          log("deck pptx left in the store", { error: err.message, storagePath })
        );
        return unavailable();
      }
      if (!created.made) {
        // Made by the ask that held the lock first: offer that one; the bytes made here are not needed.
        await deleteFile(storagePath).catch((err: Error) =>
          log("deck pptx left in the store", { error: err.message, storagePath })
        );
        return offer(created);
      }
      return reply.status(201).send({
        made: true,
        documentId: created.id,
        title: created.title,
      } satisfies SimpleSlidesPptxFileReply);
    }
  );

  // The body is read as unknown (slideOpOf checks every field); SimpleSlidesOp is its shape.
  fastify.patch<{ Params: { id: string }; Body: Partial<SimpleSlidesOp> | null }>(
    "/documents/:id/simpleslides",
    auth,
    async (request, reply) =>
      inDocWorkspaceLooks(ctxOf(request), request.params.id, () => change(request, reply))
  );

  /** A deck drawn again to be saved, a source mark that disagrees with its foot logged (deck.ts warnSourceFaults). */
  const redraw = (documentId: string, deck: SimpleDeck, kit: SlideKit): Rebuilt =>
    warnSourceFaults(rebuildDeck(deck, kit), (fields, msg, level) =>
      fastify.log[level ?? "warn"]({ ...fields, documentId }, msg)
    );

  /** A change to a deck (the PATCH above), with its workspace's own looks in the catalogue. */
  async function change(
    request: FastifyRequest<{ Params: { id: string }; Body: Partial<SimpleSlidesOp> | null }>,
    reply: FastifyReply
  ) {
    const ctx = ctxOf(request);
    if (request.body?.op === "words") return words(request, reply, ctx);
    if (request.body?.op === "picture") return picture(request, reply, ctx);
    // 3.5.12: hide a slide, the deck's look (SimpleSlidesHideOp, SimpleSlidesLookOp; each checks its own body).
    const kind = (request.body as { op?: unknown } | null)?.op;
    if (kind === "hide") return hide(request, reply, ctx);
    if (kind === "look") return look(request, reply, ctx);
    // 3.5.13: a part of a page moved or resized by hand (SimpleSlidesPlaceOp; it checks its own body).
    if (kind === "place") return place(request, reply, ctx);
    // 3.5.13: a figure swapped by hand for another sourced figure (SimpleSlidesFigureOp).
    if (kind === "figure") return figure(request, reply, ctx);
    const op = slideOpOf(request.body);
    if (!op) return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, request.body?.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    const changed = applySlideOp(deck, op, { max: maxSlides() });
    if ("refused" in changed)
      return changed.refused === "bad_place"
        ? refuse(reply, 400, "bad_place", { n: String(lastPlace(deck)) })
        : changed.refused === "too_many"
          ? refuse(reply, 409, "too_many", { max: String(maxSlides()) })
          : refuse(reply, changed.refused === "not_found" ? 404 : 409, changed.refused);
    const drawn: SimpleDeck = redraw(doc.id, changed.deck, kit).deck;
    // 23 Nov walk: copying slide 3 said "Slide 4 copied." (the copy's place); the line names the slide copied.
    const at = placeOfOp(op, deck, drawn, changed.slide);
    const line = fill(changeLines()[OP_LINE[op.op]], { n: String(at) });
    try {
      const saved = await saveDeck(fastify, {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        expect: doc.version,
        before: doc,
        deck: drawn,
        reason: "edit",
        note: line,
        userId: ctx.userId,
      });
      return reply.send({
        ...saved,
        slide: changed.slide,
        line,
        deck: await withPictureSrcs(doc.workspaceId, doc.id, drawn),
      } satisfies SimpleSlidesChangeReply);
    } catch (err) {
      if (err instanceof StaleDeck) return refuse(reply, 409, "stale");
      throw err;
    }
  }

  /**
   * Words typed by hand on one slide (phase 1): put back into its written form (hand.ts), the deck drawn again through
   * the guard, and saved into the working copy (store.ts saveWorkingDeck: no version row; the spell's is cut later). A
   * change that would make the slide fail a check it passed is refused, so the last resort never takes typed words out.
   */
  async function words(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    const pieces = piecesOf(b.pieces);
    if (typeof b.slide !== "string" || !SLIDE_ID.test(b.slide) || !pieces)
      return reply.status(400).send({ error: "invalid_body" });
    // A save as the analyst pauses always says which version it was typed on.
    if (typeof b.version !== "number") return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    // Placed by the page the editor typed on: the deck as a reader is shown it (store.ts readShownDeck), its charts
    // drawn again when code now reads them differently. That drawing is kept, so the deck is drawn once; a deck with no
    // chart is drawn only once its words are placed, and one that cannot be drawn is placed on its stored page.
    let was: Rebuilt | undefined;
    const shown = withChartsRedrawn(deck, kit, () => (was = rebuildDeck(deck, kit)).deck);
    const typed = applyWords(deck, b.slide, pieces, shown);
    if ("refused" in typed)
      return refuse(reply, typed.refused === "not_found" ? 404 : 409, typed.refused);
    was ??= rebuildDeck(deck, kit);
    const before = was.checked.get(b.slide);
    const drawn = redraw(doc.id, typed.deck, kit);
    const now = drawn.checked.get(b.slide);
    const hard = (a: typeof now) => a?.failures.filter((f) => !f.soft).length ?? 0;
    if (hard(now) > hard(before)) return refuse(reply, 409, "words_unmatched");
    // The cover's sentence is drawn only while every figure in it is a fact's (assemble.ts coverSubtitle): a figure
    // typed into it would take the whole sentence off the cover, so it is refused instead.
    const sub = (d: SimpleDeck) =>
      d.slides[0]?.id === b.slide && /class="ss-sub"/.test(d.slides[0]!.html);
    if (sub(was.deck) && !sub(drawn.deck)) return refuse(reply, 409, "cover_figure");
    const at = drawn.deck.slides.findIndex((s) => s.id === b.slide) + 1;
    try {
      const saved = await saveWorkingDeck(fastify, {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        expect: doc.version,
        before: doc,
        deck: drawn.deck,
        userId: ctx.userId,
      });
      // "Long for this slide" only when this change drew the slide smaller than it was (staging walk, 26 Nov: one word
      // typed over on a slide already drawn smaller said so on every save).
      const scale = drawn.pages.get(b.slide)?.fit.scale ?? 1;
      const scaleBefore = was.pages.get(b.slide)?.fit.scale ?? 1;
      return reply.send({
        ...saved,
        slide: b.slide,
        line: fill(changeLines().saved, { n: String(at) }),
        deck: await withPictureSrcs(doc.workspaceId, doc.id, drawn.deck),
        typed: typed.typed,
        long: longerNow(scaleBefore, scale),
      } satisfies SimpleSlidesChangeReply);
    } catch (err) {
      if (err instanceof StaleDeck) return refuse(reply, 409, "stale");
      throw err;
    }
  }

  /**
   * A picture placed by hand (Add, Replace, Remove): its bytes read from where the analyst put them (an upload of
   * theirs, or an image file of this workspace, under their RLS), re-encoded and stored beside the deck, then placed by
   * code (hand-picture.ts) and the deck drawn again and saved as a version. Pictures added by hand cost nothing.
   */
  async function picture(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    const slot = b.slot === undefined || b.slot === null ? null : b.slot;
    const from = sourceOf(b.from);
    if (
      typeof b.slide !== "string" ||
      !SLIDE_ID.test(b.slide) ||
      (slot !== null && (typeof slot !== "string" || !SIMPLE_PICTURE_ID.test(slot))) ||
      from === undefined ||
      (from === null && slot === null) ||
      typeof b.version !== "number"
    )
      return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    let next: { id: string; pic: SimplePicture } | null = null;
    // Pictures ship behind the Bench switch (setting:slides.pictures.enabled); a picture already there can always go.
    if (from && slidePicturesOn() !== 1) return refuse(reply, 409, "picture_off");
    if (from) {
      const have = Object.keys(deck.pictures ?? {}).filter((id) => id !== slot).length;
      if (have >= MAX_DECK_PICTURES)
        return refuse(reply, 409, "picture_full", { n: String(MAX_DECK_PICTURES) });
      const found = await pictureSource(ctx, doc.workspaceId, from);
      if (!found) return refuse(reply, 404, "picture_missing");
      let enc;
      try {
        enc = await encodePicture(found.bytes);
      } catch (err) {
        if (err instanceof PictureRefused) return refuse(reply, 400, "picture_bad");
        throw err;
      }
      await storePictures(doc.workspaceId, doc.id, [enc]);
      next = { id: newPictureId(), pic: pictureRecord(enc, found.by, found.alt) };
    }
    const placed = placePicture(deck, b.slide, slot as string | null, next);
    if ("refused" in placed)
      return refuse(reply, placed.refused === "not_found" ? 404 : 409, placed.refused);
    const drawn = redraw(doc.id, placed.deck, kit).deck;
    const at = drawn.slides.findIndex((s) => s.id === b.slide) + 1;
    const line = fill(
      changeLines()[!next ? "picture_removed" : slot ? "picture_replaced" : "picture_added"],
      { n: String(at) }
    );
    return saveChange(reply, ctx, doc, drawn, b.slide, line);
  }

  /** A change that is not words typed by hand: the deck drawn again, saved as a new version with its line. */
  async function saveChange(
    reply: FastifyReply,
    ctx: Ctx,
    doc: NonNullable<Awaited<ReturnType<typeof changeable>>>["doc"],
    drawn: SimpleDeck,
    slide: string | undefined,
    line: string
  ) {
    try {
      const saved = await saveDeck(fastify, {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        expect: doc.version,
        before: doc,
        deck: drawn,
        reason: "edit",
        note: line,
        userId: ctx.userId,
      });
      return reply.send({
        ...saved,
        ...(slide ? { slide } : {}),
        line,
        deck: await withPictureSrcs(doc.workspaceId, doc.id, drawn),
      } satisfies SimpleSlidesChangeReply);
    } catch (err) {
      if (err instanceof StaleDeck) return refuse(reply, 409, "stale");
      throw err;
    }
  }

  /**
   * A hand picture's bytes, read under the caller's RLS: an image any member uploaded to this workspace (the `images` row, as RLS lets them read it),
   * or an image file of this workspace (a `documents` row of format "image": a logo). Null when it is not theirs to
   * read, not in this workspace, or not stored.
   */
  async function pictureSource(
    ctx: Ctx,
    workspaceId: string,
    from: SimplePictureSource
  ): Promise<{ bytes: Buffer; by: SimplePicture["by"]; alt: string } | null> {
    const row = await withRLS(fastify.db, ctx, async (tx) => {
      if ("image" in from) {
        const [r] = await tx
          .select({ path: images.gcsPath })
          .from(images)
          .where(and(eq(images.id, from.image), eq(images.workspaceId, workspaceId)))
          .limit(1);
        return r ? { path: r.path, by: "hand" as const, alt: "" } : null;
      }
      const [r] = await tx
        .select({ path: documents.storagePath, title: documents.title, format: documents.format })
        .from(documents)
        .where(
          and(
            eq(documents.id, from.document),
            eq(documents.workspaceId, workspaceId),
            isNull(documents.deletedAt)
          )
        )
        .limit(1);
      return r?.path && r.format === "image"
        ? { path: r.path, by: "file" as const, alt: r.title.replace(/\.[a-z0-9]+$/i, "") }
        : null;
    });
    if (!row) return null;
    const bytes = await getFile(row.path).catch(() => null);
    return bytes ? { bytes, by: row.by, alt: row.alt } : null;
  }

  /**
   * A page hidden or shown again (3.5.12): code only, saved as a version like any change. The deck is drawn again so the
   * page marks, the cover's counts and the Sources list are the shown pages' (deck.ts rebuildDeck).
   */
  async function hide(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    if (typeof b.slide !== "string" || !SLIDE_ID.test(b.slide) || typeof b.hidden !== "boolean")
      return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    const changed = applyHide(deck, b.slide, b.hidden);
    if ("refused" in changed)
      return refuse(reply, changed.refused === "not_found" ? 404 : 409, changed.refused);
    const drawn = redraw(doc.id, changed.deck, kit).deck;
    const at = drawn.slides.findIndex((s) => s.id === b.slide) + 1;
    const line = fill(changeLines()[b.hidden ? "hidden_line" : "shown_line"], { n: String(at) });
    return saveChange(reply, ctx, doc, drawn, b.slide, line);
  }

  /**
   * A part of a page moved or resized by hand (3.5.13): code only, saved as a version like any change. The placement is
   * stored on the slide and drawn by code (deck.ts framedPage: a style code writes on the part), so the picture, Present,
   * the PDF, the PPTX and a share link all show it; the page's words and figures are unchanged.
   */
  async function place(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    const to = b.place === null ? null : readPartPlace(b.place);
    if (
      typeof b.slide !== "string" ||
      !SLIDE_ID.test(b.slide) ||
      typeof b.part !== "string" ||
      !SIMPLE_PART_KEY.test(b.part) ||
      (b.place !== null && !to) ||
      typeof b.version !== "number"
    )
      return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    const page = rebuildDeck(deck, kit).pages.get(b.slide);
    const changed = applyPlace(deck, b.slide, b.part, to, page);
    if ("refused" in changed)
      return refuse(reply, changed.refused === "not_found" ? 404 : 409, changed.refused);
    const drawn = redraw(doc.id, changed.deck, kit).deck;
    const at = drawn.slides.findIndex((s) => s.id === b.slide) + 1;
    const key =
      changed.kind === "reset"
        ? "place_reset_line"
        : changed.kind === "resized"
          ? "resized_line"
          : "placed_line";
    return saveChange(reply, ctx, doc, drawn, b.slide, fill(changeLines()[key], { n: String(at) }));
  }
  /**
   * A figure swapped by hand (3.5.13): only for one of the slide's sourced choices (hand-figure.ts), so every number
   * keeps its source. The deck is drawn again through the guard; a swap that makes the slide fail a check it passed is
   * refused (as typed words are), and the cover's sentence must still be drawn. Saved as a version like any change.
   */
  async function figure(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    if (
      typeof b.slide !== "string" ||
      !SLIDE_ID.test(b.slide) ||
      typeof b.from !== "string" ||
      b.from.length > 80 ||
      typeof b.to !== "string" ||
      b.to.length > 80 ||
      !Number.isInteger(b.nth) ||
      (b.nth as number) < 0 ||
      (b.nth as number) > 200 ||
      typeof b.version !== "number"
    )
      return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    const picked = applyFigure(deck, kit, {
      slide: b.slide,
      from: b.from,
      nth: b.nth as number,
      to: b.to,
    });
    if ("refused" in picked)
      return refuse(reply, picked.refused === "not_found" ? 404 : 409, picked.refused);
    const was = rebuildDeck(deck, kit);
    const drawn = redraw(doc.id, picked.deck, kit);
    const hard = (a: ReturnType<typeof was.checked.get>) =>
      a?.failures.filter((f) => !f.soft).length ?? 0;
    if (hard(drawn.checked.get(b.slide)) > hard(was.checked.get(b.slide)))
      return refuse(reply, 409, "figure_unmatched");
    const sub = (d: SimpleDeck) =>
      d.slides[0]?.id === b.slide && /class="ss-sub"/.test(d.slides[0]!.html);
    if (sub(was.deck) && !sub(drawn.deck)) return refuse(reply, 409, "figure_unmatched");
    const at = drawn.deck.slides.findIndex((s) => s.id === b.slide) + 1;
    const line = fill(changeLines().figure_changed, {
      n: String(at),
      fig: picked.fig,
      source: picked.source,
    });
    return saveChange(reply, ctx, doc, drawn.deck, b.slide, line);
  }

  /**
   * The deck in another look (3.5.12): the kit with its look changed is stored beside the deck under its own name (the
   * one before stays, for the versions that name it), and every page is drawn again from what was written, so the words
   * and figures are the same. Saved as a version like any change; restoring the one before brings the old look back.
   */
  async function look(
    request: { params: { id: string }; body: unknown },
    reply: FastifyReply,
    ctx: Ctx
  ) {
    const b = request.body as Record<string, unknown>;
    if (typeof b.look !== "string" || !/^[a-z0-9_-]{1,40}$/.test(b.look))
      return reply.status(400).send({ error: "invalid_body" });
    const got = await changeable(reply, ctx, request.params.id, b.version);
    if (!got) return;
    const { doc, deck, kit } = got;
    const changed = applyLook(deck, kit, b.look, slideLooks());
    if ("refused" in changed) return refuse(reply, 409, changed.refused);
    const at = kitPath(doc.workspaceId, doc.id, changed.sha);
    if (!at) return refuse(reply, 409, "no_kit");
    if (!(await getFile(at))) await putFile(at, changed.bytes, "application/json");
    const drawn = redraw(doc.id, changed.deck, changed.kit).deck;
    const name = lookList().find((l) => l.id === b.look)?.name ?? b.look;
    const line = fill(changeLines().look_changed, { look: name });
    return saveChange(reply, ctx, doc, drawn, undefined, line);
  }

  // The editing spell ends (the analyst leaves the editor): its working copy becomes a version, once.
  fastify.post<{ Params: { id: string } }>(
    "/documents/:id/simpleslides/spell",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docOf(reply, ctx, request.params.id);
      if (!doc) return;
      if (doc.format !== "simpleslides")
        return reply.status(400).send({ error: "not_simpleslides" });
      if (doc.role === "viewer")
        return reply.status(403).send({ error: "can_view", line: "can_view" });
      const n = await cutSpell(fastify, {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        before: doc,
      });
      return reply.send({ n });
    }
  );

  fastify.get<{ Params: { id: string } }>(
    "/documents/:id/file/versions",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docOf(reply, ctx, request.params.id);
      if (!doc) return;
      if (leaseTypeOf(doc.format) !== "file")
        return reply.status(400).send({ error: "no_file_versions" });
      // Read under the caller's RLS (file_versions is member-readable, migration 0134).
      const rows = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({
            n: fileVersions.n,
            reason: fileVersions.reason,
            note: fileVersions.note,
            createdAt: fileVersions.createdAt,
            createdBy: fileVersions.createdBy,
            sizeBytes: fileVersions.sizeBytes,
            storagePath: fileVersions.storagePath,
          })
          .from(fileVersions)
          .where(eq(fileVersions.documentId, doc.id))
          .orderBy(desc(fileVersions.n))
          .limit(200)
      );
      // Who wrote each, by the name People shows (their address when they have none).
      const names = await namesOf(
        fastify,
        rows.map((r) => r.createdBy).filter((x): x is string => !!x)
      );
      return reply.send(
        rows.map((r) => ({
          n: r.n,
          reason: r.reason,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
          by: r.createdBy ? { id: r.createdBy, name: names.get(r.createdBy) ?? null } : null,
          sizeBytes: r.sizeBytes,
          current: r.storagePath === doc.storagePath,
        })) satisfies FileVersionRow[]
      );
    }
  );

  /**
   * A simplesheet's version n back as the next version (reason "restore"): the holder's or the owner's, as a deck's.
   * The bytes are copied as they are; `replaced` keeps an editing session opened before it from saving over it.
   */
  async function restoreSheet(
    reply: FastifyReply,
    ctx: Ctx,
    doc: NonNullable<Awaited<ReturnType<typeof docOf>>>,
    n: number,
    version: unknown
  ) {
    const stale = () =>
      reply
        .status(409)
        .send({ error: "stale", line: "stale", message: simplesheetWebLines().stale });
    if (!(await mayWrite(reply, ctx, doc, { owner: true }))) return;
    if (typeof version === "number" && version !== doc.version) return stale();
    const [v] = await withRLS(fastify.db, ctx, (tx) =>
      tx
        .select({ storagePath: fileVersions.storagePath })
        .from(fileVersions)
        .where(and(eq(fileVersions.documentId, doc.id), eq(fileVersions.n, n)))
        .limit(1)
    );
    const bytes = v ? await getFile(v.storagePath) : null;
    if (!bytes) return refuse(reply, 404, "no_version");
    const line = fill(changeLines().restored, { n: String(n) });
    try {
      const saved = await saveFileVersion(fastify, {
        documentId: doc.id,
        workspaceId: doc.workspaceId,
        expect: doc.version,
        before: doc,
        bytes,
        mime: XLSX_MIME,
        ext: "xlsx",
        reason: "restore",
        note: line,
        userId: ctx.userId,
        replaced: true,
      });
      return reply.send({
        version: saved.version,
        n: saved.n,
        line,
      } satisfies SimpleSlidesChangeReply);
    } catch (err) {
      if (err instanceof StaleFile) return stale();
      throw err;
    }
  }

  fastify.post<{ Params: { id: string; n: string }; Body: unknown }>(
    "/documents/:id/file/versions/:n/restore",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const n = Number(request.params.n);
      if (!Number.isInteger(n) || n < 1) return refuse(reply, 404, "no_version");
      // `undo` (3.5.12/3.5.13): the editor's Undo or the change card's: kept as "Undone" in Versions, with its line.
      const body = (request.body ?? {}) as { version?: unknown; undo?: unknown };
      // A simplesheet's version comes back as its bytes, through the one file lifecycle (lib/collab/file-save.ts);
      // every other file restored here is a deck.
      const file = await docOf(reply, ctx, request.params.id);
      if (!file) return;
      if (await isSimplesheet(ctx, file)) return restoreSheet(reply, ctx, file, n, body.version);
      const got = await changeable(reply, ctx, request.params.id, body.version, { owner: true });
      if (!got) return;
      const { doc } = got;
      const [v] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ storagePath: fileVersions.storagePath })
          .from(fileVersions)
          .where(and(eq(fileVersions.documentId, doc.id), eq(fileVersions.n, n)))
          .limit(1)
      );
      const bytes = v ? await getFile(v.storagePath) : null;
      // Only a deck comes back as a deck; its bytes are copied as they are, to an object of its own.
      if (!bytes || !deckOf(bytes)) return refuse(reply, 404, "no_version");
      const undo = body.undo === true;
      const line = fill(changeLines()[undo ? "undone" : "restored"], { n: String(n) });
      try {
        const saved = await saveDeck(fastify, {
          documentId: doc.id,
          workspaceId: doc.workspaceId,
          expect: doc.version,
          before: doc,
          deck: bytes,
          reason: undo ? "undo" : "restore",
          note: line,
          userId: ctx.userId,
        });
        return reply.send({ ...saved, line } satisfies SimpleSlidesChangeReply);
      } catch (err) {
        if (err instanceof StaleDeck) return refuse(reply, 409, "stale");
        throw err;
      }
    }
  );
};

export default simpleslidesRoutes;
