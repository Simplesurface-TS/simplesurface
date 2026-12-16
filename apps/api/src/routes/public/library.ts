/**
 * The public Library (Library pilot, migration 0150): published publications anyone can read, no session needed, and
 * "Open in Simplesurface" per item, which makes the reader their own copy.
 *
 * GET  /public/library                              published publications, newest first (the /library index)
 * GET  /public/library/featured                     the one the landing page previews, or 404
 * GET  /public/library/:slug                        one publication and its current items (the page's server render)
 * GET  /public/library/:slug/items/:itemId/deck     a deck item's pages, and each figure's source
 * GET  /public/library/:slug/items/:itemId/workbook a workbook item's cells (worked out at publish)
 * GET  /public/library/:slug/items/:itemId/simpledoc a report item's content
 * GET  /public/library/:slug/items/:itemId/cover.png  a deck item's first page, for the page's preview image
 * GET  /public/library/:slug/items/:itemId/download a workbook item as its XLSX file
 * POST /public/library/:slug/events                 the funnel: one thing a reader did
 * GET  /public/library/:slug/items/:itemId/my-copy  (signed in) the reader's copy of it, if they made one
 * POST /public/library/:slug/items/:itemId/copy     (signed in) make the reader's own copy
 *
 * Only a PUBLISHED publication's CURRENT edition is ever served: an unpublished one, an earlier edition's item, or an
 * unknown slug is the same 404 on every route, copies included. What is served is the item's frozen snapshot
 * (lib/library/publish.ts), read through the same helpers as a share link (lib/document-shares/shared-doc.ts), and
 * copied by the same copy flow (lib/document-shares/copy-document.ts). Share links (routes/public/shares.ts) are
 * untouched: they stay noindex, expire and revoke exactly as before.
 *
 * These JSON answers are marked noindex too (`X-Robots-Tag`): the indexable thing is the web page at /library/<slug>
 * on the marketing host, never the API.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  documents,
  publicationEvents,
  publicationItems,
  publications,
  users,
  type PublicationItemRow,
  type PublicationRow,
} from "../../db/schema.js";
import { deckCoverPng, publicDeck } from "../../lib/document-shares/deck-share.js";
import { publicSimpleDocJSON } from "../../lib/document-shares/simpledoc-share.js";
import {
  loadSharedDeck,
  loadSharedDeckRow,
  loadSharedSimpleDoc,
  type DocRef,
} from "../../lib/document-shares/shared-doc.js";
import {
  copyDocumentToNewWorkspace,
  existingCopy,
} from "../../lib/document-shares/copy-document.js";
import { readShownDeck } from "../../simpleslides/store.js";
import { forRenderer, withPictureSrcs } from "../../simpleslides/pictures.js";
import { getFile } from "../../lib/file-store.js";
import { classifyReferrer } from "../../lib/library/referrer.js";
import type { ItemReader } from "../../lib/library/reader.js";

const byAddress = (req: { ip: string }) => req.ip;
/** A reader's browser posts a handful of events a minute; a script posting more is cut off. */
const EVENTS_LIMIT = { max: 120, timeWindow: "1 minute", keyGenerator: byAddress };
/** Asked by the web server for every visitor (one address for all): a ceiling for a runaway server only. */
const COVER_LIMIT = { max: 1200, timeWindow: "1 minute", keyGenerator: byAddress };
const DOWNLOAD_LIMIT = { max: 20, timeWindow: "1 minute", keyGenerator: byAddress };

/** Published pages change only when an admin republishes or unpublishes: a minute in shared caches is fine. */
const PUBLIC_CACHE = "public, max-age=60";

const SIGNUP_WINDOW_MS = 24 * 60 * 60 * 1000;

const eventSchema = z
  .object({
    type: z.enum(["view", "slide_moved", "source_opened", "open_clicked"]),
    itemId: z.string().uuid().optional(),
    visitorId: z
      .string()
      .min(8)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    referrer: z.string().max(2000).optional(),
    utmSource: z.string().max(100).optional(),
  })
  .strict();

const copySchema = z
  .object({
    visitorId: z
      .string()
      .min(8)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    /** The reader started this copy signed out and signed up on the way (the page's resume flag). */
    viaSignup: z.boolean().optional(),
  })
  .strict();

type Live = { pub: PublicationRow; items: PublicationItemRow[] };

/** A published publication and its current edition's items; null for anything else (one 404 for all of it). */
async function loadLive(fastify: FastifyInstance, slug: string): Promise<Live | null> {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
  const [pub] = await fastify.adminDb
    .select()
    .from(publications)
    .where(and(eq(publications.slug, slug), eq(publications.status, "published")))
    .limit(1);
  if (!pub) return null;
  const items = await fastify.adminDb
    .select()
    .from(publicationItems)
    .where(
      and(eq(publicationItems.publicationId, pub.id), eq(publicationItems.edition, pub.edition))
    )
    .orderBy(asc(publicationItems.position));
  return { pub, items };
}

/** One current item of a published publication, with its frozen snapshot; null otherwise. */
async function loadItem(
  fastify: FastifyInstance,
  slug: string,
  itemId: string
): Promise<{ pub: PublicationRow; item: PublicationItemRow; snap: DocRef } | null> {
  const live = await loadLive(fastify, slug);
  const item = live?.items.find((i) => i.id === itemId);
  if (!live || !item || !item.snapshotWorkspaceId || !item.snapshotDocumentId) return null;
  return {
    pub: live.pub,
    item,
    snap: { workspaceId: item.snapshotWorkspaceId, documentId: item.snapshotDocumentId },
  };
}

/** A deck item's slide titles: the page's outline (server-rendered). */
function outlineOf(reader: ItemReader): string[] | undefined {
  return reader.kind === "deck" ? reader.slides.map((s) => s.title) : undefined;
}

function publicItem(i: PublicationItemRow) {
  const reader = i.reader as ItemReader;
  return {
    id: i.id,
    role: i.role,
    title: i.title,
    format: i.format,
    ...(outlineOf(reader) ? { outline: outlineOf(reader) } : {}),
    ...(reader.kind === "workbook" ? { sheets: reader.sheets.map((s) => s.name) } : {}),
  };
}

function publicPublication(pub: PublicationRow, items: PublicationItemRow[]) {
  return {
    slug: pub.slug,
    title: pub.title,
    finding: pub.finding,
    summary: pub.summary,
    topic: pub.topic,
    edition: pub.edition,
    featured: pub.featured,
    firstPublishedAt: pub.firstPublishedAt,
    publishedAt: pub.publishedAt,
    items: items.map(publicItem),
  };
}

async function recordEvent(
  fastify: FastifyInstance,
  request: FastifyRequest,
  row: typeof publicationEvents.$inferInsert
): Promise<void> {
  await fastify.adminDb
    .insert(publicationEvents)
    .values(row)
    .catch((err: unknown) => request.log.warn({ err }, "library_event_failed"));
}

export default async function publicLibraryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Robots-Tag", "noindex, nofollow");
    return payload;
  });

  fastify.get("/public/library", async (_request, reply) => {
    const pubs = await fastify.adminDb
      .select()
      .from(publications)
      .where(eq(publications.status, "published"))
      .orderBy(desc(publications.publishedAt))
      .limit(200);
    const out = [];
    for (const p of pubs) {
      const items = await fastify.adminDb
        .select()
        .from(publicationItems)
        .where(
          and(eq(publicationItems.publicationId, p.id), eq(publicationItems.edition, p.edition))
        )
        .orderBy(asc(publicationItems.position));
      out.push(publicPublication(p, items));
    }
    reply.header("Cache-Control", PUBLIC_CACHE);
    return reply.send({ publications: out });
  });

  fastify.get("/public/library/featured", async (_request, reply) => {
    const [pub] = await fastify.adminDb
      .select({ slug: publications.slug })
      .from(publications)
      .where(and(eq(publications.status, "published"), eq(publications.featured, true)))
      .orderBy(desc(publications.publishedAt))
      .limit(1);
    const live = pub ? await loadLive(fastify, pub.slug) : null;
    if (!live) return reply.status(404).send({ error: "publication_not_found" });
    reply.header("Cache-Control", PUBLIC_CACHE);
    return reply.send(publicPublication(live.pub, live.items));
  });

  fastify.get<{ Params: { slug: string } }>("/public/library/:slug", async (request, reply) => {
    const live = await loadLive(fastify, request.params.slug);
    if (!live) return reply.status(404).send({ error: "publication_not_found" });
    reply.header("Cache-Control", PUBLIC_CACHE);
    return reply.send(publicPublication(live.pub, live.items));
  });

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/deck",
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found || found.item.format !== "simpleslides")
        return reply.status(404).send({ error: "item_not_found" });
      const shared = await loadSharedDeck(fastify, found.snap);
      if (!shared) return reply.status(404).send({ error: "item_not_found" });
      const reader = found.item.reader as ItemReader;
      reply.header("Cache-Control", PUBLIC_CACHE);
      return reply.send({
        ...publicDeck(
          found.item.title,
          await withPictureSrcs(found.snap.workspaceId, found.snap.documentId, shared.deck)
        ),
        reader: reader.kind === "deck" ? reader : null,
      });
    }
  );

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/workbook",
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      const reader = found?.item.reader as ItemReader | undefined;
      if (!found || found.item.format !== "xlsx" || reader?.kind !== "workbook")
        return reply.status(404).send({ error: "item_not_found" });
      reply.header("Cache-Control", PUBLIC_CACHE);
      return reply.send({ title: found.item.title, sheets: reader.sheets });
    }
  );

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/simpledoc",
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found || found.item.format !== "simpledoc")
        return reply.status(404).send({ error: "item_not_found" });
      const doc = await loadSharedSimpleDoc(fastify, found.snap);
      if (!doc) return reply.status(404).send({ error: "item_not_found" });
      reply.header("Cache-Control", PUBLIC_CACHE);
      return reply.send({ title: found.item.title, json: publicSimpleDocJSON(doc.json) });
    }
  );

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/cover.png",
    { config: { rateLimit: COVER_LIMIT } },
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found || found.item.format !== "simpleslides")
        return reply.status(404).send({ error: "item_not_found" });
      const row = await loadSharedDeckRow(fastify, found.snap);
      if (!row) return reply.status(404).send({ error: "item_not_found" });
      const { workspaceId, documentId } = found.snap;
      const png = await deckCoverPng(row.storagePath, async () => {
        const d = await readShownDeck(row.storagePath, workspaceId, documentId);
        return d ? forRenderer(await withPictureSrcs(workspaceId, documentId, d)) : null;
      });
      if (!png) return reply.status(503).send({ error: "preview_unavailable" });
      return reply
        .header("Content-Type", "image/png")
        .header("Cache-Control", PUBLIC_CACHE)
        .send(png);
    }
  );

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/download",
    { config: { rateLimit: DOWNLOAD_LIMIT } },
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found || found.item.format !== "xlsx")
        return reply.status(404).send({ error: "item_not_found" });
      const [doc] = await fastify.adminDb
        .select({ storagePath: documents.storagePath, mimeType: documents.mimeType })
        .from(documents)
        .where(eq(documents.id, found.snap.documentId))
        .limit(1);
      const bytes = doc?.storagePath ? await getFile(doc.storagePath) : null;
      if (!doc || !bytes) return reply.status(404).send({ error: "item_not_found" });
      const name = /\.xlsx$/i.test(found.item.title)
        ? found.item.title
        : `${found.item.title}.xlsx`;
      return reply
        .header("Content-Type", doc.mimeType)
        .header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
        .header("Cache-Control", "no-store")
        .send(bytes);
    }
  );

  fastify.post<{ Params: { slug: string } }>(
    "/public/library/:slug/events",
    { config: { rateLimit: EVENTS_LIMIT } },
    async (request, reply) => {
      const parsed = eventSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
      const live = await loadLive(fastify, request.params.slug);
      if (!live) return reply.status(404).send({ error: "publication_not_found" });
      const e = parsed.data;
      const itemId = e.itemId && live.items.some((i) => i.id === e.itemId) ? e.itemId : null;
      await recordEvent(fastify, request, {
        publicationId: live.pub.id,
        itemId,
        edition: live.pub.edition,
        type: e.type,
        visitorId: e.visitorId,
        referrerClass:
          e.type === "view"
            ? classifyReferrer({
                referrer: e.referrer,
                utmSource: e.utmSource,
                ownHost: request.headers.origin ? safeHost(request.headers.origin) : null,
              })
            : null,
      });
      return reply.status(204).send();
    }
  );

  fastify.get<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/my-copy",
    { onRequest: [fastify.authenticate] },
    async (request, reply) => {
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found) return reply.status(404).send({ error: "item_not_found" });
      const mine = await existingCopy(
        fastify,
        { publicationItemId: found.item.id },
        request.authUser!.id
      );
      reply.header("Cache-Control", "no-store");
      return mine ? reply.send(mine) : reply.status(404).send({ error: "no_copy" });
    }
  );

  /**
   * Make the reader's own copy of one published item: the share link's copy flow, from the item's frozen snapshot, into
   * a new workspace of theirs attributed to the item (one per reader: a repeat click returns the same copy). Opening
   * and editing a copy is free.
   */
  fastify.post<{ Params: { slug: string; itemId: string } }>(
    "/public/library/:slug/items/:itemId/copy",
    { onRequest: [fastify.authenticate] },
    async (request, reply) => {
      const body = copySchema.safeParse(request.body ?? {});
      if (!body.success) return reply.status(400).send({ error: "invalid_body" });
      const found = await loadItem(fastify, request.params.slug, request.params.itemId);
      if (!found) return reply.status(404).send({ error: "item_not_found" });

      const callerId = request.authUser!.id;
      const callerOrgId = request.authUser!.activeOrgId;
      if (!callerOrgId) return reply.status(400).send({ error: "active_org_required" });

      const origin = { publicationItemId: found.item.id };
      const existing = await existingCopy(fastify, origin, callerId);
      if (existing) return reply.send(existing);

      const made = await copyDocumentToNewWorkspace(fastify, {
        source: found.snap,
        callerId,
        callerOrgId,
        origin,
        log: request.log,
        logFields: { publicationItemId: found.item.id },
      });
      if (made.status === "not_found") return reply.status(404).send({ error: "item_not_found" });
      if (made.status === "race_lost") {
        const winner = await existingCopy(fastify, origin, callerId);
        if (!winner) throw made.error;
        return reply.send(winner);
      }

      const base = {
        publicationId: found.pub.id,
        itemId: found.item.id,
        edition: found.pub.edition,
        visitorId: body.data.visitorId ?? null,
        userId: callerId,
        copyWorkspaceId: made.workspaceId,
        copyDocumentId: made.documentId,
      };
      await recordEvent(fastify, request, { ...base, type: "copy_created" });
      if (body.data.viaSignup) {
        // A sign-up on the way to this copy: only an account made within the last day counts (a returning reader who
        // merely signed in is not one).
        const [me] = await fastify.adminDb
          .select({ createdAt: users.createdAt })
          .from(users)
          .where(eq(users.id, callerId))
          .limit(1);
        if (me && Date.now() - me.createdAt.getTime() < SIGNUP_WINDOW_MS) {
          await recordEvent(fastify, request, { ...base, type: "signup_completed" });
        }
      }
      return reply.status(201).send({ workspaceId: made.workspaceId, documentId: made.documentId });
    }
  );
}

function safeHost(origin: string): string | null {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}
