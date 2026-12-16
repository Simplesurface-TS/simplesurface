/**
 * Admin "Moe backend" — chat-run explorer + per-run drill-down.
 *
 *   GET /admin/moe/runs          — paginated, filterable list of Moe chat runs
 *   GET /admin/moe/runs/:id      — full per-run detail (transcript + error)
 *
 * This is the observability surface for what Moe/agents actually do on the
 * backend: every chat conversation (`moe_runs`), its agent, model, status,
 * cost, tokens, and — crucially — its errors. It's the self-serve
 * replacement for hand-querying moe_runs in the DB.
 *
 * PR agent-identity (§B.2) — this route used to read `skill_runs`, the
 * table the now-deleted Skills system (Research/Market-Sizing/SWOT)
 * wrote to. That system was removed in PR-DEL; nothing has written a
 * `skill_runs` row since, and the page's own filter chips were literally
 * `research` / `market-sizing` / `swot`, so it reported 0 runs across
 * every filter and every date range on accounts with real chat history.
 * Repointed at `moe_runs` (every real chat/agent run) per the brief's
 * preferred option (a) — "an admin view of every Moe run, status, cost,
 * tokens, errors is genuinely useful for a platform owner and there is
 * currently no replacement." The retired skill-taxonomy filter is gone;
 * this is also the only surface that shows per-run agent + model, which
 * gets more useful as the model-governance and multi-agent PRs land.
 *
 * Read-only over `moe_runs` (+ `moe_messages`, `agents`, `users`,
 * `metered_usage_events` for cost) via `fastify.adminDb` (BYPASSRLS) —
 * moe_runs is RLS-gated per workspace and an admin observing across
 * tenants has no per-request user/org scope to bind to. Same pattern +
 * window cap (≤90 days) as routes/admin/usage.ts.
 *
 * Every route is gated by `requirePlatformAdmin` and emits an audit row.
 */

import { z } from "zod";
import { sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { normalizeToolCallRecords } from "@simplesurface/shared";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";

/** The moe_runs.status CHECK values. `failed` is a UI pseudo-status. */
const RUN_STATUSES = ["running", "completed", "errored", "aborted"] as const;

const listQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  // Exact status, OR `failed` = any non-success (errored|aborted).
  status: z.enum(["running", "completed", "errored", "aborted", "failed"]).optional(),
  userId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const detailParamsSchema = z.object({ id: z.string().uuid() });

interface RunListRow {
  id: string;
  title: string;
  status: string;
  agentId: string | null;
  /** Null = the default Moe persona (no agents row). */
  agentName: string | null;
  modelId: string | null;
  modelLabel: string | null;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  startedAt: string;
  lastMessageAt: string;
  endedAt: string | null;
  userId: string | null;
  userEmail: string | null;
  userName: string | null;
  workspaceId: string;
}

export default async function adminMoeRunsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /admin/moe/runs
   *
   * Filters (all optional): status (exact or `failed`), userId, days
   * (window, ≤90). Paginated via limit/offset. Returns the page of rows +
   * the total count (for pager math) + per-status counts in the window
   * (the at-a-glance health strip).
   */
  fastify.get(
    "/admin/moe/runs",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe.runs.list",
        getMetadata: (req) => {
          const q = (req.query ?? {}) as Record<string, unknown>;
          return {
            days: q.days ?? null,
            status: q.status ?? null,
            userId: q.userId ?? null,
            limit: q.limit ?? null,
            offset: q.offset ?? null,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query", detail: parsed.error.flatten() });
      }
      const { days, status, userId, limit, offset } = parsed.data;

      // Compose the WHERE clause from the active filters. The window
      // predicate and the not-soft-deleted predicate are always present;
      // the rest are conditional.
      const conds: SQL[] = [
        sql`mr.started_at >= NOW() - make_interval(days => ${days})`,
        sql`mr.deleted_at IS NULL`,
      ];
      if (status === "failed") {
        conds.push(sql`mr.status IN ('errored','aborted')`);
      } else if (status) {
        conds.push(sql`mr.status = ${status}`);
      }
      if (userId) conds.push(sql`mr.user_id = ${userId}`);
      const where = sql.join(conds, sql` AND `);

      const [rowsRes, countRes, statusRes] = await Promise.all([
        fastify.adminDb.execute<{
          id: string;
          title: string;
          status: string;
          agent_id: string | null;
          agent_name: string | null;
          model_id: string | null;
          input_tokens: number;
          output_tokens: number;
          error_message: string | null;
          started_at: string;
          last_message_at: string;
          ended_at: string | null;
          user_id: string | null;
          user_email: string | null;
          user_name: string | null;
          workspace_id: string;
        }>(sql`
          SELECT
            mr.id                          AS id,
            mr.title                       AS title,
            mr.status                      AS status,
            mr.agent_id                    AS agent_id,
            a.name                         AS agent_name,
            mr.model_id                    AS model_id,
            mr.total_input_tokens          AS input_tokens,
            mr.total_output_tokens         AS output_tokens,
            -- Truncate the error preview; full message is on the detail route.
            LEFT(mr.error_message, 200)    AS error_message,
            mr.started_at                  AS started_at,
            mr.last_message_at             AS last_message_at,
            mr.ended_at                    AS ended_at,
            mr.user_id                     AS user_id,
            u.email                        AS user_email,
            u.name                         AS user_name,
            mr.workspace_id                AS workspace_id
          FROM moe_runs mr
          LEFT JOIN users u ON u.id = mr.user_id
          LEFT JOIN agents a ON a.id = mr.agent_id
          WHERE ${where}
          ORDER BY mr.started_at DESC
          LIMIT ${limit} OFFSET ${offset}
        `),
        fastify.adminDb.execute<{ total: string }>(sql`
          SELECT COUNT(*)::bigint AS total FROM moe_runs mr WHERE ${where}
        `),
        // Status breakdown over the window (ignores status filter — it's
        // the health strip the filter buttons sit on top of).
        fastify.adminDb.execute<{ status: string; n: string }>(sql`
          SELECT status, COUNT(*)::bigint AS n
          FROM moe_runs
          WHERE started_at >= NOW() - make_interval(days => ${days})
            AND deleted_at IS NULL
          GROUP BY status
        `),
      ]);

      const rawRows = unwrapRows<{
        id: string;
        title: string;
        status: string;
        agent_id: string | null;
        agent_name: string | null;
        model_id: string | null;
        input_tokens: number;
        output_tokens: number;
        error_message: string | null;
        started_at: string;
        last_message_at: string;
        ended_at: string | null;
        user_id: string | null;
        user_email: string | null;
        user_name: string | null;
        workspace_id: string;
      }>(rowsRes);

      // Real dollar cost per run — moe_runs itself has no cost_usd column
      // (only a token-total accumulator, `total_credits_billed`, which
      // despite its name is not a real credits/dollars figure — see
      // routes/workspaces/moe-runs.ts's Issue #35 comment for the same
      // caveat). `metered_usage_events.provider_cost_usd` is the LIVE
      // real-cost source this codebase already treats as authoritative
      // (see routes/admin/profitability.ts) and it carries `moe_run_id`,
      // so we sum it per run in a second, id-scoped query rather than a
      // per-row correlated subquery — the page is capped at 200 rows, so
      // one extra query beats a scan-heavy LATERAL join.
      const runIds = rawRows.map((r) => r.id);
      // `sql`...${runIds}...`` spreads a JS array into separate positional
      // params — `ANY(($1, $2, …)::uuid[])` — which Postgres reads as a
      // record/tuple cast, not an array literal ("cannot cast type record
      // to uuid[]"). Build an explicit ARRAY[...] constructor instead, so
      // each id is its own uuid-cast scalar inside a real array literal.
      const runIdsArray = sql.join(
        runIds.map((id) => sql`${id}::uuid`),
        sql`, `
      );
      const costRes =
        runIds.length === 0
          ? null
          : await fastify.adminDb.execute<{ moe_run_id: string; cost_usd: string }>(sql`
              SELECT moe_run_id, COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd
              FROM metered_usage_events
              WHERE moe_run_id = ANY(ARRAY[${runIdsArray}])
              GROUP BY moe_run_id
            `);
      const costByRunId = new Map(
        costRes
          ? unwrapRows<{ moe_run_id: string; cost_usd: string }>(costRes).map((c) => [
              c.moe_run_id,
              Number(c.cost_usd),
            ])
          : []
      );

      const rows: RunListRow[] = rawRows.map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        agentId: r.agent_id,
        agentName: r.agent_name,
        modelId: r.model_id,
        modelLabel: r.model_id ? (MODEL_REGISTRY[r.model_id]?.displayName ?? null) : null,
        costUsd: costByRunId.get(r.id) ?? 0,
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        errorMessage: r.error_message,
        startedAt: r.started_at,
        lastMessageAt: r.last_message_at,
        endedAt: r.ended_at,
        userId: r.user_id,
        userEmail: r.user_email,
        userName: r.user_name,
        workspaceId: r.workspace_id,
      }));

      const total = Number(unwrapRows<{ total: string }>(countRes)[0]?.total ?? 0);

      const statusCounts: Record<string, number> = {};
      for (const s of RUN_STATUSES) statusCounts[s] = 0;
      for (const r of unwrapRows<{ status: string; n: string }>(statusRes)) {
        statusCounts[r.status] = Number(r.n);
      }

      return { days, limit, offset, total, statusCounts, rows };
    }
  );

  /**
   * GET /admin/moe/runs/:id
   *
   * Full per-run detail: the agent/model, status, token + cost breakdown,
   * timing, the error message, and the full message transcript (segments
   * + tool calls) so a failure can be diagnosed without a DB console.
   */
  fastify.get<{ Params: { id: string } }>(
    "/admin/moe/runs/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe.run.view",
        getTarget: (req) => ({ type: "moe_run", id: (req.params as { id: string }).id }),
      }),
    },
    async (request, reply) => {
      const parsed = detailParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }
      const { id } = parsed.data;

      const res = await fastify.adminDb.execute<{
        id: string;
        title: string;
        status: string;
        agent_id: string | null;
        agent_name: string | null;
        model_id: string | null;
        input_tokens: number;
        output_tokens: number;
        cache_creation_tokens: number;
        error_message: string | null;
        stop_reason: string | null;
        fallback_used: boolean;
        started_at: string;
        last_message_at: string;
        ended_at: string | null;
        user_id: string | null;
        user_email: string | null;
        user_name: string | null;
        workspace_id: string;
      }>(sql`
        SELECT
          mr.id, mr.title, mr.status, mr.agent_id, a.name AS agent_name,
          mr.model_id,
          mr.total_input_tokens AS input_tokens,
          mr.total_output_tokens AS output_tokens,
          mr.total_cache_creation_tokens AS cache_creation_tokens,
          mr.error_message, mr.stop_reason, mr.fallback_used,
          mr.started_at, mr.last_message_at, mr.ended_at,
          mr.user_id, u.email AS user_email, u.name AS user_name,
          mr.workspace_id
        FROM moe_runs mr
        LEFT JOIN users u ON u.id = mr.user_id
        LEFT JOIN agents a ON a.id = mr.agent_id
        WHERE mr.id = ${id}
        LIMIT 1
      `);

      const row = unwrapRows<{
        id: string;
        title: string;
        status: string;
        agent_id: string | null;
        agent_name: string | null;
        model_id: string | null;
        input_tokens: number;
        output_tokens: number;
        cache_creation_tokens: number;
        error_message: string | null;
        stop_reason: string | null;
        fallback_used: boolean;
        started_at: string;
        last_message_at: string;
        ended_at: string | null;
        user_id: string | null;
        user_email: string | null;
        user_name: string | null;
        workspace_id: string;
      }>(res)[0];

      if (!row) {
        return reply.status(404).send({ error: "run_not_found" });
      }

      const [costRes, messagesRes] = await Promise.all([
        fastify.adminDb.execute<{ cost_usd: string }>(sql`
          SELECT COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd
          FROM metered_usage_events
          WHERE moe_run_id = ${id}
        `),
        fastify.adminDb.execute<{
          id: string;
          role: string;
          segments: unknown;
          tool_calls: unknown;
          sequence_num: number;
          created_at: string;
        }>(sql`
          SELECT id, role, segments, tool_calls, sequence_num, created_at
          FROM moe_messages
          WHERE run_id = ${id}
          ORDER BY sequence_num ASC
        `),
      ]);

      const costUsd = Number(unwrapRows<{ cost_usd: string }>(costRes)[0]?.cost_usd ?? 0);
      const messages = unwrapRows<{
        id: string;
        role: string;
        segments: unknown;
        tool_calls: unknown;
        sequence_num: number;
        created_at: string;
      }>(messagesRes);

      return {
        id: row.id,
        title: row.title,
        status: row.status,
        agentId: row.agent_id,
        agentName: row.agent_name,
        modelId: row.model_id,
        modelLabel: row.model_id ? (MODEL_REGISTRY[row.model_id]?.displayName ?? null) : null,
        costUsd,
        inputTokens: Number(row.input_tokens),
        outputTokens: Number(row.output_tokens),
        cacheCreationTokens: Number(row.cache_creation_tokens),
        errorMessage: row.error_message,
        stopReason: row.stop_reason,
        fallbackUsed: row.fallback_used,
        startedAt: row.started_at,
        lastMessageAt: row.last_message_at,
        endedAt: row.ended_at,
        user: {
          id: row.user_id,
          email: row.user_email,
          name: row.user_name,
        },
        workspaceId: row.workspace_id,
        messages: messages.map((m) => ({
          id: m.id,
          role: m.role,
          segments: m.segments,
          // Sprint 29.C.2 — normalize at the read boundary so pre-29.C.2
          // `web_scrape` rows surface as the unified `web_search` shape.
          tool_calls: normalizeToolCallRecords(m.tool_calls),
          sequence_num: m.sequence_num,
          created_at: m.created_at,
        })),
      };
    }
  );
}

/**
 * postgres-js returns an array-like Result<T>; newer drizzle wraps it in
 * `.rows`. Normalise to a plain T[]. Mirrors the helper in
 * routes/admin/usage.ts (kept local — see that file's rationale).
 */
function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
