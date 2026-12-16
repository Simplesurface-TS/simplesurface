/**
 * S6, the Bench's Looks studio: add, check and publish many looks (`slides:look/<id>`) at once, with no model spend.
 *
 *   POST /admin/moe/looks/import  { records: {id, record}[] }          — each saved as the caller's DRAFT, or rejected
 *   POST /admin/moe/looks/preview { ids, draft?, png? }                 — each look redrawn on fixed sample pages
 *
 * Import checks each record against the look schema, then saves it through the content store's saveDraft (so every
 * save check runs, and nothing reaches live). The batch is refused up front, nothing saved, when it would take the
 * caller over the drafts cap (200) or, published with what is live, over a version's 2 MB. Preview draws the sample
 * decks and the example slides in each look, live or with the caller's drafts, with code's checks per page; `png`
 * also draws each page through the slide renderer. Publishing many is the content store's publish with `keys`
 * (routes/admin/moe-content.ts); enabling or disabling a look is its record's `draft` flag.
 *
 * Every route is `requirePlatformAdmin` (an adminAudit row per attempt, `admin.moe_looks.*`) and uses adminDb.
 */
import type { FastifyInstance } from "fastify";
import { desc } from "drizzle-orm";
import {
  LOOKS_TEMPLATES_MAX,
  LooksFromTemplateBodySchema,
  LooksImportBodySchema,
  LooksPreviewBodySchema,
  type LookImportResult,
  type LookPreview,
  type LooksImportResponse,
  type LooksPreviewResponse,
} from "@simplesurface/shared";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { renderSlides } from "../../lib/slide-render.js";
import { moeContentVersions } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { DRAFTS_PER_ADMIN, VERSION_MAX_BYTES } from "../../moe-content/contract.js";
import { draftScope, liveScope, loadDrafts, withContentScope } from "../../moe-content/scope.js";
import { saveDraft } from "../../moe-content/service.js";
import {
  checkLook,
  previewLook,
  recordBytes,
  sharedLookFromTemplate,
} from "../../simpleslides/bench/look-studio.js";
import { MAX_TEMPLATE_BYTES } from "../../simpleslides/template-import.js";

const P = "/admin/moe/looks";

/** 200 looks at the lean size, with room: a batch near the version cap is refused by the route, in words, not by Fastify. */
const IMPORT_BODY_LIMIT = 4 * 1024 * 1024;
/** Templates as base64 (a third larger than their bytes): a batch of a few full-size ones, or many lean ones. */
const TEMPLATES_BODY_LIMIT = 80 * 1024 * 1024;

const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(2)} MB`;

/** The live version's size, as publish measures it (0 before the first publish). */
async function liveBytes(db: Database): Promise<number> {
  const rows = await db
    .select({ bytes: moeContentVersions.bytes })
    .from(moeContentVersions)
    .orderBy(desc(moeContentVersions.version))
    .limit(1);
  return rows[0]?.bytes ?? 0;
}

export default async function adminMoeLooksRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  const db = () => fastify.adminDb;
  const me = (request: { authUser?: { id: string } }) => request.authUser!.id;

  fastify.post(
    `${P}/import`,
    {
      bodyLimit: IMPORT_BODY_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_looks.import",
        getMetadata: (req) => {
          const r = (req.body as { records?: unknown } | undefined)?.records;
          return { count: Array.isArray(r) ? r.length : null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = LooksImportBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({
          error: "invalid_request",
          message: "Send { records: [{ id, record }, …] }: 1 to 200 looks.",
          detail: parsed.error.flatten(),
        });
      const done = await saveLooks(me(request), parsed.data.records);
      if (!done.ok) return reply.status(422).send(done.body);
      request.log.info(
        { saved: done.body.saved, rejected: done.body.rejected },
        "moe_looks.import"
      );
      return done.body;
    }
  );

  /**
   * 3.5.5: templates read into shared looks, each saved as the caller's draft by the same path as `/import` (its caps
   * and every save check). A template that can't be read is rejected with why; the rest are saved. Publishing one is
   * the content store's publish, where the look is drawn on the sample decks first (bench/checks.ts lookSampleCheck).
   */
  fastify.post(
    `${P}/from-template`,
    {
      bodyLimit: TEMPLATES_BODY_LIMIT,
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_looks.from_template",
        getMetadata: (req) => {
          const t = (req.body as { templates?: unknown } | undefined)?.templates;
          return { count: Array.isArray(t) ? t.length : null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = LooksFromTemplateBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({
          error: "invalid_request",
          message: `Send { templates: [{ id, fileName, data (base64), when?, name?, tags? }, …] }: 1 to ${LOOKS_TEMPLATES_MAX}.`,
          detail: parsed.error.flatten(),
        });
      const unread: { at: number; result: LookImportResult }[] = [];
      const records: { id: string; record: unknown }[] = [];
      const order: number[] = [];
      for (const [at, t] of parsed.data.templates.entries()) {
        const bytes = Buffer.from(t.data, "base64");
        const no = (why: string) =>
          unread.push({ at, result: { id: t.id, key: null, status: "rejected", reasons: [why] } });
        if (!/\.(pptx|potx)$/i.test(t.fileName)) {
          no("Not a .pptx or .potx file");
          continue;
        }
        if (bytes.length > MAX_TEMPLATE_BYTES) {
          no(`Over the ${MAX_TEMPLATE_BYTES / 1024 / 1024} MB a template may be`);
          continue;
        }
        try {
          records.push({
            id: t.id,
            record: sharedLookFromTemplate(new Uint8Array(bytes), t.fileName, {
              name: t.name,
              when: t.when,
              tags: t.tags,
            }),
          });
          order.push(at);
        } catch (err) {
          request.log.warn({ err, id: t.id }, "moe_looks.from_template: unreadable");
          no("This file could not be read as a template");
        }
      }
      const done = records.length
        ? await saveLooks(me(request), records)
        : ({ ok: true, body: { saved: 0, rejected: 0, results: [] } } as const);
      if (!done.ok) return reply.status(422).send(done.body);
      // Every template's outcome, in the batch's order.
      const all: LookImportResult[] = parsed.data.templates.map(
        (t, at) =>
          unread.find((u) => u.at === at)?.result ??
          done.body.results[order.indexOf(at)] ?? {
            id: t.id,
            key: null,
            status: "rejected",
            reasons: ["not saved"],
          }
      );
      const body: LooksImportResponse = {
        saved: all.filter((r) => r.status === "saved").length,
        rejected: all.filter((r) => r.status === "rejected").length,
        results: all,
      };
      request.log.info({ saved: body.saved, rejected: body.rejected }, "moe_looks.from_template");
      return body;
    }
  );

  /** `/import`'s save: each record checked, the batch's caps first (all or none), then each saved as a draft. */
  async function saveLooks(
    userId: string,
    records: readonly { id: string; record?: unknown }[]
  ): Promise<
    | { ok: true; body: LooksImportResponse }
    | { ok: false; body: { error: "too_many_drafts" | "too_large"; message: string } }
  > {
    // One result per record, in the batch's order.
    const out: (LookImportResult | null)[] = records.map(() => null);
    const ready: { at: number; id: string; key: string; value: unknown }[] = [];
    const seen = new Set<string>();
    for (const [at, { id, record }] of records.entries()) {
      if (seen.has(id)) {
        out[at] = {
          id,
          key: null,
          status: "rejected",
          reasons: [`"${id}" is in the batch twice`],
        };
        continue;
      }
      seen.add(id);
      const c = checkLook(id, record);
      if (!c.ok) out[at] = { id, key: c.key, status: "rejected", reasons: c.reasons };
      else ready.push({ at, id, key: c.key, value: c.value });
    }

    // The caps, before anything is saved: a batch is all or none on these.
    const [drafts, live] = await Promise.all([loadDrafts(db(), userId), liveBytes(db())]);
    const fresh = ready.filter((r) => !drafts.has(r.key)).length;
    if (drafts.size + fresh > DRAFTS_PER_ADMIN)
      return {
        ok: false,
        body: {
          error: "too_many_drafts",
          message: `You have ${drafts.size} drafts; these ${fresh} new looks would make ${drafts.size + fresh}, over the ${DRAFTS_PER_ADMIN} one person may hold. Publish or discard some drafts, or import fewer looks. Nothing was saved.`,
        },
      };
    const adding = ready.reduce((n, r) => n + recordBytes(r.value) + r.key.length + 32, 0);
    if (live + adding > VERSION_MAX_BYTES)
      return {
        ok: false,
        body: {
          error: "too_large",
          message: `Published with what is live (${mb(live)}), these looks (${mb(adding)}) would make a version over ${mb(VERSION_MAX_BYTES)}. Import fewer, or keep their CSS lean. Nothing was saved.`,
        },
      };

    // One at a time: saveDraft takes the admin's lock, and each save's checks read the drafts saved before it.
    for (const r of ready) {
      const saved = await saveDraft(db(), userId, r.key, { value: r.value as never });
      out[r.at] = saved.ok
        ? { id: r.id, key: r.key, status: "saved" }
        : {
            id: r.id,
            key: r.key,
            status: "rejected",
            reasons: saved.tests?.length
              ? saved.tests.filter((t) => !t.ok).map((t) => `${t.id}: ${t.why ?? "failed"}`)
              : [saved.error],
          };
    }
    const results = out.filter((r): r is LookImportResult => r !== null);
    const body: LooksImportResponse = {
      saved: results.filter((r) => r.status === "saved").length,
      rejected: results.filter((r) => r.status === "rejected").length,
      results,
    };
    return { ok: true, body };
  }

  fastify.post(
    `${P}/preview`,
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe_looks.preview",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { ids?: unknown; draft?: unknown; png?: unknown };
          return {
            ids: Array.isArray(b.ids) ? b.ids.slice(0, 12) : null,
            draft: b.draft === true,
            png: b.png === true,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = LooksPreviewBodySchema.safeParse(request.body);
      if (!parsed.success)
        return reply.status(400).send({ error: "invalid_request", detail: parsed.error.flatten() });
      const draft = parsed.data.draft === true;
      const scope = draft ? await draftScope(db(), me(request)) : liveScope();
      const looks: LookPreview[] = withContentScope(scope, () =>
        [...new Set(parsed.data.ids)].map((id) => previewLook(id))
      );
      if (parsed.data.png)
        for (const look of looks) {
          if (!look.found || !look.slides.length) continue;
          const drawn = await renderSlides(
            { css: look.css, slides: look.slides.map((s) => ({ html: s.html })) },
            { log: (msg, fields) => request.log.info(fields ?? {}, msg) }
          );
          if (!drawn) {
            look.pngError =
              "The slide renderer is not available on this server: the pages are shown as HTML.";
            continue;
          }
          for (const d of drawn) {
            const s = look.slides[d.n - 1];
            if (s) s.png = d.png.toString("base64");
          }
        }
      const body: LooksPreviewResponse = { draft, looks };
      return body;
    }
  );
}
