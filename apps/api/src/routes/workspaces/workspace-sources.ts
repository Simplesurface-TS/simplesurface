/**
 * Workspace sources routes — Sprint 16 §3.11 + Sources Phase 1 (2026-05-20).
 *
 * Sprint 16 shipped:
 *   GET /workspaces/:workspaceId/sources/:sourceId
 *
 * Sources Phase 1 (2026-05-20) adds the analyst library surface — the
 * missing wiring that turns "every workspace_sources row is equally
 * ephemeral" into "analyst can pin sources they want to keep, the
 * workspace tree's Sources group lists them, the ephemeral ones GC
 * after 30d":
 *
 *   GET    /workspaces/:workspaceId/sources?saved=true     list library
 *   PUT    /workspaces/:workspaceId/sources/:sourceId/save pin (sets saved_at = NOW())
 *   DELETE /workspaces/:workspaceId/sources/:sourceId/save unpin (saved_at = NULL)
 *
 * Distinct from `routes/workspaces/sources.ts` (Sprint 5) which serves
 * Moe-session sources from the legacy `moe_sources` table — that store
 * is per-Moe-run; this one is workspace-scoped and consumed by typed
 * skills (Phase 2+) plus the analyst's manual provenance edits + the
 * Phase-1 library.
 *
 * Authorization:
 *   - GET (read paths) — viewer-and-up via `requireWorkspaceAccess`.
 *   - PUT/DELETE save — editor-and-up. Viewers can browse their
 *     workspace's library but can't pin/unpin (matches the canvas-
 *     edit boundary on every other workspace mutation). Enforced
 *     via `requireWorkspaceAccess(..., { minRole: "editor" })`.
 *
 * Response shape: snake_case keys + ISO timestamps so the web client
 * can consume without case-conversion logic. The `reference` jsonb
 * passes through unchanged — renderers dispatch on `type`. The
 * Phase-1 addition is `saved_at` (nullable ISO string).
 *
 * Pin idempotency:
 *   PUT save is idempotent — re-pinning an already-pinned row refreshes
 *   the timestamp (intentional: "bump to top of library" is a useful
 *   action). DELETE save on an already-unpinned row is also a 200 —
 *   matches the demo-session DELETE pattern, where the intent is "no
 *   pin present after this call," already-absent is success.
 */

import type { FastifyInstance } from "fastify";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";

import { moeSources, workspaceSources, type WorkspaceSourceRow } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { classifyDomainTier, loadSoftDenyDomains } from "../../lib/source-quality.js";
import { withRLS } from "../../db/with-rls.js";
import { createWorkspaceKnowledge } from "@simplesurface/knowledge";
import { recordUsageEvent } from "../../lib/credits/metered-usage.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { cleanScrapedSourceMarkdown } from "@simplesurface/shared";
import { noteUserFirst } from "../../lib/user-firsts.js";
// `readPageSnapshot` is dynamic-imported inside the snapshot route handler
// rather than at module top — keeping the exa module out of
// the route-registration import graph for tests that don't exercise
// POST /sources/:id/snapshot. Without the lazy hop, the harness in
// `multimodal-gating.test.ts` (which builds the full app) pulled
// the provider module transitively at registration time and crept
// past the 5s vitest default. See `feedback_no_band_aid_fixes`
// memory — the lazy import is the root-cause fix, not a timeout
// bump.

/**
 * Lazily import + memoize `readPageSnapshot` (see the module-header comment
 * above for why the exa module is dynamic-imported at all — the
 * memoization here is new: doing the `await import(...)` fresh on
 * every scrape call is unnecessary repeated work once the module is
 * loaded, and — surfaced by #18's single-flight tests — Vitest's
 * mock-aware dynamic import resolution isn't guaranteed to dedupe two
 * truly concurrent `import()` calls for the same specifier the way
 * Node's own loader does outside a test transform. Caching the
 * resolved binding after the first call sidesteps both.
 */
let readPageSnapshotFn:
  | (typeof import("../../lib/search-providers/exa.js"))["readPageSnapshot"]
  | null = null;
async function getReadPageSnapshot(): Promise<
  (typeof import("../../lib/search-providers/exa.js"))["readPageSnapshot"]
> {
  if (!readPageSnapshotFn) {
    ({ readPageSnapshot: readPageSnapshotFn } = await import("../../lib/search-providers/exa.js"));
  }
  return readPageSnapshotFn;
}

const oneSourceParamsSchema = z.object({
  workspaceId: z.string().uuid(),
  sourceId: z.string().uuid(),
});

const listParamsSchema = z.object({
  workspaceId: z.string().uuid(),
});

const listQuerySchema = z.object({
  // Phase 1: only `true` is meaningful (the library view). `false`
  // and unset return everything, mirroring the looser default the
  // SourcePane uses for hover-card preloads. Kept open for future
  // filter shapes (e.g. ?type=web_url).
  saved: z.enum(["true", "false"]).optional(),
});

const byUrlQuerySchema = z.object({
  // The full URL as it lives in workspace_sources.reference->>'url'.
  // We do an exact match, not a normalize-then-match — two skill
  // scrapes of the SAME URL share the same row already (deduped by
  // contentHash at write time), so reading by exact-url is correct.
  // Loose matching (strip query strings, lowercase host, etc.)
  // would mask divergent scrapes and is left for Phase 2's canonical-
  // URL pass.
  url: z.string().url().max(2048),
});

/**
 * Citation-Parity M2 (2026-05-21) — body schema for the analyst-
 * facing source-mint endpoint. Mirrors the `mint_source_for_url`
 * Moe tool's shape so the FE and Moe write through the same
 * knowledge-layer call (`findOrCreateSourceByUrl`). Exported so the
 * route's contract is testable at unit-level without spinning up
 * Fastify (matches the `formatSourceForApi` precedent in this file).
 */
export const createByUrlBodySchema = z.object({
  url: z.string().url().max(2048),
  title: z.string().min(1).max(500).optional(),
});

/**
 * Public response shape for both the list GET and the single-source
 * GET. Same shape both places so the web client has one type to
 * consume. Snake-case keys + ISO-string timestamps.
 */
export interface SourceApiResponse {
  id: string;
  workspace_id: string;
  type: string;
  reference: unknown;
  title: string | null;
  content_hash: string | null;
  retrieved_at: string;
  created_at: string;
  /** Phase 1: ISO timestamp the analyst pinned this to their library, or null. */
  saved_at: string | null;
  /**
   * Phase 1.5: persisted snapshot text for `type='web_url'` rows;
   * null for other types and for rows scraped before Phase 1.5
   * shipped (those get lazily backfilled — see body_text_fetched_at).
   * The WebUrlSourceRenderer surfaces this so the analyst can re-read
   * what the skill saw at scrape time.
   */
  body_text: string | null;
  /**
   * Phase 1.7: provenance for body_text.
   *   - null + body_text set → captured at original scrape time
   *     (`retrieved_at` IS the snapshot date).
   *   - non-null → body_text was backfilled later via the
   *     POST /sources/:id/snapshot endpoint; the markdown reflects
   *     the URL's state on this date, which may differ from what
   *     the skill saw on `retrieved_at`. The renderer labels the
   *     snapshot block accordingly.
   *   - null + body_text null → no snapshot yet (renderer auto-
   *     fires the backfill on mount).
   */
  body_text_fetched_at: string | null;
  /**
   * Phase 4: the source's publication date (ISO), when the provider
   * surfaced one — null otherwise. The Sources pane renders it as
   * "as of <date>" and orders the list recency-first. The honest
   * freshness signal; there is deliberately no fabricated quality score.
   */
  published_at: string | null;
  /**
   * Redesign PR-9: source quality tier — 'standard' or 'soft_deny' (a
   * market-research aggregator). The SourcePane groups soft-denied rows under
   * a collapsed "Reasoning inputs (not citable)" section (PR-13).
   */
  quality_tier: string;
}

/**
 * Map a workspace_sources DB row into the public API shape.
 * Exposed for unit tests of the wire format; the route handler
 * uses it inline so type drift between DB and wire surfaces here.
 */
export function formatSourceForApi(row: WorkspaceSourceRow): SourceApiResponse {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    type: row.type,
    reference: row.reference,
    title: row.title,
    content_hash: row.contentHash,
    retrieved_at: row.retrievedAt.toISOString(),
    created_at: row.createdAt.toISOString(),
    saved_at: row.savedAt ? row.savedAt.toISOString() : null,
    body_text: row.bodyText,
    body_text_fetched_at: row.bodyTextFetchedAt ? row.bodyTextFetchedAt.toISOString() : null,
    published_at: row.publishedAt ? row.publishedAt.toISOString() : null,
    quality_tier: row.qualityTier,
  };
}

/**
 * Common SELECT shape so list + single-row + RETURNING all stay in
 * sync as we add columns. Returning the typed array makes column
 * drift a typecheck error rather than a silent wire-format change.
 */
const sourceSelectShape = {
  id: workspaceSources.id,
  workspaceId: workspaceSources.workspaceId,
  type: workspaceSources.type,
  reference: workspaceSources.reference,
  title: workspaceSources.title,
  contentHash: workspaceSources.contentHash,
  retrievedAt: workspaceSources.retrievedAt,
  createdAt: workspaceSources.createdAt,
  savedAt: workspaceSources.savedAt,
  bodyText: workspaceSources.bodyText,
  bodyTextFetchedAt: workspaceSources.bodyTextFetchedAt,
  publishedAt: workspaceSources.publishedAt,
  qualityTier: workspaceSources.qualityTier,
} as const;

/* ── Snapshot single-flight (#18) ────────────────────────────── */

/**
 * Module-scoped in-flight PROMISE map keyed `${workspaceId}:${sourceId}`.
 * Mirrors summarize-if-missing.ts's in-memory dedup precedent (same
 * accepted single-instance-only limitation — "fine for V3"), but shares
 * the PROMISE rather than reject-fast rejecting the second caller: two
 * analysts opening the same unsnapshotted source concurrently used to
 * both trigger a real Exa Contents scrape (the `WHERE body_text IS NULL`
 * guard below only protects the DB write, not the paid call). Joiners
 * for the same key await the SAME promise and get the identical
 * successful row back — no 202/in-progress response shape, so the
 * existing frontend hook (which only knows how to parse a full source
 * row — see useBackfillSnapshotMutation.ts) needs no changes.
 */
const snapshotInFlight = new Map<string, Promise<SnapshotScrapeResult>>();

export function _resetSnapshotInFlightForTests(): void {
  snapshotInFlight.clear();
}
export function _snapshotInFlightSizeForTests(): number {
  return snapshotInFlight.size;
}

type SnapshotScrapeResult =
  | { kind: "ok"; row: WorkspaceSourceRow }
  | { kind: "scrape_failed"; message: string }
  | { kind: "not_found" };

/**
 * Get the in-flight promise for (workspaceId, sourceId) or start one.
 * The route handler calls this instead of inlining the Map dance —
 * exported so tests can drive the single-flight behavior directly
 * (two concurrent calls for the same key → one scrape, one metering
 * event, both callers resolve to the same row) without needing a full
 * Fastify harness, matching this file's existing precedent of testing
 * business logic at this level rather than through route-level inject.
 */
export function getOrStartSnapshotWork(
  fastify: FastifyInstance,
  args: {
    workspaceId: string;
    sourceId: string;
    userId: string;
    orgId: string | null;
    url: string;
    hasContentHash: boolean;
  }
): Promise<SnapshotScrapeResult> {
  const key = `${args.workspaceId}:${args.sourceId}`;
  let work = snapshotInFlight.get(key);
  if (!work) {
    work = scrapeAndPersistSnapshot(fastify, args).finally(() => {
      snapshotInFlight.delete(key);
    });
    snapshotInFlight.set(key, work);
  }
  return work;
}

/**
 * The expensive, single-flighted half of the snapshot route: scrape,
 * persist, and meter. Runs at most once per (workspaceId, sourceId)
 * regardless of how many concurrent requests are waiting on it. Every
 * caller reaches this only AFTER independently passing its own authz +
 * idempotency preflight in the route handler below, so sharing the WORK
 * here (not the HTTP response) never skips a caller's own access check —
 * it just avoids paying Exa Contents twice for the same outcome. Because
 * there's no single `reply` to answer here, the second internal authz
 * re-check the pre-#18 code ran inside the write transaction is gone;
 * that was defense-in-depth against a same-request TOCTOU gap of a few
 * milliseconds, already covered by the preflight every caller passes.
 */
async function scrapeAndPersistSnapshot(
  fastify: FastifyInstance,
  args: {
    workspaceId: string;
    sourceId: string;
    userId: string;
    orgId: string | null;
    url: string;
    hasContentHash: boolean;
  }
): Promise<SnapshotScrapeResult> {
  const readPageSnapshot = await getReadPageSnapshot();
  let scraped: Awaited<ReturnType<typeof readPageSnapshot>>;
  try {
    scraped = await readPageSnapshot(args.url);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    fastify.log.warn({ url: args.url, err: message }, "scrape_failed for snapshot backfill");
    return { kind: "scrape_failed", message };
  }

  const updated = await withRLS(
    fastify.db,
    { userId: args.userId, orgId: args.orgId },
    async (tx) => {
      // Conditional UPDATE: only set body_text when it's still null. Now
      // largely belt-and-braces (the single-flight map already serializes
      // same-key writes within this instance) — kept as the last guard
      // against the cross-instance case the in-memory map can't cover.
      // Issue #30 — clean at storage so every NEW snapshot is fidelity-clean
      // going forward (structural only: dedupe/collapse/whitespace, never
      // content-judgment — see markdown-source-cleanup.ts). contentHash
      // stays keyed off the RAW scrape (scraped.source.contentHash,
      // untouched below) — it exists to detect when the SOURCE URL's
      // actual content changes, which must reflect the true fetch, not our
      // own post-processing. Metering just below reads scraped.costUsd,
      // never scraped.source.markdown, so this has zero effect on the #18
      // metering event's shape.
      const cleanedMarkdown = cleanScrapedSourceMarkdown(scraped.source.markdown);
      const writeResult = await tx
        .update(workspaceSources)
        .set({
          bodyText: cleanedMarkdown,
          bodyTextFetchedAt: new Date(),
          ...(args.hasContentHash ? {} : { contentHash: scraped.source.contentHash }),
        })
        .where(
          and(
            eq(workspaceSources.workspaceId, args.workspaceId),
            eq(workspaceSources.id, args.sourceId),
            sql`${workspaceSources.bodyText} IS NULL`
          )
        )
        .returning(sourceSelectShape);
      if (writeResult[0]) return writeResult[0];
      // Concurrent writer beat us (cross-instance race); re-SELECT canonical state.
      const reselect = await tx
        .select(sourceSelectShape)
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, args.workspaceId),
            eq(workspaceSources.id, args.sourceId)
          )
        )
        .limit(1);
      return reselect[0] ?? null;
    }
  );

  if (!updated) {
    // Row vanished between preflight and write (deleted mid-flight).
    return { kind: "not_found" };
  }

  // #18, revised for the Hyperlinks sprint — record the real Exa Contents
  // spend for observability, but do NOT settle it against the analyst's
  // credits. This route fires on ANY reader-open of an unsnapshotted
  // source (WebUrlSourceRenderer's mount effect calls the snapshot route
  // whenever body_text is null — see useBackfillSnapshotMutation.ts) —
  // originally that was bounded to citation-chip clicks, but routing
  // every prose link through the same in-app reader (moe-markdown-
  // overrides.tsx) means a single message's reading list can now open
  // many distinct sources. Billing the analyst per source they merely
  // *read* (as opposed to a deliberate paid action) is surprise billing;
  // Joshua ruled it out. `recordUsageEvent` (not
  // `recordAndSettleStandaloneUsage`) writes the auditable event row with
  // `billable: false` baked in at write time — the real providerCostUsd
  // is still recorded (cost stays visible to finance/admin tooling), but
  // no accountId is attached and no credit-ledger debit ever happens, and
  // because `billable` is false permanently, no later reconciliation pass
  // can retroactively charge it either. Best-effort, same envelope as
  // #17/#18: the analyst already has their snapshot; a write failure is
  // logged/countable here, never a 500 on the pane. `readPageSnapshot` only ever
  // returns a costUsd on the success path (it throws before that point on
  // any failure), so a failed scrape never reaches this block.
  await withMeteringRetry(
    () =>
      withRLS(fastify.db, { userId: args.userId, orgId: args.orgId }, (tx) =>
        recordUsageEvent(tx, {
          idempotencyKey: `source_snapshot:${args.workspaceId}:${args.sourceId}`,
          userId: args.userId,
          orgId: args.orgId,
          workspaceId: args.workspaceId,
          provider: "exa",
          tool: "source_snapshot",
          operation: "exa.contents",
          providerCostUsd: scraped.costUsd,
          units: { pages: 1 },
          billable: false,
          freeReason: "source_reader_open",
          metadata: { sourceId: args.sourceId, url: args.url },
        })
      ),
    {
      site: "workspaceSources.snapshot",
      operation: "exa.contents",
      providerCostUsd: scraped.costUsd,
      idempotencyKey: `source_snapshot:${args.workspaceId}:${args.sourceId}`,
      workspaceId: args.workspaceId,
    },
    fastify.log
  );

  return { kind: "ok", row: updated };
}

export default async function workspaceSourcesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /workspaces/:workspaceId/sources?saved=true
   *
   * Library list endpoint. The workspace tree's Sources group fetches
   * this with `?saved=true`; the SourcePane / hovercard fall back to
   * the single-source GET for individual rows.
   *
   * Sort order: when filtering for saved rows, by `saved_at DESC` —
   * most-recently-pinned first, matching "my library" mental model.
   * When unfiltered, by `created_at DESC` — most-recent ingest first,
   * matching Moe's chronological run output.
   */
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { saved?: "true" | "false" };
  }>("/workspaces/:workspaceId/sources", async (request, reply) => {
    const parsedParams = listParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.status(400).send({ error: parsedParams.error.flatten() });
    }
    const parsedQuery = listQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.status(400).send({ error: parsedQuery.error.flatten() });
    }
    const { workspaceId } = parsedParams.data;
    const savedFilter = parsedQuery.data.saved;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    const rows = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const whereClause =
        savedFilter === "true"
          ? and(eq(workspaceSources.workspaceId, workspaceId), isNotNull(workspaceSources.savedAt))
          : eq(workspaceSources.workspaceId, workspaceId);
      return tx
        .select(sourceSelectShape)
        .from(workspaceSources)
        .where(whereClause)
        .orderBy(
          savedFilter === "true" ? desc(workspaceSources.savedAt) : desc(workspaceSources.createdAt)
        );
    });

    // requireWorkspaceAccess already replied 404 on denial; bail.
    if (rows === null) return;

    return { rows: rows.map(formatSourceForApi) };
  });

  /**
   * GET /workspaces/:workspaceId/sources/by-url?url=<url>
   *
   * Sources Phase 1.5 — resolves a workspace_sources row by its
   * stored `reference->>'url'`. Backs the Moe-chat citation-marker
   * click: the chat markers reference Moe-session sources (legacy
   * `moe_sources` table, Sprint 5), which carry a URL but no
   * workspace_sources row id. This endpoint is the bridge — given
   * the URL, return the matching workspace_sources row so the
   * SourcePane can open against the same surface canvas chips use.
   *
   * Returns 404 when no row matches; the caller falls back to
   * opening the live URL externally (the pre-Phase-1.5 behavior).
   *
   * Mounted BEFORE the `/sources/:sourceId` route so the literal
   * `by-url` path doesn't get matched as a UUID param.
   */
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { url: string };
  }>("/workspaces/:workspaceId/sources/by-url", async (request, reply) => {
    const parsedParams = listParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.status(400).send({ error: parsedParams.error.flatten() });
    }
    const parsedQuery = byUrlQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.status(400).send({ error: parsedQuery.error.flatten() });
    }
    const { workspaceId } = parsedParams.data;
    const { url } = parsedQuery.data;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    const row = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      // jsonb `->>` extracts the text value at the given key. Drizzle
      // doesn't have a typed helper for jsonb-text-eq at the column
      // level, so the comparison is inline SQL with the url bound as
      // a parameter (no injection risk — Drizzle's `sql` tag escapes).
      const rows = await tx
        .select(sourceSelectShape)
        .from(workspaceSources)
        .where(
          and(
            eq(workspaceSources.workspaceId, workspaceId),
            sql`${workspaceSources.reference} ->> 'url' = ${url}`
          )
        )
        // A saved row first (f-sr6): a citation of a page the analyst saved opens the copy they saved, which is the
        // copy Moe read it from (routes/moe/saved-sources.ts), never a newer row for the same address.
        .orderBy(sql`${workspaceSources.savedAt} DESC NULLS LAST`, desc(workspaceSources.createdAt))
        .limit(1);
      return rows[0] ?? null;
    });

    if (row === undefined) return;
    if (row === null) {
      return reply.status(404).send({ error: "source_not_found" });
    }
    return formatSourceForApi(row);
  });

  /**
   * POST /workspaces/:workspaceId/sources
   *
   * Citation-Parity M2 — analyst-facing source-mint by URL. The FE
   * source picker calls this when the analyst pastes a new URL into
   * a citation cell on a canvas table. Mirrors the
   * `mint_source_for_url` Moe tool: both route through the knowledge
   * layer's `findOrCreateSourceByUrl`, so a paste and a Moe-spawn
   * for the same URL resolve to the same row.
   *
   * Idempotent on URL. Calling twice with the same URL returns the
   * same row id. body_text stays null at mint time; Phase 1.7's lazy
   * snapshot backfill scrapes on first pane open.
   *
   * Editor-and-up — matches the pin / unpin / snapshot authz
   * boundary. Viewers can read the library but can't mint rows.
   *
   * Mounted BEFORE `/sources/:sourceId` so the literal path doesn't
   * compete with the UUID param (matches the by-url precedent).
   */
  fastify.post<{
    Params: { workspaceId: string };
    Body: { url: string; title?: string };
  }>("/workspaces/:workspaceId/sources", async (request, reply) => {
    const parsedParams = listParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return reply.status(400).send({ error: parsedParams.error.flatten() });
    }
    const parsedBody = createByUrlBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.status(400).send({ error: parsedBody.error.flatten() });
    }
    const { workspaceId } = parsedParams.data;
    const { url, title } = parsedBody.data;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // An image Moe read (attachment://…) has no page to fetch: its source is the text the image reader wrote out,
    // kept on the chat's moe_sources row. Open it as a note holding that text (idempotent on the address).
    if (url.startsWith("attachment://")) {
      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return { state: "denied" } as const;
        const [existing] = await tx
          .select()
          .from(workspaceSources)
          .where(
            and(
              eq(workspaceSources.workspaceId, workspaceId),
              sql`${workspaceSources.reference} ->> 'url' = ${url}`
            )
          )
          .limit(1);
        if (existing) return { state: "ok" as const, row: existing };
        const [read] = await tx
          .select({
            title: moeSources.title,
            bodyText: moeSources.bodyText,
            excerpt: moeSources.excerpt,
          })
          .from(moeSources)
          .where(and(eq(moeSources.workspaceId, workspaceId), eq(moeSources.url, url)))
          .limit(1);
        if (!read) return { state: "missing" } as const;
        const [row] = await tx
          .insert(workspaceSources)
          .values({
            workspaceId,
            type: "user_input",
            reference: { note: read.bodyText || read.excerpt, url, kind: "image" },
            title: read.title,
          })
          .returning();
        return { state: "ok" as const, row: row! };
      });
      if (result.state === "denied") return;
      if (result.state === "missing") return reply.status(404).send({ error: "source_not_found" });
      noteUserFirst(fastify.db, request.log, userId, "edit");
      return reply.status(200).send(formatSourceForApi(result.row as WorkspaceSourceRow));
    }

    // Classify the domain tier at mint (C21) so the canvas soft-deny gate,
    // which reads workspace_sources.quality_tier, sees a live value for a
    // pasted / pill-minted source too.
    const softDenyDomains = await loadSoftDenyDomains(fastify.db);
    const qualityTier = classifyDomainTier(url, softDenyDomains);
    const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
        minRole: "editor",
      });
      if (!access) return { state: "denied" } as const;
      const knowledge = createWorkspaceKnowledge({ db: tx, workspaceId });
      const source = await knowledge.findOrCreateSourceByUrl({ url, title, qualityTier });
      // The knowledge layer returns the column-shape row directly,
      // which matches `WorkspaceSourceRow` 1:1 (drizzle's inferred
      // type from the same table). Cast for the formatter; runtime
      // shape is identical.
      return { state: "ok" as const, row: source as WorkspaceSourceRow };
    });

    if (result.state === "denied") return; // 401/403 already sent
    // 201 when the analyst paste minted a NEW row; 200 when an
    // existing row was returned (idempotency). Hard to distinguish
    // without an extra read, so we return 200 + formatted row for
    // both cases — keeps the client's success path simple and
    // matches how mint_source_for_url returns success uniformly.
    // A source the person added counts as their first edit (cohort first_edit_at, lib/user-firsts.ts).
    noteUserFirst(fastify.db, request.log, userId, "edit");
    return reply.status(200).send(formatSourceForApi(result.row));
  });

  fastify.get<{ Params: { workspaceId: string; sourceId: string } }>(
    "/workspaces/:workspaceId/sources/:sourceId",
    async (request, reply) => {
      const parsed = oneSourceParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { workspaceId, sourceId } = parsed.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const row = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;
        const rows = await tx
          .select(sourceSelectShape)
          .from(workspaceSources)
          .where(
            and(eq(workspaceSources.workspaceId, workspaceId), eq(workspaceSources.id, sourceId))
          )
          .limit(1);
        return rows[0] ?? null;
      });

      // requireWorkspaceAccess already replied with 401/403; bail.
      if (row === undefined) return;
      // Workspace access OK but the row doesn't exist (or is in a
      // different workspace — RLS would have hidden it). 404 either
      // way; we don't disambiguate to avoid leaking existence.
      if (row === null) {
        return reply.status(404).send({ error: "source_not_found" });
      }

      return formatSourceForApi(row);
    }
  );

  /**
   * PUT /workspaces/:workspaceId/sources/:sourceId/save
   *
   * Pin a source to the workspace library. Idempotent — re-pinning
   * an already-pinned row refreshes the timestamp (intentional:
   * "bump to top of library" is a useful action).
   *
   * Editor-and-up. Viewers can browse the library but can't change
   * it; the route enforces this via `minRole: "editor"`.
   */
  fastify.put<{ Params: { workspaceId: string; sourceId: string } }>(
    "/workspaces/:workspaceId/sources/:sourceId/save",
    async (request, reply) => {
      const parsed = oneSourceParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { workspaceId, sourceId } = parsed.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const updated = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;
        const rows = await tx
          .update(workspaceSources)
          .set({ savedAt: new Date() })
          .where(
            and(eq(workspaceSources.workspaceId, workspaceId), eq(workspaceSources.id, sourceId))
          )
          .returning(sourceSelectShape);
        return rows[0] ?? null;
      });

      if (updated === undefined) return;
      if (updated === null) {
        return reply.status(404).send({ error: "source_not_found" });
      }
      return formatSourceForApi(updated);
    }
  );

  /**
   * DELETE /workspaces/:workspaceId/sources/:sourceId/save
   *
   * Unpin a source — clears saved_at so the row falls back into the
   * ephemeral pool (eligible for the 30-day GC sweep if no fact still
   * cites it). The source row itself is NOT deleted by this route;
   * that only happens via GC or an explicit cascade from a Moe run
   * delete.
   *
   * Idempotent — unpinning an already-unpinned row is a 200 (matches
   * the demo-session DELETE pattern: intent is "no pin present after
   * this call," already-absent is success).
   */
  fastify.delete<{ Params: { workspaceId: string; sourceId: string } }>(
    "/workspaces/:workspaceId/sources/:sourceId/save",
    async (request, reply) => {
      const parsed = oneSourceParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { workspaceId, sourceId } = parsed.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const updated = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;
        const rows = await tx
          .update(workspaceSources)
          .set({ savedAt: null })
          .where(
            and(eq(workspaceSources.workspaceId, workspaceId), eq(workspaceSources.id, sourceId))
          )
          .returning(sourceSelectShape);
        return rows[0] ?? null;
      });

      if (updated === undefined) return;
      if (updated === null) {
        return reply.status(404).send({ error: "source_not_found" });
      }
      return formatSourceForApi(updated);
    }
  );

  /**
   * POST /workspaces/:workspaceId/sources/:sourceId/snapshot
   *
   * Sources Phase 1.7 — lazy backfill for sources whose `body_text`
   * was never captured (pre-Phase-1.5 rows). Re-runs Exa Contents against
   * the source's stored URL, persists the markdown to `body_text` +
   * `body_text_fetched_at = NOW()`, and returns the updated row.
   *
   * Editor-and-up. Same authz boundary as pin/unpin. Hyperlinks sprint —
   * this route incurs real Exa Contents spend but no longer settles it
   * against the workspace's credits (see the `recordUsageEvent` call in
   * `scrapeAndPersistSnapshot` below): opening a source in the reader
   * must not surprise-bill the analyst, whether that open came from a
   * citation click or a prose link. The editor-and-up gate here matches
   * every other workspace mutation on authz grounds, not billing ones.
   *
   * Idempotent on already-snapshotted rows. If `body_text` is already
   * set (either by the eager scrape path or by a prior backfill), the
   * route returns the existing row WITHOUT re-fetching — the body the
   * skill saw stays canonical; we don't overwrite with later page
   * states.
   *
   * Errors:
   *   - 404 `source_not_found` — id doesn't match a row in this workspace.
   *   - 422 `not_a_web_source` — row exists but `type !== 'web_url'`.
   *     pdf_region / extracted_table / user_input sources have no URL
   *     to re-fetch; the renderer never calls this endpoint for them.
   *   - 422 `missing_url` — reference.url is missing/malformed. The
   *     route bails defensively even though the upstream validators
   *     should make this unreachable.
   *   - 502 `scrape_failed` — Exa Contents threw (network, 404, 403,
   *     etc.). The renderer surfaces this with a retry button.
   */
  fastify.post<{ Params: { workspaceId: string; sourceId: string } }>(
    "/workspaces/:workspaceId/sources/:sourceId/snapshot",
    async (request, reply) => {
      const parsed = oneSourceParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { workspaceId, sourceId } = parsed.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Pre-flight: load + authz-check inside one withRLS transaction.
      // Idempotency short-circuit fires here too — if body_text is
      // already set, we skip the Exa Contents call entirely and return
      // the existing row.
      //
      // Discriminated-union return rather than overloading null
      // (denied) vs the row object (found) vs a string sentinel
      // (not_found) — the union narrows cleanly in the consumer
      // below, and TS can't be tricked into thinking the row shape
      // overlaps with a string literal.
      const preflight = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return { state: "denied" } as const;
        const rows = await tx
          .select(sourceSelectShape)
          .from(workspaceSources)
          .where(
            and(eq(workspaceSources.workspaceId, workspaceId), eq(workspaceSources.id, sourceId))
          )
          .limit(1);
        const found = rows[0];
        if (!found) return { state: "not_found" } as const;
        return { state: "ok" as const, row: found };
      });
      if (preflight.state === "denied") return; // 401/403 already sent
      if (preflight.state === "not_found") {
        return reply.status(404).send({ error: "source_not_found" });
      }
      const row = preflight.row;
      if (row.type !== "web_url") {
        return reply.status(422).send({ error: "not_a_web_source", type: row.type });
      }
      if (row.bodyText !== null && row.bodyText.length > 0) {
        // Already snapshotted (eager-write or prior backfill). Return
        // as-is; the renderer renders body_text directly.
        return formatSourceForApi(row);
      }
      const ref = row.reference as { url?: string } | null;
      const url = ref?.url;
      if (typeof url !== "string" || url.length === 0) {
        return reply.status(422).send({ error: "missing_url" });
      }

      // #18 — scrape + persist + meter, single-flighted per
      // (workspaceId, sourceId) so two analysts opening the same
      // unsnapshotted source concurrently pay Exa Contents once, not
      // twice. Network call happens OUTSIDE any withRLS transaction
      // inside the shared function — Exa Contents typically takes 1-5s
      // and we don't want to hold a Postgres connection open through
      // it. See getOrStartSnapshotWork / scrapeAndPersistSnapshot's
      // docstrings for the full single-flight design.
      const result = await getOrStartSnapshotWork(fastify, {
        workspaceId,
        sourceId,
        userId,
        orgId,
        url,
        hasContentHash: row.contentHash !== null,
      });
      if (result.kind === "scrape_failed") {
        return reply.status(502).send({ error: "scrape_failed", message: result.message });
      }
      if (result.kind === "not_found") {
        return reply.status(404).send({ error: "source_not_found" });
      }
      return formatSourceForApi(result.row);
    }
  );
}
