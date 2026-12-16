// Starts one Cloud Run Job execution for a queued engine_runs row (STAGING-LIVE-RUNS-SCOPE
// 2026-09-25 §2.5, §3 Round 2). POST /admin/engine-runs (routes/admin/engine-runs.ts) awaits this
// right after inserting the queued row.
//
// The job itself (job.ts) claims the oldest queued row on its own (FOR UPDATE SKIP LOCKED) --
// nothing here tells it which row to run, so launchEngineRun's own failure never strands a run:
// the row just sits queued until either a hand-started job claims it, or the reaper marks it
// "failed: job did not start" after QUEUED_STALE_MS (reap.ts, 5 min).
//
// ENGINE_RUNS_JOB names the Cloud Run Job (deploy/cloudbuild.yaml's deploy-engine-job step, e.g.
// "blitz-v3-engine-job-preview"). Empty locally and on any environment that hasn't opted in --
// launchEngineRun then does nothing, exactly as job.ts's own header describes ("run this file by
// hand... for local testing").
import { GoogleAuth } from "google-auth-library";

const GCP_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
// Same region the API deploys to (deploy/cloudbuild.yaml's `_REGION`) -- hardcoded like
// routes/admin/devops.ts's own `schedulerRegion` rather than a new env var, since §2.4 has the
// job always deploying alongside the API, in the same region.
const REGION = "asia-south1";
const DEFAULT_TIMEOUT_MS = 10_000;

let cachedAuth: GoogleAuth | null = null;
function gcpAuth(): GoogleAuth {
  cachedAuth ??= new GoogleAuth({ scopes: [GCP_SCOPE] });
  return cachedAuth;
}

export type GcpTokenFn = () => Promise<string | null | undefined>;
export type FetchImpl = typeof fetch;

export type LaunchEngineRunDeps = {
  fetchImpl?: FetchImpl;
  gcpToken?: GcpTokenFn;
  env?: NodeJS.ProcessEnv;
};

/**
 * Starts a Cloud Run Job execution via the Cloud Run Admin API (`jobs/<name>:run`). A no-op when
 * `ENGINE_RUNS_JOB` is empty -- never throws for "not configured", since that is the expected
 * local/off shape, not a failure. Any other failure (no GCP token, a bad job name, the API
 * rejecting the call) throws; the caller (the POST route) treats that as best-effort and logs it
 * rather than failing the Go, per this file's header.
 */
export async function launchEngineRun(
  runId: string,
  deps: LaunchEngineRunDeps = {}
): Promise<void> {
  const env = deps.env ?? process.env;
  const job = env.ENGINE_RUNS_JOB?.trim();
  if (!job) return; // local / not opted in -- the row waits for a job started by hand.

  const project = env.GCP_PROJECT_ID;
  if (!project) throw new Error(`launchEngineRun: GCP_PROJECT_ID is not set (run ${runId})`);

  const fetchImpl = deps.fetchImpl ?? fetch;
  const tokenFn = deps.gcpToken ?? (() => gcpAuth().getAccessToken());
  const token = await tokenFn();
  if (!token) throw new Error(`launchEngineRun: no GCP access token (run ${runId})`);

  const url = `https://run.googleapis.com/v2/projects/${project}/locations/${REGION}/jobs/${job}:run`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      // No body needed -- job.ts's own claim query picks the oldest queued row regardless of
      // which execution runs it, so this call is purely "start one execution now".
      body: "{}",
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `launchEngineRun: run ${runId} job start failed with ${res.status}: ${text.slice(0, 300)}`
      );
    }
  } finally {
    clearTimeout(timer);
  }
}
