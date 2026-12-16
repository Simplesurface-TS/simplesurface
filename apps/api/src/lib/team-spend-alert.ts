/**
 * The team-account spend alert (CEO decision 2, 19 Oct 2026): a daily ALERT, never a block. Team accounts (a platform
 * admin: `users.role = 'admin'` or `users.is_admin`) run unmetered, so a runaway there is paid for by us and nobody
 * notices. Once an hour the scheduler calls POST /internal/team-spend-check, which sums every team account's provider
 * cost since 00:00 UTC (chat turns and file jobs both write `metered_usage_events`, whatever their `free_reason`) and
 * logs one `moe.team.daily_spend_over` ERROR line per account over the line. A log-based metric counts that line and a
 * policy emails (deploy/monitoring/team-daily-spend-alert.yaml). Nothing is blocked and nothing reaches the analyst.
 *
 * Always call with `adminDb`: the sum crosses users. The line is $25 a day per account; TEAM_DAILY_SPEND_ALERT_USD
 * changes it without a deploy of code.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../db/index.js";

export const DEFAULT_TEAM_DAILY_SPEND_ALERT_USD = 25;

export const teamDailySpendLineUsd = (): number => {
  const n = Number(process.env.TEAM_DAILY_SPEND_ALERT_USD);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TEAM_DAILY_SPEND_ALERT_USD;
};

export type TeamSpendLog = { error(obj: Record<string, unknown>, msg: string): void };
export type TeamAccountOver = { userId: string; usd: number };

const rowsOf = <T>(r: unknown): T[] =>
  Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);

/** 00:00 UTC of the day `now` falls in. */
export const utcDayStart = (now: number): Date => {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

/** The team accounts whose spend today is over the line, biggest first; each one is logged (unless `dryRun`). */
export async function checkTeamDailySpend(
  db: Database,
  opts: { dryRun?: boolean; now?: number; lineUsd?: number; log?: TeamSpendLog } = {}
): Promise<{ lineUsd: number; day: string; over: TeamAccountOver[] }> {
  const now = opts.now ?? Date.now();
  const lineUsd = opts.lineUsd ?? teamDailySpendLineUsd();
  const dayStart = utcDayStart(now);
  const rows = rowsOf<{ user_id: string; usd: string | number }>(
    await db.execute(sql`
      SELECT m.user_id, sum(m.provider_cost_usd) AS usd
      FROM metered_usage_events m
      JOIN users u ON u.id = m.user_id
      WHERE (u.role = 'admin' OR u.is_admin IS TRUE)
        AND m.created_at >= ${dayStart.toISOString()}::timestamptz
      GROUP BY m.user_id
      HAVING sum(m.provider_cost_usd) > ${lineUsd}
      ORDER BY sum(m.provider_cost_usd) DESC`)
  );
  const over = rows.map((r) => ({ userId: r.user_id, usd: Number(Number(r.usd).toFixed(4)) }));
  const day = dayStart.toISOString().slice(0, 10);
  if (!opts.dryRun)
    for (const o of over)
      opts.log?.error({ userId: o.userId, usd: o.usd, lineUsd, day }, "moe.team.daily_spend_over");
  return { lineUsd, day, over };
}
