// Retention for the Moe bench's turn record: `moe_run_steps` rows older than 90 days are deleted in batches by the daily
// retention sweep (lib/retention-sweep.ts, POST /internal/retention-sweep on Cloud Scheduler). It does not ride on any
// page open. Results (`moe_bench_results`) are never reaped.
import { sql } from "drizzle-orm";
import type { Database } from "../db/index.js";

// 90 days: Joshua's decision of 19 Oct 2026 for the Moe bench ("Preview on; live bench-only; 90 days"); it was 30.
export const TRACE_RETENTION_DAYS = 90;
export const REAP_BATCH = 5_000;

export type ReapLog = { warn(obj: Record<string, unknown>, msg: string): void };

/**
 * Deletes the record's rows older than `TRACE_RETENTION_DAYS` (90), in batches. Returns how many it removed. Errors are logged and
 * swallowed: retention must never break the sweep around it.
 */
export async function reapOldSteps(
  db: Database,
  now: number = Date.now(),
  log?: ReapLog
): Promise<number> {
  const cutoff = new Date(now - TRACE_RETENTION_DAYS * 24 * 60 * 60_000);
  let removed = 0;
  try {
    for (;;) {
      const batch = (await db.execute(sql`
        DELETE FROM moe_run_steps
        WHERE id IN (
          SELECT id FROM moe_run_steps WHERE created_at < ${cutoff.toISOString()}::timestamptz ORDER BY created_at LIMIT ${REAP_BATCH}
        )
        RETURNING id`)) as unknown as unknown[];
      removed += batch.length;
      if (batch.length < REAP_BATCH) break;
    }
  } catch (err) {
    log?.warn({ err, removed }, "moe.trace.reap_failed");
  }
  return removed;
}
