/**
 * What one report has cost so far (US$ of our cost), for the soft $4 budget (moe-next/models.ts REPORT_BUDGET_USD): the
 * chat's earlier turns (metered_usage_events of the run) and its file jobs. A job in the making counts at what it may
 * still spend (its signed cap for a 40+ slide deck, its cost cap for Excel), so a deck signed off is counted; a job that
 * has ended counts at what it really spent. Best effort: a read that fails counts as nothing, never stops a turn.
 */
import type { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { fileJobs, meteredUsageEvents } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";

type Ctx = { userId: string; orgId: string | null };

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** One file job's part of the report's spend: its spend, or what it may still spend while it runs. */
export function jobSpendUsd(job: { status: string; spentUsd: unknown; detail: unknown }): number {
  const spent = num(job.spentUsd);
  if (job.status !== "running") return spent;
  const d = (job.detail ?? {}) as { signedCapUsd?: unknown; capUsd?: unknown };
  return Math.max(spent, num(d.signedCapUsd), num(d.capUsd));
}

/** The report's spend before this turn: chat turns of the run plus its file jobs. */
export async function reportSpentUsd(
  fastify: FastifyInstance,
  ctx: Ctx,
  threadId: string
): Promise<number> {
  const [chat, jobs] = await withRLS(fastify.db, ctx, async (tx) => {
    const [row] = await tx
      .select({
        usd: sql<string>`coalesce(sum(${meteredUsageEvents.providerCostUsd}), 0)`,
      })
      .from(meteredUsageEvents)
      .where(eq(meteredUsageEvents.moeRunId, threadId));
    const rows = await tx
      .select({ status: fileJobs.status, spentUsd: fileJobs.spentUsd, detail: fileJobs.detail })
      .from(fileJobs)
      .where(and(eq(fileJobs.threadId, threadId), eq(fileJobs.kind, "job")));
    return [num(row?.usd), rows] as const;
  });
  return chat + jobs.reduce((n, j) => n + jobSpendUsd(j), 0);
}
