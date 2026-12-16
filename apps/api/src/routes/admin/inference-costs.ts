/**
 * Admin inference cost observability — Sprint 4 / item D (Admin.pdf
 * Goal 2, "Provider observability").
 *
 *   GET /admin/inference-costs?window=1h|24h|7d|30d|all|custom&fromIso=&toIso=
 *
 * Aggregates `metered_usage_events.provider_cost_usd` — the per-tool-call
 * real provider cost recorded by lib/credits/metered-usage.ts — by time
 * window, by model, by provider, and by step (the `operation` column:
 * llm.chat / llm.citation_judge / llm.scoping_propose / docai.extract /
 * etc., i.e. which pipeline stage incurred the cost). This is a DIFFERENT,
 * finer-grained source than admin/usage.ts and admin/profitability.ts,
 * which both read the older `skill_runs.cost_usd` rollup — no existing
 * admin page aggregates metered_usage_events at all (confirmed by recon
 * before this file was written). Both cost sources coexist during the
 * post-cutover period; this view is additive, not a replacement.
 *
 * `billable` is NOT filtered on — a free/comped run still cost us real
 * provider money, and the Provider-observability goal is "what did we
 * actually spend", not "what did we bill."
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

const WINDOW_KEYS = ["1h", "24h", "7d", "30d", "all", "custom"] as const;
type WindowKey = (typeof WINDOW_KEYS)[number];

const querySchema = z
  .object({
    window: z.enum(WINDOW_KEYS).optional().default("7d"),
    fromIso: z.string().datetime().optional(),
    toIso: z.string().datetime().optional(),
  })
  .refine((v) => v.window !== "custom" || (v.fromIso && v.toIso), {
    message: "custom window requires fromIso and toIso",
  });

function windowBounds(window: WindowKey, fromIso?: string, toIso?: string) {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000);
  switch (window) {
    case "1h":
      return { since: hoursAgo(1), until: null as Date | null };
    case "24h":
      return { since: hoursAgo(24), until: null };
    case "7d":
      return { since: hoursAgo(24 * 7), until: null };
    case "30d":
      return { since: hoursAgo(24 * 30), until: null };
    case "all":
      return { since: null, until: null };
    case "custom":
      return { since: new Date(fromIso!), until: new Date(toIso!) };
  }
}

function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

export default async function adminInferenceCostsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/inference-costs",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.inference_costs.view",
        getMetadata: (req) => ({ query: req.query }),
      }),
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query", details: parsed.error.flatten() });
      }
      const { window, fromIso, toIso } = parsed.data;
      const { since, until } = windowBounds(window, fromIso, toIso);

      const [totalsRows, byModelRows, byProviderRows, byStepRows, dailyRows] = await Promise.all([
        fastify.adminDb.execute<{ cost_usd: string; events: string }>(sql`
          SELECT COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd, COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
            AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
        `),
        fastify.adminDb.execute<{ model: string | null; cost_usd: string; events: string }>(sql`
          SELECT COALESCE(model, '(unknown)') AS model,
                 COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd, COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
            AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
          GROUP BY model
          ORDER BY cost_usd DESC
          LIMIT 25
        `),
        fastify.adminDb.execute<{ provider: string; cost_usd: string; events: string }>(sql`
          SELECT provider,
                 COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd, COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
            AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
          GROUP BY provider
          ORDER BY cost_usd DESC
          LIMIT 25
        `),
        fastify.adminDb.execute<{ operation: string; cost_usd: string; events: string }>(sql`
          SELECT operation,
                 COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd, COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
            AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
          GROUP BY operation
          ORDER BY cost_usd DESC
          LIMIT 25
        `),
        fastify.adminDb.execute<{ date: string; cost_usd: string; events: string }>(sql`
          SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
                 COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd, COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
            AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
          GROUP BY date
          ORDER BY date DESC
        `),
      ]);

      const totals = unwrapRows<{ cost_usd: string; events: string }>(totalsRows)[0];

      return reply.send({
        window: {
          key: window,
          sinceIso: since?.toISOString() ?? null,
          untilIso: until?.toISOString() ?? null,
        },
        totals: {
          costUsd: totals ? Number(totals.cost_usd) : 0,
          events: totals ? Number(totals.events) : 0,
        },
        byModel: unwrapRows<{ model: string | null; cost_usd: string; events: string }>(
          byModelRows
        ).map((r) => ({
          model: r.model ?? "(unknown)",
          costUsd: Number(r.cost_usd),
          events: Number(r.events),
        })),
        byProvider: unwrapRows<{ provider: string; cost_usd: string; events: string }>(
          byProviderRows
        ).map((r) => ({
          provider: r.provider,
          costUsd: Number(r.cost_usd),
          events: Number(r.events),
        })),
        byStep: unwrapRows<{ operation: string; cost_usd: string; events: string }>(byStepRows).map(
          (r) => ({ operation: r.operation, costUsd: Number(r.cost_usd), events: Number(r.events) })
        ),
        dailySeries: unwrapRows<{ date: string; cost_usd: string; events: string }>(dailyRows).map(
          (r) => ({ date: r.date, costUsd: Number(r.cost_usd), events: Number(r.events) })
        ),
      });
    }
  );
}
