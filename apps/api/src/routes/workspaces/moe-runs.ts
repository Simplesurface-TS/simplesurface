/**
 * Moe runs routes (Sprint 8).
 *
 * Three endpoints backing the sessions panel:
 *
 *   GET    /workspaces/:wsid/moe/runs                — paginated list
 *   GET    /workspaces/:wsid/moe/runs/:runId         — run + messages
 *   DELETE /workspaces/:wsid/moe/runs/:runId         — soft delete
 *
 * All three run inside a `withRLS` tx so the authz check + tenant
 * reads share session variables; Sprint 7.2 pattern. RLS policies
 * on `moe_runs` + `moe_messages` do the tenancy gate — we rely on
 * them AS WELL AS the app-level `requireWorkspaceAccess` check so a
 * double-layer breach is harder.
 *
 * Chats are private (K2, collaboration): RLS lets every member of the workspace read its runs (Moe reads the
 * workspace as a whole), so every route here also filters on `moe_runs.user_id = caller`. Someone else's run reads as
 * not found (404), never 403, so its existence is not disclosed.
 */

import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { normalizeToolCallRecords } from "@simplesurface/shared";
import {
  creditLedger,
  fileJobs,
  meteredUsageEvents,
  moeMessages,
  moeRuns,
  moeRunPlans,
  moeRunPlanStages,
  moeSources,
  type MoeRunSpawnArtifactRow,
  workflowJobs,
} from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { asTier } from "../../moe-next/models.js";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { isResumeEnabled } from "../../lib/sse-event-store.js";
import { listSpawnArtifactsByRun } from "../../db/moe-spawn-artifacts.js";
import { forkRun, promoteMainThread, MAX_SIDE_THREADS_PER_PARENT } from "../../lib/fork-run.js";
import { rewindRun, rewindsOf, undoRewind } from "../../lib/rewind-run.js";
import { splitRunSummary } from "../moe/persistence.js";

const listQuerySchema = z.object({
  // `limit` capped at 100 to keep the payload bounded; `offset` is
  // how the client paginates (no cursors yet — sprint 8 keeps it
  // dumb).
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * What each run (a chat) cost, in US dollars, from the record every line reads (money M2): its turns' and filings'
 * charged events (`metered_usage_events` on the run, billable and settled: each at its exact customer cost), plus what
 * its file and workflow jobs charged (`charged_usd` on the job rows on its thread; a failed job's outcome line
 * included). So "this chat" and History equal the charged done lines, cards and filing lines, never whole credits. An
 * account that is never charged reads 0 (nothing it does is billable). Runs with nothing charged are absent.
 */
async function spentUsdByRun(tx: Database, runIds: string[]): Promise<Map<string, number>> {
  const spent = new Map<string, number>();
  if (runIds.length === 0) return spent;
  const add = (rows: Array<{ runId: string | null; usd: string | null }>) => {
    for (const r of rows) {
      const usd = Number(r.usd ?? 0);
      if (!r.runId || !Number.isFinite(usd) || usd <= 0) continue;
      spent.set(r.runId, (spent.get(r.runId) ?? 0) + usd);
    }
  };
  add(
    await tx
      .select({
        runId: meteredUsageEvents.moeRunId,
        usd: sql<string>`COALESCE(SUM(${meteredUsageEvents.customerCostUsd}), 0)`,
      })
      .from(meteredUsageEvents)
      .where(
        and(
          inArray(meteredUsageEvents.moeRunId, runIds),
          eq(meteredUsageEvents.billable, true),
          isNotNull(meteredUsageEvents.settledLedgerId)
        )
      )
      .groupBy(meteredUsageEvents.moeRunId)
  );
  add(
    await tx
      .select({
        runId: fileJobs.threadId,
        usd: sql<string>`COALESCE(SUM(${fileJobs.chargedUsd}), 0)`,
      })
      .from(fileJobs)
      .where(inArray(fileJobs.threadId, runIds))
      .groupBy(fileJobs.threadId)
  );
  add(
    await tx
      .select({
        runId: workflowJobs.threadId,
        usd: sql<string>`COALESCE(SUM(${workflowJobs.chargedUsd}), 0)`,
      })
      .from(workflowJobs)
      .where(inArray(workflowJobs.threadId, runIds))
      .groupBy(workflowJobs.threadId)
  );
  for (const [id, usd] of spent) spent.set(id, Math.round(usd * 1_000_000) / 1_000_000);
  return spent;
}

function serializeRun(row: {
  id: string;
  title: string;
  status: string;
  startedAt: Date;
  lastMessageAt: Date;
  endedAt: Date | null;
  totalCreditsBilled: number;
  fallbackUsed: boolean;
  stopReason: string | null;
  lastPersistedFrameId: number | null;
  templateSourceRunId: string | null;
  templateImportedAt: Date | null;
  templateLabelClearedAt: Date | null;
  modelId: string | null;
  agentId: string | null;
  tier: string | null;
  forkedFromRunId: string | null;
  forkedAtSequence: number | null;
}): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    started_at: row.startedAt.toISOString(),
    last_message_at: row.lastMessageAt.toISOString(),
    ended_at: row.endedAt ? row.endedAt.toISOString() : null,
    total_credits_billed: row.totalCreditsBilled,
    fallback_used: row.fallbackUsed,
    stop_reason: row.stopReason,
    // Inc 8.7-web-2 / PR3 — cold-resume seam cursor. The client opens
    // /resume with this as Last-Event-ID on reload of a running run.
    last_persisted_frame_id: row.lastPersistedFrameId,
    from_template: Boolean(row.templateSourceRunId && !row.templateLabelClearedAt),
    template_imported_at: row.templateImportedAt ? row.templateImportedAt.toISOString() : null,
    // Item G — which model this conversation ran on. `model_id` is the
    // canonical MODEL_REGISTRY id (null = platform default); `model_label` is
    // its human display name for the UI, resolved from the catalog. The field
    // existed on moe_runs since Sprint-PR5 but was never serialized, so no
    // surface could ever show it — now the session card can.
    model_id: row.modelId,
    model_label: row.modelId ? (MODEL_REGISTRY[row.modelId]?.displayName ?? null) : null,
    // Item G's sibling — the conversation's agent (null = default Moe). The
    // agent switcher needs it to render "handed off to <agent>" lineage.
    agent_id: row.agentId,
    // The tier this chat runs on (moe-next/models.ts TIERS); null when the row holds none we know.
    tier: asTier(row.tier),
    // Fork lineage (migration 0108). `forked_from_run_id` non-null ⇒ this run
    // is a side thread; the sessions panel nests it under its parent and
    // shows a "Side thread from turn N" breadcrumb inside it.
    forked_from_run_id: row.forkedFromRunId,
    forked_at_sequence: row.forkedAtSequence,
  };
}

/**
 * Reshape a `moe_run_spawn_artifacts` row into the `canvas:block-spawned`
 * SSE payload `spawn_canvas_block` emits live (and the web
 * `onCanvasBlockSpawned` handler consumes), so the reconcile re-spawns
 * through the same path, deduped by `blockId`.
 */
function reshapeSpawnArtifact(row: MoeRunSpawnArtifactRow, runId: string): Record<string, unknown> {
  return {
    type: "canvas:block-spawned",
    blockId: row.blockId,
    blockType: row.blockType,
    ...(row.title != null ? { title: row.title } : {}),
    content: row.content,
    geometry: row.geometry,
    createdAt: row.createdAt.toISOString(),
    ...(row.sourceMessageSequenceNum != null
      ? { sourceMessageSequenceNum: row.sourceMessageSequenceNum }
      : {}),
    sessionId: runId,
  };
}

export default async function moeRunsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /workspaces/:wsid/moe/runs?limit=20&offset=0
   * Returns: { runs: Array<{ id, title, status, started_at,
   *   last_message_at, ended_at, message_count (questions and answers only), total_credits_billed,
   *   fallback_used, stop_reason }> }
   * Filters out soft-deleted rows. Sorted by `last_message_at desc`.
   */
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/moe/runs",
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { limit, offset } = parsed.data;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        // Only TOP-LEVEL conversations get a paginated row. A fork (migration
        // 0108, `forked_from_run_id` non-null) is a side thread — it renders
        // nested under its parent, never as its own row, so pagination can't
        // separate a fork from the conversation it belongs to.
        const runs = await tx
          .select()
          .from(moeRuns)
          .where(
            and(
              eq(moeRuns.workspaceId, workspaceId),
              eq(moeRuns.userId, userId),
              isNull(moeRuns.deletedAt),
              isNull(moeRuns.forkedFromRunId)
            )
          )
          .orderBy(desc(moeRuns.lastMessageAt))
          .limit(limit)
          .offset(offset);

        const rootIds = runs.map((r) => r.id);

        // Every descendant side thread of the roots on this page, breadth-
        // first. Promotion produces linear chains (each promote re-parents
        // the former main under the new one), so depth can exceed one — we
        // flatten the whole subtree so a promoted-away conversation is never
        // lost from the panel. Bounded: 8 levels is far past any real nesting
        // and the cap is 10 side threads per parent.
        const sideThreads: (typeof runs)[number][] = [];
        {
          let frontier = rootIds;
          for (let depth = 0; depth < 8 && frontier.length > 0; depth++) {
            const level = await tx
              .select()
              .from(moeRuns)
              .where(
                and(
                  inArray(moeRuns.forkedFromRunId, frontier),
                  eq(moeRuns.userId, userId),
                  isNull(moeRuns.deletedAt)
                )
              );
            if (level.length === 0) break;
            sideThreads.push(...level);
            frontier = level.map((r) => r.id);
          }
        }

        // Message counts, source counts, and has-plan in single
        // additional queries each to keep the endpoint O(1) roundtrips.
        // (List is capped at 100 by the limit schema, so a handful of
        // GROUP BY/EXISTS queries is plenty.) Scalar subqueries inside
        // the select would be cleaner but were fighting Drizzle's
        // `sql<number>` templating under RLS; plain GROUP BY is boring
        // and correct.
        const runIds = [...rootIds, ...sideThreads.map((r) => r.id)];
        const counts =
          runIds.length === 0
            ? []
            : await tx
                .select({
                  runId: moeMessages.runId,
                  count: sql<number>`COUNT(*)::int`.as("count"),
                })
                .from(moeMessages)
                .where(
                  and(
                    inArray(moeMessages.runId, runIds),
                    // A message a rewind took out is not in the chat.
                    isNull(moeMessages.hiddenAt),
                    // Only what the analyst sees: questions and answers. Filing records, file jobs and the
                    // thread's report state are rows with no text and never count.
                    sql`CASE WHEN jsonb_typeof(${moeMessages.segments}) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements(${moeMessages.segments}) AS seg WHERE seg->>'type' = 'text' AND btrim(seg->>'text') <> '') ELSE false END`
                  )
                )
                .groupBy(moeMessages.runId);
        const countByRunId = new Map(counts.map((c) => [c.runId, c.count]));

        // Issue #29 — "2 msgs · Claude Sonnet 4.6" undersold a run that
        // actually gathered dozens of sources via Plan Mode. Source count
        // and has-plan are cheap, index-backed additions (same shape as
        // the message-count query above); a stage count would need an
        // extra join hop through moe_run_plans and isn't worth it for the
        // marginal legibility gain (product ruling — skipped on purpose).
        const sourceCounts =
          runIds.length === 0
            ? []
            : await tx
                .select({
                  sessionId: moeSources.sessionId,
                  count: sql<number>`COUNT(*)::int`.as("count"),
                })
                .from(moeSources)
                .where(inArray(moeSources.sessionId, runIds))
                .groupBy(moeSources.sessionId);
        const sourceCountByRunId = new Map(sourceCounts.map((c) => [c.sessionId, c.count]));

        const plannedRunIds =
          runIds.length === 0
            ? []
            : await tx
                .selectDistinct({ runId: moeRunPlans.runId })
                .from(moeRunPlans)
                .where(inArray(moeRunPlans.runId, runIds));
        const hasPlanByRunId = new Set(plannedRunIds.map((p) => p.runId));

        // Issue #35 — `moe_runs.total_credits_billed` is a Sprint 8
        // token-total accumulator (its updates in orchestrator.ts literally
        // sum raw input+output+cache-creation tokens, never converted to
        // credits) — the name is a long-standing misnomer, not a real
        // credits figure. #710/#711 both read it directly and rendered it
        // as "N credits", producing five/six-digit "credits" for accounts
        // with single-digit real balances. The genuine credits figure is
        // the net of this run's `credit_ledger` rows (debit negative,
        // refund/adjustment can offset it) — the same settlement records
        // the live per-turn `spend.spentCredits` chip is sourced from
        // (metered-usage.ts's `settleUsageForRun`). Summing here keeps both
        // surfaces reading the one real source, per the #26/#710 ruling.
        const creditSums =
          runIds.length === 0
            ? []
            : await tx
                .select({
                  runId: creditLedger.moeRunId,
                  settled: sql<number>`COALESCE(SUM(-${creditLedger.credits}), 0)::int`.as(
                    "settled"
                  ),
                })
                .from(creditLedger)
                .where(inArray(creditLedger.moeRunId, runIds))
                .groupBy(creditLedger.moeRunId);
        const settledByRunId = new Map(creditSums.map((c) => [c.runId, c.settled]));
        const spentByRunId = await spentUsdByRun(tx, runIds);

        const enrich = (r: (typeof runs)[number]) => ({
          ...serializeRun(r),
          message_count: countByRunId.get(r.id) ?? 0,
          source_count: sourceCountByRunId.get(r.id) ?? 0,
          has_plan: hasPlanByRunId.has(r.id),
          // Kept one release for an older web build; the screens read spent_usd.
          total_credits_settled: settledByRunId.get(r.id) ?? 0,
          spent_usd: spentByRunId.get(r.id) ?? 0,
        });

        // Side threads grouped by their (possibly nested) parent id, ordered
        // by where they diverged then by age. The client renders each list
        // collapsed under its parent row.
        const sideThreadsByParent: Record<string, ReturnType<typeof enrich>[]> = {};
        for (const st of sideThreads.slice().sort((a, b) => {
          const seqA = a.forkedAtSequence ?? 0;
          const seqB = b.forkedAtSequence ?? 0;
          if (seqA !== seqB) return seqA - seqB;
          return a.startedAt.getTime() - b.startedAt.getTime();
        })) {
          const parentId = st.forkedFromRunId;
          if (!parentId) continue;
          (sideThreadsByParent[parentId] ??= []).push(enrich(st));
        }

        return reply.send({
          runs: runs.map(enrich),
          side_threads: sideThreadsByParent,
          limit,
          offset,
        });
      });
    }
  );

  /**
   * GET /workspaces/:wsid/moe/runs/:runId
   * Returns: { run, messages, plans }. `messages` sorted by sequence_num asc.
   * 404s both on missing run AND on soft-deleted run — we don't
   * return a "tombstone" shape for the list UI.
   *
   * Issue #7 — `plans` (every `moe_run_plans` row for this run, each with its
   * `moe_run_plan_stages`) is the durable source the client rehydrates the
   * scoping-proposal / stage-checkpoint cards from. It replaces scraping a
   * synthetic `propose_research_plan` / `stage_checkpoint` tool_call off a
   * specific message — that write only lands when a round ends cleanly, so an
   * interrupted round (navigate-away mid-stream) silently dropped its card.
   * The plan/stage rows are written eagerly at proposal time and updated at
   * every stage transition (scoping-persistence.ts), independent of whether
   * the enclosing HTTP round ever finishes. A run can have more than one plan
   * over its lifetime (a plan reaches a terminal status, then a fresh recon
   * proposes a new one) — all of them are returned, oldest first, so the
   * client can place each in its correct chronological position.
   */
  fastify.get<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const [run] = await tx
          .select()
          .from(moeRuns)
          .where(
            and(
              eq(moeRuns.id, runId),
              eq(moeRuns.workspaceId, workspaceId),
              eq(moeRuns.userId, userId),
              isNull(moeRuns.deletedAt)
            )
          )
          .limit(1);
        if (!run) {
          // Observability for the run-hydration 404 class. The most
          // common cause is a stale client-side run pointer being
          // fetched against the wrong workspace (the frontend's
          // `currentRunId` was global pre-fix). Logging the identifiers
          // lets us confirm in Cloud Logging whether a residual source
          // remains after the cross-workspace-reset fix. `warn` not
          // `error` — this is an expected, recoverable client state.
          request.log.warn(
            { event: "moe_run_not_found", workspaceId, runId, userId },
            "moe run detail requested but not found (stale/cross-workspace run pointer?)"
          );
          return reply.status(404).send({ error: "run_not_found" });
        }

        // The chat as the analyst sees it: a message a rewind took out is not returned (migration 0122). What the
        // rewinds kept (report changes, files still being made) comes back as `rewinds`.
        const messages = await tx
          .select()
          .from(moeMessages)
          .where(and(eq(moeMessages.runId, runId), isNull(moeMessages.hiddenAt)))
          .orderBy(asc(moeMessages.sequenceNum));
        const rewinds = await rewindsOf(tx, runId);

        const plans = await tx
          .select()
          .from(moeRunPlans)
          .where(eq(moeRunPlans.runId, runId))
          .orderBy(asc(moeRunPlans.createdAt));

        const planIds = plans.map((p) => p.id);
        const stages =
          planIds.length === 0
            ? []
            : await tx
                .select()
                .from(moeRunPlanStages)
                .where(inArray(moeRunPlanStages.planId, planIds))
                .orderBy(asc(moeRunPlanStages.stageIndex));

        // Issue #35 — see the list endpoint's comment above the matching
        // query. Same real-credits source, single-run form.
        const [creditSum] = await tx
          .select({
            settled: sql<number>`COALESCE(SUM(-${creditLedger.credits}), 0)::int`.as("settled"),
          })
          .from(creditLedger)
          .where(eq(creditLedger.moeRunId, runId));

        return reply.send({
          run: {
            ...serializeRun(run),
            total_credits_settled: creditSum?.settled ?? 0,
            spent_usd: (await spentUsdByRun(tx, [runId])).get(runId) ?? 0,
          },
          messages: messages.map((m) => ({
            id: m.id,
            role: m.role,
            // The run's done line rides the answer's stored segments; it comes back as `summary` (LEAD-CONTRACT.md
            // §8.3), so the segments are the answer's own.
            ...splitRunSummary(m.segments),
            // Sprint 29.C.2 — normalize at the read boundary so
            // pre-29.C.2 `web_scrape` rows surface as the unified
            // `web_search` shape. See moe-tools.ts:normalizeToolCallRecord.
            tool_calls: normalizeToolCallRecords(m.toolCalls),
            sequence_num: m.sequenceNum,
            created_at: m.createdAt.toISOString(),
            // Issue #3 — the round's identity, null for pre-migration rows
            // and (for a short mixed-version window) rows written between
            // the migration landing and the API redeploy that starts
            // populating it. The client already has to treat a missing
            // round_id as "identity unavailable, fall back" regardless of
            // cause, so no distinction is made here.
            round_id: m.roundId,
          })),
          rewinds,
          plans: plans.map((p) => ({
            id: p.id,
            status: p.status,
            current_stage_index: p.currentStageIndex,
            // The full ScopingProposal snapshot (findings/gaps/stage outlines
            // + reconCredits — see orchestrator.ts's insertPlanWithStages call
            // site, which widens BuiltProposal with reconCredits before this
            // is stored, since BuiltProposal itself doesn't carry it).
            proposal: p.proposal,
            created_at: p.createdAt.toISOString(),
            stages: stages
              .filter((s) => s.planId === p.id)
              .map((s) => ({
                id: s.id,
                stage_index: s.stageIndex,
                title: s.title,
                objective: s.objective,
                status: s.status,
                quote_credits: s.quoteCredits,
                spent_credits: s.spentCredits,
                result_summary: s.resultSummary,
                started_at: s.startedAt ? s.startedAt.toISOString() : null,
                ended_at: s.endedAt ? s.endedAt.toISOString() : null,
              })),
          })),
        });
      });
    }
  );

  /**
   * GET /workspaces/:wsid/moe/runs/:runId/canvas-artifacts
   *
   * Inc 8.7-web-2 (full reload-resume). Returns the run's durable canvas
   * artifacts so a client that reloaded mid-run — or after the run kept
   * generating under grace keep-alive with no client attached — can
   * re-materialize blocks the client-driven SSE→autosave path never got
   * to persist. Chat TEXT already recovers via the transcript (GET
   * :runId); this closes the canvas channel.
   *
   * One durable source, reshaped into the SAME SSE payloads the live
   * client already consumes (so the web reconcile feeds its existing
   * builders unchanged, deduped by blockId):
   *   - `moe_run_spawn_artifacts` → `canvas:block-spawned` events.
   * (Completed `skill_runs` once added `skill:completed` events; the skills
   * system is gone and nothing writes that table.)
   *
   * Read-only, RLS-scoped, the run's own user only (matches GET :runId: chats are private, K2). Gated behind
   * MOE_SSE_RESUME: 503 when off, so it's inert until the flip (same posture as /resume).
   */
  fastify.get<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId/canvas-artifacts",
    async (request, reply) => {
      if (!isResumeEnabled(fastify.redis)) {
        return reply.status(503).send({ error: "resume_unavailable" });
      }

      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const [run] = await tx
          .select({ id: moeRuns.id })
          .from(moeRuns)
          .where(
            and(
              eq(moeRuns.id, runId),
              eq(moeRuns.workspaceId, workspaceId),
              eq(moeRuns.userId, userId),
              isNull(moeRuns.deletedAt)
            )
          )
          .limit(1);
        if (!run) {
          return reply.status(404).send({ error: "run_not_found" });
        }

        // spawn_canvas_block artifacts (oldest-first) — the only durable
        // canvas-write source now that the skills system is removed.
        const spawnRows = await listSpawnArtifactsByRun(tx, runId);
        const spawns = spawnRows.map((r) => reshapeSpawnArtifact(r, runId));

        return reply.send({ spawns });
      });
    }
  );

  /**
   * DELETE /workspaces/:wsid/moe/runs/:runId
   * Soft-delete: sets `deleted_at = now()`. Messages stay in DB.
   * Idempotent — deleting an already-deleted run returns 200. Only the run's own user (chats are private, K2): an
   * editor cannot delete a colleague's chat.
   */
  fastify.delete<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403/404 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const updated = await tx
          .update(moeRuns)
          .set({ deletedAt: new Date() })
          .where(
            and(
              eq(moeRuns.id, runId),
              eq(moeRuns.workspaceId, workspaceId),
              eq(moeRuns.userId, userId)
            )
          )
          .returning({ id: moeRuns.id });
        if (updated.length === 0) {
          reply.status(404).send({ error: "run_not_found" });
          return null;
        }
        return { deleted: true as const };
      });
      if (!saved) return;
      return reply.send(saved);
    }
  );

  /**
   * POST /workspaces/:wsid/moe/runs/:runId/fork
   * Body: { atSequenceNum, agentId?, modelId?, promoteToMain? }
   *
   * Creates a new run carrying a COPY of the parent's transcript + provenance
   * (moe_messages / moe_sources / moe_citations) up to `atSequenceNum`. This
   * is the one primitive behind both "Try a different angle" (a nested side
   * thread — `promoteToMain` false/absent) and "switch assistants mid-
   * conversation" (`agentId`/`modelId` set + `promoteToMain: true`, which
   * makes the fork canonical and demotes the former parent to a side thread).
   *
   * 404 (not 403) if the parent run is not the caller's own — we don't
   * disclose that it exists. 422 for a cross-provider assistant switch
   * (rejected server-side, not only hidden in the UI) or a fork with nothing
   * to copy. 409 when the parent already has the max side threads.
   */
  fastify.post<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId/fork",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = z
        .object({
          atSequenceNum: z.number().int().min(1).optional(),
          /** "Branch from here": the message to branch after (the end of its turn). */
          atMessageId: z.string().uuid().optional(),
          agentId: z.string().uuid().nullable().optional(),
          modelId: z.string().min(1).nullable().optional(),
          promoteToMain: z.boolean().optional(),
        })
        .refine((b) => b.atSequenceNum !== undefined || b.atMessageId !== undefined, {
          message: "atSequenceNum or atMessageId is required",
        })
        .safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, userId, { minRole: "editor" })
      );
      if (!access) return;

      const result = await forkRun(
        fastify.db,
        { userId, orgId },
        {
          parentRunId: runId,
          workspaceId,
          atSequenceNum: parsed.data.atSequenceNum,
          atMessageId: parsed.data.atMessageId,
          agentId: parsed.data.agentId,
          modelId: parsed.data.modelId,
          promoteToMain: parsed.data.promoteToMain,
        }
      );

      if (!result.ok) {
        switch (result.reason) {
          case "parent_not_found":
            return reply.status(404).send({ error: "run_not_found" });
          case "message_not_found":
            return reply.status(404).send({ error: "message_not_found" });
          case "nothing_to_fork":
            return reply.status(422).send({ error: "nothing_to_fork" });
          case "cross_provider_switch":
            return reply.status(422).send({ error: "cross_provider_switch" });
          case "invalid_target_model":
            return reply.status(422).send({ error: "invalid_target_model" });
          case "side_thread_cap":
            return reply
              .status(409)
              .send({ error: "side_thread_cap", limit: MAX_SIDE_THREADS_PER_PARENT });
        }
      }

      const [run] = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        tx.select().from(moeRuns).where(eq(moeRuns.id, result.runId)).limit(1)
      );
      return reply.status(201).send({
        run: run
          ? { ...serializeRun(run), total_credits_settled: 0, spent_usd: 0 }
          : { id: result.runId },
        copied_message_count: result.copiedMessageCount,
        copied_source_count: result.copiedSourceCount,
        copied_citation_count: result.copiedCitationCount,
        forked_at_sequence: result.forkedAtSequence,
        promoted: result.promoted,
      });
    }
  );

  /**
   * POST /workspaces/:wsid/moe/runs/:runId/promote-main
   *
   * "Make this the main thread" — promote a fork so it is canonical and its
   * former parent hangs off it. A pointer flip, not a data merge; it round-
   * trips (promote back to restore). Idempotent on a run that is already a
   * main thread. 404 if the run is not the caller's own.
   */
  fastify.post<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId/promote-main",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, userId, { minRole: "editor" })
      );
      if (!access) return;

      const result = await promoteMainThread(fastify.db, { userId, orgId }, { runId, workspaceId });
      if (!result.ok) {
        return reply.status(404).send({ error: "run_not_found" });
      }

      const [run] = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        tx.select().from(moeRuns).where(eq(moeRuns.id, result.runId)).limit(1)
      );
      return reply.send({
        run: run
          ? { ...serializeRun(run), total_credits_settled: 0, spent_usd: 0 }
          : { id: result.runId },
        demoted_run_id: result.demotedRunId,
        already_main: result.alreadyMain,
      });
    }
  );

  /**
   * POST /workspaces/:wsid/moe/runs/:runId/rewind
   * Body: { afterMessageId }
   *
   * "Roll back to here": the messages after the end of that message's turn leave the chat (hidden, never deleted;
   * lib/rewind-run.ts). Report changes and files Moe already made stay; open offers the chat no longer shows are
   * declined. 409 while Moe is answering. 404 when the chat is not the caller's own or the message is not in it.
   */
  fastify.post<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId/rewind",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;
      const parsed = z.object({ afterMessageId: z.string().uuid() }).safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

      const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, userId, { minRole: "editor" })
      );
      if (!access) return;

      const result = await rewindRun(
        fastify.db,
        { userId, orgId },
        { runId, workspaceId, afterMessageId: parsed.data.afterMessageId }
      );
      if (!result.ok) {
        switch (result.reason) {
          case "run_not_found":
            return reply.status(404).send({ error: "run_not_found" });
          case "message_not_found":
            return reply.status(404).send({ error: "message_not_found" });
          case "running":
            return reply.status(409).send({
              error: "run_running",
              message: "Moe is still answering. Roll back when the answer is done.",
            });
          case "nothing_to_rewind":
            return reply.status(422).send({
              error: "nothing_to_rewind",
              message: "Nothing comes after this answer.",
            });
        }
      }
      request.log.info(
        {
          runId,
          rewindId: result.rewindId,
          hidden: result.hiddenCount,
          declinedOffers: result.declinedOfferIds.length,
        },
        "moe.rewind"
      );
      return reply.send({
        rewind_id: result.rewindId,
        hidden_count: result.hiddenCount,
        declined_offer_count: result.declinedOfferIds.length,
      });
    }
  );

  /**
   * POST /workspaces/:wsid/moe/runs/:runId/rewind/undo
   * Body: { rewindId }
   *
   * "Undo rewind": the messages that one rewind hid come back, and the offers it declined reopen. 409 once the chat
   * has moved on past them, or while Moe is answering.
   */
  fastify.post<{ Params: { workspaceId: string; runId: string } }>(
    "/workspaces/:workspaceId/moe/runs/:runId/rewind/undo",
    async (request, reply) => {
      const { workspaceId, runId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;
      const parsed = z.object({ rewindId: z.string().uuid() }).safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

      const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, userId, { minRole: "editor" })
      );
      if (!access) return;

      const result = await undoRewind(
        fastify.db,
        { userId, orgId },
        { runId, workspaceId, rewindId: parsed.data.rewindId }
      );
      if (!result.ok) {
        switch (result.reason) {
          case "run_not_found":
            return reply.status(404).send({ error: "run_not_found" });
          case "rewind_not_found":
            return reply.status(404).send({ error: "rewind_not_found" });
          case "running":
            return reply.status(409).send({
              error: "run_running",
              message: "Moe is still answering. Try again when the answer is done.",
            });
          case "moved_on":
            return reply.status(409).send({
              error: "moved_on",
              message: "The chat has moved on since, so those messages can't come back here.",
            });
        }
      }
      return reply.send({
        restored_count: result.restoredCount,
        reopened_offer_count: result.reopenedOfferIds.length,
      });
    }
  );
}
