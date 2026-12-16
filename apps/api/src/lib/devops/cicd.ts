/**
 * DevOps tile — live CI/CD collection.
 *
 * Read-only fan-out to the platform's build/deploy/ops surfaces, for the
 * admin "DevOps" tile's CI/CD section:
 *   - Cloud Build: recent builds (the deploy pipeline).
 *   - Cloud Scheduler: the daily hard-delete-sweep job (state + last run).
 *   - GitHub Actions: recent CI workflow runs (private repo → needs a token).
 *
 * (Cloud Run revision is already self-reported by the route via K_REVISION,
 * so it's not duplicated here.)
 *
 * Auth: GCP calls use the API service account's ADC token (the SA was
 * granted cloudbuild.builds.viewer + cloudscheduler.viewer). GitHub uses a
 * read-only token from Secret Manager (GITHUB_READ_TOKEN). Every source is
 * independently guarded + time-bounded, so one slow/denied source degrades
 * to `{ ok: false, error }` rather than failing the whole tile. Token +
 * fetch are injectable so the mapping logic is unit-tested offline.
 */

import { GoogleAuth } from "google-auth-library";

const GCP_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const DEFAULT_TIMEOUT_MS = 6000;

let cachedAuth: GoogleAuth | null = null;
function gcpAuth(): GoogleAuth {
  cachedAuth ??= new GoogleAuth({ scopes: [GCP_SCOPE] });
  return cachedAuth;
}

export type GcpTokenFn = () => Promise<string | null | undefined>;
export type FetchImpl = typeof fetch;

export interface CicdDeps {
  fetchImpl?: FetchImpl;
  gcpToken?: GcpTokenFn;
}

export interface CicdConfig {
  project: string;
  schedulerRegion: string;
  schedulerJobId: string;
  githubRepo: string;
  githubToken?: string | null;
  timeoutMs?: number;
}

export interface SourceResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface BuildSummary {
  id: string;
  status: string;
  sha: string | null;
  createTime: string | null;
}
export interface SchedulerSummary {
  state: string | null;
  schedule: string | null;
  lastAttemptTime: string | null;
  nextScheduleTime: string | null;
}
export interface GithubRunSummary {
  title: string;
  status: string;
  conclusion: string | null;
  branch: string | null;
  event: string | null;
  createdAt: string | null;
}

export interface CicdReport {
  available: true;
  cloudBuild: SourceResult<BuildSummary[]>;
  scheduler: SourceResult<SchedulerSummary>;
  github: SourceResult<GithubRunSummary[]>;
}

async function timedFetchJson(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function guard<T>(fn: () => Promise<T>): Promise<SourceResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "error" };
  }
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * Collect the live CI/CD snapshot. Each source is guarded — the returned
 * report always has `available: true` with per-source ok/error, so the
 * page can render whatever succeeded.
 */
export async function collectCicd(config: CicdConfig, deps: CicdDeps = {}): Promise<CicdReport> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const tokenFn = deps.gcpToken ?? (() => gcpAuth().getAccessToken());
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Fetch one GCP access token, reused across the GCP calls.
  const gcpBearer = guard(async () => {
    const t = await tokenFn();
    if (!t) throw new Error("no_gcp_token");
    return t;
  });

  const cloudBuild = guard<BuildSummary[]>(async () => {
    const tok = await gcpBearer;
    if (!tok.ok || !tok.data) throw new Error(tok.error ?? "no_gcp_token");
    const json = (await timedFetchJson(
      fetchImpl,
      `https://cloudbuild.googleapis.com/v1/projects/${config.project}/builds?pageSize=5`,
      { headers: { Authorization: `Bearer ${tok.data}` } },
      timeoutMs
    )) as { builds?: unknown };
    return asArray(json.builds).map((b) => {
      const build = b as {
        id?: unknown;
        status?: unknown;
        createTime?: unknown;
        substitutions?: Record<string, unknown>;
      };
      const subs = build.substitutions ?? {};
      return {
        id: str(build.id) ?? "",
        status: str(build.status) ?? "UNKNOWN",
        sha: str(subs.SHORT_SHA) ?? str(subs.COMMIT_SHA) ?? null,
        createTime: str(build.createTime),
      };
    });
  });

  const scheduler = guard<SchedulerSummary>(async () => {
    const tok = await gcpBearer;
    if (!tok.ok || !tok.data) throw new Error(tok.error ?? "no_gcp_token");
    const job = (await timedFetchJson(
      fetchImpl,
      `https://cloudscheduler.googleapis.com/v1/projects/${config.project}/locations/${config.schedulerRegion}/jobs/${config.schedulerJobId}`,
      { headers: { Authorization: `Bearer ${tok.data}` } },
      timeoutMs
    )) as {
      state?: unknown;
      schedule?: unknown;
      lastAttemptTime?: unknown;
      scheduleTime?: unknown;
    };
    return {
      state: str(job.state),
      schedule: str(job.schedule),
      lastAttemptTime: str(job.lastAttemptTime),
      nextScheduleTime: str(job.scheduleTime),
    };
  });

  const github = guard<GithubRunSummary[]>(async () => {
    if (!config.githubToken) throw new Error("not_configured");
    const json = (await timedFetchJson(
      fetchImpl,
      `https://api.github.com/repos/${config.githubRepo}/actions/runs?per_page=5`,
      {
        headers: {
          Authorization: `Bearer ${config.githubToken}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "blitz-v3-admin-devops",
        },
      },
      timeoutMs
    )) as { workflow_runs?: unknown };
    return asArray(json.workflow_runs).map((r) => {
      const run = r as {
        display_title?: unknown;
        name?: unknown;
        status?: unknown;
        conclusion?: unknown;
        head_branch?: unknown;
        event?: unknown;
        created_at?: unknown;
      };
      return {
        title: str(run.display_title) ?? str(run.name) ?? "",
        status: str(run.status) ?? "unknown",
        conclusion: str(run.conclusion),
        branch: str(run.head_branch),
        event: str(run.event),
        createdAt: str(run.created_at),
      };
    });
  });

  const [cloudBuildR, schedulerR, githubR] = await Promise.all([cloudBuild, scheduler, github]);
  return { available: true, cloudBuild: cloudBuildR, scheduler: schedulerR, github: githubR };
}
