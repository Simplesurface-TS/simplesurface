// Runs one queued engine_runs row end to end (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §3, item 6):
// guards, runPipeline (with the DB sink attached), computeScorecard, then the final row write.
// A free-form row (engine "free-form", slice 1B) runs free-form.ts's runFreeFormRun instead: its
// own guards, one section from the research-loop service, graded, over the same sink; no
// scorecard (there is no answer key for a written section). A free-form row with a report_id
// (slice 2) runs the report's unfinished sections instead (report-run.ts), each saved as it lands.
// job.ts (the Cloud Run Job entrypoint) claims a row and calls this; nothing else should call
// executeEngineRun outside a test.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { engineRuns, type EngineRunStatus } from "../db/schema.js";
import { runLiveRefusalChecks } from "../probe0/guards.js";
import { computeScorecard } from "../probe0/score.js";
import type { RunOutcome } from "../probe0/run.js";
import type { LoopClient } from "../free-form/section.js";
import type { DbSink } from "./db-sink.js";
import {
  researchLoopFromEnv,
  runFreeFormRefusalChecks,
  runFreeFormRun,
  type EngineMode,
} from "./free-form.js";
import { runReportFromDb } from "./report-store.js";
import { uploadRunArtifacts } from "./upload-artifacts.js";

export type ExecuteEngineRunInput = {
  runId: string;
  planId: string;
  capUsd: number;
  sink: DbSink;
  /** "live" (the default, and the only mode job.ts ever passes) runs runLiveRefusalChecks first
   *  -- keys, the $1.50 hard ceiling, the VITEST backstop -- exactly like a real spend. "dry"
   *  skips that (a dry run spends nothing, and a test process always has VITEST set) so the
   *  end-to-end test can drive this function with the dry wire installed. */
  mode?: "dry" | "live";
  /** Which engine runs the row (the row's `estimate.mode`, free-form.ts engineModeOf). */
  engine?: EngineMode;
  /** Free-form only: the research loop (tests pass a fake; the job reads RESEARCH_LOOP_URL). */
  loop?: LoopClient;
  /** Free-form only: the saved report this run writes (engine_runs.report_id): every section of
   *  its outline not yet done (report-run.ts). Null or absent: one section from the plan. */
  reportId?: string | null;
};

/** Maps the engine's own stoppedReason to one of engine_runs.status's terminal values. "error"
 *  is run.ts's own marker for an internal crash it still finished writing outputs for
 *  (RunOutcome.error carries the message) -- that's "failed", not the generic "stopped". A sink
 *  Stop (db-sink.ts shouldStop()) surfaces as exactly "cancelled" or "cannot_record"; a SIGTERM
 *  (job.ts) forces "interrupted". No stoppedReason at all means every stage ran to completion. */
function statusForOutcome(stoppedReason: string | null): EngineRunStatus {
  if (!stoppedReason) return "done";
  if (stoppedReason === "cancelled") return "cancelled";
  if (stoppedReason === "interrupted") return "interrupted";
  if (stoppedReason === "error") return "failed";
  return "stopped";
}

/** Runs the engine for one queued row and writes its final state. An engine failure that
 *  actually throws (rather than resolving with RunOutcome.error, run.ts's own try/finally path)
 *  is caught here and recorded as `status: "failed"` too, guarded so it never clobbers a
 *  terminal status someone else already wrote (the SIGTERM handler in job.ts races the same
 *  row). */
export async function executeEngineRun(db: Database, input: ExecuteEngineRunInput): Promise<void> {
  const { runId, planId, capUsd, sink, mode = "live", engine = "template" } = input;
  const runDir = mkdtempSync(join(tmpdir(), `engine-run-${runId}-`));
  const stillRunning = and(eq(engineRuns.id, runId), eq(engineRuns.status, "running"));

  await db
    .update(engineRuns)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(engineRuns.id, runId));

  try {
    if (engine === "free-form") {
      if (mode === "live") runFreeFormRefusalChecks(capUsd);
      const loop = input.loop ?? researchLoopFromEnv();
      if (!loop) throw new Error("free-form refused: RESEARCH_LOOP_URL is not set");
      const outcome = input.reportId
        ? await runReportFromDb(db, { reportId: input.reportId, sink, loop, runDir, capUsd, mode })
        : await runFreeFormRun({ planId, sink, loop, runDir, mode });
      await db
        .update(engineRuns)
        .set({
          status: statusForOutcome(outcome.stoppedReason),
          stopReason: outcome.stoppedReason ?? null,
          error: outcome.error ?? null,
          spentUsd: sink.spentSoFarUsd.toFixed(4),
          results: outcome.results,
          finishedAt: new Date(),
        })
        .where(stillRunning);
      return;
    }

    if (mode === "live") {
      // Re-checked here, not just at the Go-time budget check (checkBudgetAtGo, Round 2's
      // route): keys, the CLI's own $1.50 hard ceiling, and the VITEST backstop all apply again
      // at the point the engine is actually about to spend money, in a process that may have
      // started seconds or minutes after the check that queued this row.
      runLiveRefusalChecks({ capUsd, allowCapAbove150: false, replay: null });
    }

    const { runPipeline } = await import("../probe0/run.js");
    const outcome: RunOutcome = await runPipeline({ mode, capUsd, runDir, planId, sink });

    const scorecard = computeScorecard(runDir, planId);
    const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as unknown;

    await db
      .update(engineRuns)
      .set({
        status: statusForOutcome(outcome.stoppedReason),
        stopReason: outcome.stoppedReason ?? null,
        error: outcome.error ?? null,
        spentUsd: sink.spentSoFarUsd.toFixed(4),
        results,
        scorecard,
        finishedAt: new Date(),
      })
      .where(stillRunning);
  } catch (err) {
    await db
      .update(engineRuns)
      .set({
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
        spentUsd: sink.spentSoFarUsd.toFixed(4),
        finishedAt: new Date(),
      })
      .where(stillRunning);
  } finally {
    await sink.stop();
    // Round 3 item (a): upload the run folder as the replay corpus before it's removed below.
    // uploadRunArtifacts() never throws -- a failed upload is logged there and skipped here, not
    // fatal to a run whose row already reflects its real, complete outcome either way.
    const artifactsUri = await uploadRunArtifacts(runDir, runId);
    if (artifactsUri) {
      await db.update(engineRuns).set({ artifactsUri }).where(eq(engineRuns.id, runId));
    }
    rmSync(runDir, { recursive: true, force: true });
  }
}
