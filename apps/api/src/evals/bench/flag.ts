// The Moe bench's feature switch: the /admin/moe/bench routes exist wherever MOE_BENCH === "1", the live-named service
// included. Joshua's decision of 19 Oct 2026 ("Preview on; live bench-only; 90 days") supersedes the old rule that kept
// them off the live service: the routes are admin-only, and on the live service the turn record they read is written
// only for bench workspaces (moe-next/trace.ts moeTraceEnabledFor), so there is nothing of a user's to show. The
// decision covers MOE_BENCH and MOE_TRACE only; ENGINE_RUNS keeps its never-on-live guard.

/** The live API's Cloud Run service name. ENGINE_RUNS never lights up on it (engine-runs/flag.ts); the trace writes there
 *  only for bench workspaces (moe-next/trace.ts moeTraceEnabledFor). This module imports nothing, so both can read it. */
export const LIVE_SERVICE_NAME = "blitz-v3-api-staging";

/** A bench conversation lives in a workspace named "bench ...": the grader refuses anything else, and on the live
 *  service the turn record is written only for these (moe-next/trace.ts moeTraceEnabledFor). */
export const BENCH_WORKSPACE_PREFIX = "bench ";

export function moeBenchEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MOE_BENCH === "1";
}
