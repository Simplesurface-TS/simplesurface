// Reaping stale engine runs (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.1, §3 Round 1).
//
// There is no scheduler on staging (§2.1 "No scheduler on staging"), so a run whose job died
// (SIGTERM without a graceful stop, a crash, a redeploy) or that was never claimed by a job at
// all would otherwise sit "running"/"queued" forever and permanently hold the one-active-run
// partial unique index (migration 0112). Reaping happens on demand instead: every read of a run
// (Round 2's GET routes) and every budget check at Go (budget.ts) calls reapStaleRuns() first.
import { eq, inArray } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { engineRuns, type EngineRunRow } from "../db/schema.js";
import { settleOrphanReports } from "./report-settle.js";

/** A "running" run whose heartbeat is older than this is presumed dead (§3 file plan: "a run
 *  whose heartbeat is over 2 min old becomes interrupted"). The db-sink heartbeats every 15s
 *  (db-sink.ts HEARTBEAT_INTERVAL_MS), so 2 minutes is 8 missed beats — well past anything a
 *  transient DB hiccup could cause. */
export const HEARTBEAT_STALE_MS = 2 * 60_000;

/** A "queued" run older than this never got claimed by a job execution (§3: "a run queued for
 *  over 5 min becomes failed, with 'job did not start'"). */
export const QUEUED_STALE_MS = 5 * 60_000;

export type ReapVerdict = { status: "interrupted" | "failed"; reason: string } | null;

/** Pure decision: does this run need reaping right now, and to what status? Never touches the
 *  DB or the clock — `reapStaleRuns()` below is the thin I/O wrapper that acts on this verdict,
 *  so the interesting arithmetic is testable with no Postgres involved. */
export function reapVerdict(
  run: Pick<EngineRunRow, "status" | "heartbeatAt" | "createdAt">,
  nowMs: number
): ReapVerdict {
  if (run.status === "running") {
    const lastBeatMs = (run.heartbeatAt ?? run.createdAt).getTime();
    const staleMs = nowMs - lastBeatMs;
    if (staleMs > HEARTBEAT_STALE_MS) {
      return {
        status: "interrupted",
        reason: `heartbeat stale (${Math.round(staleMs / 1000)}s since last beat)`,
      };
    }
    return null;
  }
  if (run.status === "queued") {
    const ageMs = nowMs - run.createdAt.getTime();
    if (ageMs > QUEUED_STALE_MS) {
      return { status: "failed", reason: "job did not start" };
    }
    return null;
  }
  // Any other status is already terminal — nothing to reap.
  return null;
}

/** Reaps every queued/running run reapVerdict() flags, then settles any saved report whose runs
 *  have all ended without settling it (report-settle.ts: its unfinished sections stopped, the
 *  report incomplete). Returns how many runs it changed. Safe to call as often as needed (GET
 *  routes, budget checks) — with nothing to reap it costs two SELECTs and no writes. */
export async function reapStaleRuns(db: Database, now: () => number = Date.now): Promise<number> {
  const active = await db
    .select({
      id: engineRuns.id,
      status: engineRuns.status,
      heartbeatAt: engineRuns.heartbeatAt,
      createdAt: engineRuns.createdAt,
    })
    .from(engineRuns)
    .where(inArray(engineRuns.status, ["queued", "running"]));

  const nowMs = now();
  let reaped = 0;
  for (const run of active) {
    const verdict = reapVerdict(run, nowMs);
    if (!verdict) continue;
    await db
      .update(engineRuns)
      .set({ status: verdict.status, stopReason: verdict.reason, finishedAt: new Date(nowMs) })
      .where(eq(engineRuns.id, run.id));
    reaped++;
  }
  await settleOrphanReports(db);
  return reaped;
}
