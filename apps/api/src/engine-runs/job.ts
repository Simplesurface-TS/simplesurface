// The engine-runs Cloud Run Job entrypoint (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §1 decision 1,
// §3 Round 1). Deployed as `node dist/engine-runs/job.js` (deploy/cloudbuild.yaml's
// deploy-engine-job step, Round 2). One job execution claims the single oldest queued run — the
// partial unique index on engine_runs (migration 0112) guarantees there is at most one
// queued-or-running row at a time — runs it via execute.ts, and exits. Locally, with no
// ENGINE_RUNS_JOB set, nothing triggers an execution automatically; run this file by hand
// (`tsx src/engine-runs/job.ts`) against a queued row for local testing.
import { pathToFileURL } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { adminDb } from "../db/index.js";
import { engineRuns } from "../db/schema.js";
import { DbSink } from "./db-sink.js";
import { executeEngineRun } from "./execute.js";
import { engineModeOf } from "./free-form.js";

type ClaimedRun = {
  id: string;
  planId: string;
  capUsd: string;
  mode: string | null;
  reportId: string | null;
};

/** Claims the oldest queued run with FOR UPDATE SKIP LOCKED: two overlapping job executions
 *  (shouldn't happen given the partial unique index, but this is cheap insurance) can never both
 *  pick up the same row. Returns null when nothing is queued. */
export async function claimOldestQueuedRun(): Promise<ClaimedRun | null> {
  const rows = await adminDb.execute(sql`
    UPDATE engine_runs
    SET status = 'running', started_at = now(), heartbeat_at = now()
    WHERE id = (
      SELECT id FROM engine_runs
      WHERE status = 'queued'
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, plan_id AS "planId", cap_usd AS "capUsd", estimate->>'mode' AS "mode",
      report_id AS "reportId"
  `);
  const [row] = rows as unknown as ClaimedRun[];
  return row ?? null;
}

export async function main(): Promise<void> {
  const claimed = await claimOldestQueuedRun();
  if (!claimed) {
    console.log("[engine-runs job] nothing queued, exiting");
    return;
  }

  const engine = engineModeOf({ mode: claimed.mode });
  console.log(`[engine-runs job] claimed run ${claimed.id} (plan ${claimed.planId}, ${engine})`);
  const sink = new DbSink(adminDb, claimed.id);
  sink.start();

  // Cloud Run's SIGTERM grace period may be shorter than the pipeline's own stop-check interval
  // (§6 risk 8: "Stop latency" -- up to about 3 minutes for a graceful stop to take effect). This
  // handler does two things: tells the sink to ask the engine to stop at its next check (in case
  // there IS time left), and immediately writes "interrupted" itself as a best-effort marker so
  // the row is never left silently "running" forever if the process is killed before the
  // pipeline's own try/finally (run.ts) gets to write anything. The `status = 'running'` guard
  // means this can never clobber a status executeEngineRun's own completion path already wrote.
  const onSigterm = () => {
    sink.forceStop("interrupted");
    void adminDb
      .update(engineRuns)
      .set({ status: "interrupted", stopReason: "interrupted", finishedAt: new Date() })
      .where(and(eq(engineRuns.id, claimed.id), eq(engineRuns.status, "running")));
  };
  process.once("SIGTERM", onSigterm);

  try {
    await executeEngineRun(adminDb, {
      runId: claimed.id,
      planId: claimed.planId,
      capUsd: Number(claimed.capUsd),
      sink,
      engine,
      reportId: claimed.reportId,
    });
  } finally {
    process.removeListener("SIGTERM", onSigterm);
  }
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      console.error("[engine-runs job] fatal:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
