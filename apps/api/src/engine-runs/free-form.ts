// Free-form mode as an engine run (slice 1B): the job builds one section brief from the chosen
// plan (free-form/brief.ts), asks the research-loop service to write it (services/research-loop,
// POST /section), and runFreeFormSection grades every number and tells the run's sink -- the same
// DbSink, events and row the template engine uses, so the live view and the budget see one kind of
// run. execute.ts calls runFreeFormRun when the row's mode is "free-form".
//
// The loop is reached at RESEARCH_LOOP_URL. On Cloud Run (the engine job) every call carries a
// Google-signed ID token for the service's own URL, from the metadata server: the service is
// deployed --no-allow-unauthenticated and the job's service account holds run.invoker on it
// (deploy/RESEARCH-LOOP-DEPLOY-NOTES.md). Locally the URL is plain HTTP with no token.
//
// Spend: the loop reports what its model host charged (or its model tokens) and Exa's own cost;
// section.ts records them as one call on the sink (loopUsd), so the row's spent_usd, the header
// and the monthly budget all include it. A call that fails after the service may have spent (a 5xx, a timeout, a
// dropped connection) is charged FAILED_SECTION_USD, never nothing -- the service cannot report
// what it spent on a request it did not finish.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventLog } from "../probe0/outputs.js";
import { loadPlanById, loadRegistryById } from "../probe0/plan.js";
import type { RunSink } from "../probe0/sink.js";
import type { CallLogEntry } from "../probe0/types.js";
import { sectionRequestFromPlan } from "../free-form/brief.js";
import type { PageText } from "../free-form/reread.js";
import { CAP_PER_RUN_USD } from "./budget.js";
import {
  httpLoopClient,
  isColdStartBusy,
  LoopHttpError,
  loopUsd,
  runFreeFormSection,
  type FreeFormSectionResult,
  type LoopClient,
  type SectionRequest,
} from "../free-form/section.js";

export type EngineMode = "template" | "free-form";

/** What a free-form section costs: the two recorded runs came to about 10¢ and 12¢ (fixtures/
 *  README.md "Measurement"); high allows a longer planning call and a longer section. */
export const FREE_FORM_ESTIMATE_USD = { lowUsd: 0.08, expectedUsd: 0.12, highUsd: 0.25 } as const;

/** Charged for a loop call that failed after the service may have spent (see header). */
export const FAILED_SECTION_USD = 0.15;

/** The service's Cloud Run request timeout is 300 s (deploy/cloudbuild.yaml); the job waits a
 *  little longer so the service's own 504 (SECTION_TIMEOUT_S=280) arrives first. */
const LOOP_TIMEOUT_MS = 310_000;

const METADATA_IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** The run row's mode, from its `estimate` JSON (where POST /admin/engine-runs records it). Rows
 *  from before free-form existed carry the template estimate, so anything else is "template". */
export function engineModeOf(estimate: unknown): EngineMode {
  return estimate && typeof estimate === "object" && "mode" in estimate
    ? (estimate as { mode?: unknown }).mode === "free-form"
      ? "free-form"
      : "template"
    : "template";
}

/** On Cloud Run (a job sets CLOUD_RUN_JOB, a service K_SERVICE) a Google-signed ID token for the
 *  loop's URL, from the metadata server; locally nothing. */
export async function loopAuthHeaders(
  baseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, string>> {
  if (!env.CLOUD_RUN_JOB && !env.K_SERVICE) return {};
  const audience = new URL(baseUrl).origin;
  let res: Response;
  try {
    res = await fetchImpl(`${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new LoopAuthError(err instanceof Error ? err.message : String(err));
  }
  if (!res.ok) throw new LoopAuthError(`metadata server HTTP ${res.status}`);
  return { Authorization: `Bearer ${(await res.text()).trim()}` };
}

export class LoopAuthError extends Error {
  constructor(message: string) {
    super(`research loop: no ID token (${message})`);
    this.name = "LoopAuthError";
  }
}

/** The loop at RESEARCH_LOOP_URL, signing each call on Cloud Run; null when the URL is not set.
 *  cancelSection signs and sends the same way -- POST /section/{id}/cancel is on the same private
 *  service, so it needs the same Google ID token as /section (see the module docstring). */
export function researchLoopFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): LoopClient | null {
  const baseUrl = env.RESEARCH_LOOP_URL?.trim();
  if (!baseUrl) return null;
  const client = async () =>
    httpLoopClient(baseUrl, {
      fetch: fetchImpl,
      timeoutMs: LOOP_TIMEOUT_MS,
      headers: await loopAuthHeaders(baseUrl, env, fetchImpl),
    });
  return {
    async writeSection(req, opts) {
      return (await client()).writeSection(req, opts);
    },
    async cancelSection(requestId, opts) {
      return (await client()).cancelSection!(requestId, opts);
    },
  };
}

/** The free-form job's refusals, in the order runLiveRefusalChecks keeps: cap within the per-run
 *  cap (budget.ts CAP_PER_RUN_USD), the loop configured, not under vitest. The model and Exa keys
 *  live on the service. */
export function runFreeFormRefusalChecks(capUsd: number, env: NodeJS.ProcessEnv = process.env) {
  if (!Number.isFinite(capUsd) || capUsd > CAP_PER_RUN_USD) {
    throw new Error(
      `free-form refused: cap ${capUsd} is above the hard cap of $${CAP_PER_RUN_USD}`
    );
  }
  if (!env.RESEARCH_LOOP_URL?.trim()) {
    throw new Error("free-form refused: RESEARCH_LOOP_URL is not set");
  }
  if (env.VITEST) {
    throw new Error("free-form refused: process.env.VITEST is set (a test never spends money)");
  }
}

/** Why the loop call failed, as a stop reason (apps/web/lib/engine-runs.ts words it), the
 *  service's own detail when it gave one, and whether the call may have spent. */
export type LoopFailure = { reason: string; error: string | null; mayHaveSpent: boolean };

function serviceDetail(body: string): string | null {
  let detail: unknown = body;
  try {
    detail = (JSON.parse(body) as { detail?: unknown }).detail ?? body;
  } catch {
    // Not JSON: the body as it came.
  }
  const text = (typeof detail === "string" ? detail : JSON.stringify(detail)).trim();
  // An HTML page is Cloud Run's own error page (a 504 at its request timeout, say), not the loop's.
  if (!text || text.startsWith("<")) return null;
  return `The research service said: ${text.slice(0, 300)}`;
}

export function loopFailure(err: unknown): LoopFailure {
  if (err instanceof LoopAuthError) {
    return { reason: "research_auth", error: err.message, mayHaveSpent: false };
  }
  if (err instanceof LoopHttpError) {
    const detail = serviceDetail(err.body);
    if (err.status === 401 || err.status === 403)
      return { reason: "research_refused", error: detail, mayHaveSpent: false };
    // httpLoopClient already retried this (with backoff) before giving up: a burst of sections
    // outran how fast Cloud Run could start instances for them, not the service itself being down
    // (report-run.ts must not count this section toward st.serviceDown -- other sections' own
    // calls are unaffected and should keep starting). The call never reached the container, so it
    // never spent anything either.
    if (isColdStartBusy(err.status, err.body))
      return {
        reason: "research_busy",
        error: "Resume will try it again.",
        mayHaveSpent: false,
      };
    if (err.status === 503)
      return { reason: "research_not_ready", error: detail, mayHaveSpent: false };
    if (err.status === 504)
      return { reason: "research_timeout", error: detail, mayHaveSpent: true };
    return { reason: "research_failed", error: detail, mayHaveSpent: err.status >= 500 };
  }
  // A timeout on our side, a refused or dropped connection: the service did not answer. Whether it
  // spent is unknown, so it is charged (fail-safe for the budget).
  return { reason: "research_no_answer", error: null, mayHaveSpent: true };
}

/** results.json for a free-form run: the section as written and graded, and one row per number so
 *  the run list's counts (routes/admin/engine-runs.ts countsFromResults) read it like any run. */
export type FreeFormResults = {
  planId: string;
  mode: "free-form";
  request: SectionRequest;
  sections: {
    sectionId: string;
    title: string;
    markdown: string;
    sources: { url: string; title?: string }[];
    summary: FreeFormSectionResult["summary"];
    /** The figures the section asked for and the sources did not give: counted, not written. */
    notFound: string[];
    usd: number;
  }[];
  fields: { id: string; final: "confirmed" | "amber"; written: string; doubts: string[] }[];
};

type FreeFormRunInput = {
  planId: string;
  sink: RunSink;
  loop: LoopClient;
  runDir: string;
  mode?: "dry" | "live";
  now?: () => number;
};

export type FreeFormOutcome<R = FreeFormResults> = {
  stoppedReason: string | null;
  error?: string;
  results: R | null;
};

/** What came of one section through the loop and the grader. Never a throw for a service failure. */
export type SectionAttempt =
  | { outcome: "written"; result: FreeFormSectionResult }
  /** The loop answered (and was paid for); grading it failed: an internal fault, not the service's. */
  | { outcome: "fault"; error: string; usd: number }
  /** The loop call failed; `usd` is what was charged for it (FAILED_SECTION_USD, or 0). */
  | { outcome: "failed"; failure: LoopFailure; usd: number };

/** One section through the loop and the grader, with the pages that section's loop call read. An
 *  answered call is charged on the sink by runFreeFormSection; a call that failed after the service
 *  may have spent is charged FAILED_SECTION_USD here. */
export async function attemptSection(input: {
  sectionId: string;
  request: SectionRequest;
  loop: LoopClient;
  sink: RunSink;
  runDir: string;
  /** The loop's reply (with its pages) is kept in the run folder under this name: the replay corpus. */
  responseFile: string;
  mode: "dry" | "live";
  now: () => number;
  signal?: AbortSignal;
  /** This call's own id, sent as the request's request_id so a report's Stop can cancel it on the
   *  service by that id (report-run.ts cancelInFlight). Absent for a lone-section run. */
  requestId?: string;
}): Promise<SectionAttempt> {
  const { sectionId, request, sink, runDir, responseFile, mode, now } = input;

  // The loop sends back every page it read; the re-read grades against that same text, so no page
  // is fetched twice.
  const pages = new Map<string, PageText>();
  let answeredUsd: number | null = null;
  const loop: LoopClient = {
    async writeSection(req, opts) {
      const res = await input.loop.writeSection(
        input.requestId ? { ...req, request_id: input.requestId } : req,
        opts
      );
      answeredUsd = loopUsd(res);
      for (const p of res.pages ?? []) {
        pages.set(p.url, {
          url: p.url,
          ...(p.title ? { title: p.title } : {}),
          text: p.text,
          publishedDate: p.published_date ?? null,
        });
      }
      writeFileSync(join(runDir, responseFile), JSON.stringify(res));
      return res;
    },
  };

  const startedAt = new Date(now()).toISOString();
  try {
    const result = await runFreeFormSection(
      { sectionId, request },
      {
        loop,
        readPages: async (urls) => new Map(urls.map((u) => [u, pages.get(u) ?? null])),
        sink,
        now,
        mode,
        ...(input.signal ? { signal: input.signal } : {}),
      }
    );
    return { outcome: "written", result };
  } catch (err) {
    if (answeredUsd !== null) {
      return {
        outcome: "fault",
        error: err instanceof Error ? err.message : String(err),
        usd: answeredUsd,
      };
    }
    const failure = loopFailure(err);
    if (failure.mayHaveSpent) sink.call(failedCall(sectionId, mode, startedAt, now, failure));
    return { outcome: "failed", failure, usd: failure.mayHaveSpent ? FAILED_SECTION_USD : 0 };
  }
}

/** A written section as results.json carries it. */
export function sectionResult(
  sectionId: string,
  title: string,
  result: FreeFormSectionResult
): FreeFormResults["sections"][number] {
  return {
    sectionId,
    title,
    markdown: result.markdown,
    sources: result.sources.map((s) => ({ url: s.url, ...(s.title ? { title: s.title } : {}) })),
    summary: result.summary,
    notFound: result.notFound,
    usd: result.usd,
  };
}

/** One row per graded number, `<sectionId>:<id>`, so the run list's counts read it like any run. */
export function resultFields(
  sectionId: string,
  result: FreeFormSectionResult
): FreeFormResults["fields"] {
  return result.graded.map((g) => ({
    id: `${sectionId}:${g.id}`,
    final: g.state === "found" ? "confirmed" : "amber",
    written: g.written,
    doubts: g.doubts,
  }));
}

/** One free-form section for a plan, end to end, never throwing for a service failure: that is a
 *  stopped run with its reason. Ends with the same `done` event the template engine logs. */
export async function runFreeFormRun(input: FreeFormRunInput): Promise<FreeFormOutcome> {
  const { planId, sink, runDir, mode = "live" } = input;
  const now = input.now ?? Date.now;
  const events = new EventLog(null, now, (e) => sink.event(e));
  const finish = (
    stoppedReason: string | null,
    error: string | null,
    results: FreeFormResults | null
  ): FreeFormOutcome => {
    events.log("done", { stoppedReason, ...(error ? { error } : {}) });
    return { stoppedReason, ...(error ? { error } : {}), results };
  };

  const stop = sink.shouldStop();
  if (stop) return finish(stop, null, null);

  const plan = loadPlanById(planId);
  const request = sectionRequestFromPlan(plan, loadRegistryById(planId));
  const sectionId = plan.section;

  const attempt = await attemptSection({
    sectionId,
    request,
    loop: input.loop,
    sink,
    runDir,
    responseFile: "section-response.json",
    mode,
    now,
  });
  // A grading fault is run.ts's own "error" marker (execute.ts maps it to "failed").
  if (attempt.outcome === "fault") return finish("error", attempt.error, null);
  if (attempt.outcome === "failed") {
    return finish(attempt.failure.reason, attempt.failure.error, null);
  }

  const results: FreeFormResults = {
    planId,
    mode: "free-form",
    request,
    sections: [sectionResult(sectionId, request.section_title, attempt.result)],
    fields: resultFields(sectionId, attempt.result),
  };
  writeFileSync(join(runDir, "results.json"), JSON.stringify(results, null, 2));
  return finish(null, null, results);
}

function failedCall(
  sectionId: string,
  mode: "dry" | "live",
  startedAt: string,
  now: () => number,
  failure: LoopFailure
): CallLogEntry {
  return {
    callId: `${sectionId}:loop`,
    seq: 0,
    mode,
    stage: "free_form_section",
    kind: "model",
    host: "research-loop",
    startedAt,
    ms: Math.max(0, now() - Date.parse(startedAt)),
    usd: FAILED_SECTION_USD,
    usdSource: "reserve",
    attempts: 1,
    error: failure.reason,
    reservedUsd: FAILED_SECTION_USD,
  };
}
