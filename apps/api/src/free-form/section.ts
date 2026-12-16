// Free-form mode, one section end to end (slice 1A): ask the research loop to write the section
// (services/research-loop, GPT-Researcher behind POST /section), extract every number, re-read
// every cited page, grade each number, and tell a watcher -- through the same RunSink seam the
// engine job already uses (probe0/sink.ts) -- in the events its live view already folds:
//
//   section_requested  { sectionId, title }
//   (a paid call)      sink.call(): one CallLogEntry for the loop, priced by loopUsd
//   section_written    SectionWrittenDetail: the markdown with its citations, every number by id+span
//   read_done / read_failed  { url, sectionId } one per cited page (foldRun counts read_done)
//   value_settled      ValueSettledDetail, stage "final": "confirmed" (found) / "amber" (check this)
//   section_graded     { sectionId, numbers, found, checkThis, reasons, notFound }
//
// Between the loop's reply and section_written, not-found.ts cuts what the sources did not give
// (the writer's "### Not found" list, and any "Not given" row or sentence): it is not written,
// graded or shown, only counted (notFound). The events and the result carry the section without it.
//
// Nothing here is wired into the engine job yet (engine-runs/execute.ts): slice 1A is the loop,
// the grader and this seam, tested against recorded fixtures.
import { costUsd, MODELS, type ModelInfo } from "../moe-next/models.js";
import { EventLog } from "../probe0/outputs.js";
import type { RunSink, SectionWrittenDetail, ValueSettledDetail } from "../probe0/sink.js";
import type { CallLogEntry } from "../probe0/types.js";
import { extractNumbers, type LoopSource } from "./extract.js";
import { gradeNumbers, summarise, type GradeSummary, type GradedNumber } from "./grade.js";
import { cutNotFound } from "./not-found.js";
import type { PageText } from "./reread.js";

/** POST /section's body (services/research-loop/app.py SectionRequest). */
export type SectionRequest = {
  brief: string;
  section_title: string;
  section_spec: { covers: string; tables_wanted?: string[]; must_include?: string[] };
  report_title: string;
  region?: string;
  period?: string;
  currency?: string;
  max_words?: number;
  /** Ask the loop to send back every page text it read (`pages`), for the re-read. */
  include_pages?: boolean;
  /** This call's own id (report-run.ts: `<reportId>:<sectionId>:<attempt>`), so a later
   *  POST /section/{request_id}/cancel can find and cancel it on the service (Stop must reach the
   *  research service, not just the job's own HTTP call -- Cloud Run doesn't pass a client
   *  hang-up through to the container). Absent for a lone-section run, which has no Stop of its
   *  own to reach the service with. */
  request_id?: string;
};

/** One page the loop read, as Exa returned it (only with `include_pages`). */
export type LoopPage = {
  url: string;
  title?: string | null;
  text: string;
  published_date?: string | null;
};

/** POST /section's reply. `usage` is per model (the loop calls a fast and a smart model). */
export type SectionResponse = {
  markdown: string;
  sources: LoopSource[];
  model: string;
  tokens_in: number;
  tokens_out: number;
  elapsed_ms: number;
  usage?: { model: string; tokens_in: number; tokens_out: number; calls?: number }[];
  /** What the model calls cost as the model host charged them (OpenRouter's usage.cost, summed);
   *  null when a call came back without one. */
  model_usd?: number | null;
  search_calls?: number;
  /** What the search provider itself reported spending, when it reports it. */
  search_usd?: number | null;
  pages?: LoopPage[];
};

/** Exa's price per search (probe0/cost-model.ts EXA_SEARCH_USD), charged per search only when the
 *  loop could not report Exa's own cost -- so a run's spend is never quietly short. Exported for
 *  cancelSection below, which prices a cancelled section's searches the same way. */
export const EXA_SEARCH_USD = 0.007;

/** What a section had spent when it was cancelled, in the loop's own words (model_usd/search_usd/
 *  search_calls, POST /section/{id}/cancel's reply) -- null exactly where the reply's own fields
 *  are null: not known yet, never guessed. */
export type CancelResult = { usd: number | null };

/** `signal` aborts the call (a whole report's Stop, engine-runs/report-run.ts); the service cancels
 *  the section when its caller hangs up (services/research-loop app.py until_caller_gone) -- but
 *  that hang-up detection does not reach the service through Cloud Run, which is why `cancelSection`
 *  exists: a second, short call that cancels the service's own asyncio task for a section sent with
 *  a `request_id`, whatever becomes of the original writeSection call. Optional: a LoopClient with
 *  no Stop to serve (a lone-section run) need not implement it, and a report run tolerates it being
 *  absent or failing (report-run.ts cancelInFlight). */
export interface LoopClient {
  writeSection(req: SectionRequest, opts?: { signal?: AbortSignal }): Promise<SectionResponse>;
  cancelSection?(requestId: string, opts?: { signal?: AbortSignal }): Promise<CancelResult>;
}

/** A reply from the loop that was not 2xx: its status and body, so a caller can say what happened. */
export class LoopHttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`research loop: HTTP ${status} ${body}`);
    this.name = "LoopHttpError";
    this.status = status;
    this.body = body;
  }
}

/** POST /section/{id}/cancel's reply (services/research-loop/app.py cancel_section): the same
 *  cost fields the full reply carries, so they price the same way. */
type CancelResponse = {
  model_usd?: number | null;
  search_usd?: number | null;
  search_calls?: number;
};

/** 429 (Cloud Run's own "no available instance": a burst of sections outran how fast it could
 *  start new ones) is always transient -- and so is a 503 that says the same thing, on the Cloud
 *  Run setups that answer it that way instead. Either way the call never reached the container, so
 *  nothing here was asked to do anything, let alone spend. Fixed 2026-09-27: a whole report's first
 *  burst of up to 6 sections, from zero instances, hit this on staging and the section was failed
 *  outright, wrongly counted as the service being down (report-run.ts st.serviceDown), so no more
 *  sections started. */
export function isColdStartBusy(status: number, body: string): boolean {
  return status === 429 || (status === 503 && /no available instance/i.test(body));
}

/** 2, 4, 8, 16 s, each with up to 20% jitter so several sections retrying at once don't all land
 *  on the service in the same instant. Exported so a test can shrink it to milliseconds instead of
 *  tens of seconds. */
export const BUSY_RETRY_BACKOFF_S = [2, 4, 8, 16];
export function defaultRetryDelayMs(attempt: number): number {
  const base = BUSY_RETRY_BACKOFF_S[attempt] ?? BUSY_RETRY_BACKOFF_S.at(-1)!;
  return (base + Math.random() * base * 0.2) * 1000;
}

/** Resolves after `ms`, or rejects the moment `signal` aborts (a request's own timeout, or a
 *  report's Stop) -- so a Stop pressed mid-backoff ends the wait immediately rather than after it. */
function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true }
    );
  });
}

/** The loop over HTTP. A section takes minutes, so the timeout is long by design, not by retry;
 *  cancelSection is the opposite -- Stop needs it to answer in a couple of seconds, never to hang
 *  the whole Stop on a slow or unreachable service (cancelTimeoutMs, default 5 s). A cold-start 429
 *  (isColdStartBusy) is retried, with backoff, up to `busyRetries` times (default 4), inside the
 *  same overall deadline as everything else here -- so retrying it never lets a section run any
 *  longer than one that succeeded first try was already allowed to. */
export function httpLoopClient(
  baseUrl: string,
  opts: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    cancelTimeoutMs?: number;
    headers?: Record<string, string>;
    busyRetries?: number;
    retryDelayMs?: (attempt: number) => number;
  } = {}
): LoopClient {
  const f = opts.fetch ?? fetch;
  const base = baseUrl.replace(/\/$/, "");
  const busyRetries = opts.busyRetries ?? 4;
  const retryDelayMs = opts.retryDelayMs ?? defaultRetryDelayMs;
  return {
    async writeSection(req, call) {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15 * 60_000);
      const signal = call?.signal ? AbortSignal.any([timeout, call.signal]) : timeout;
      for (let attempt = 0; ; attempt++) {
        const res = await f(`${base}/section`, {
          method: "POST",
          headers: { "content-type": "application/json", ...opts.headers },
          body: JSON.stringify(req),
          signal,
        });
        if (res.ok) return (await res.json()) as SectionResponse;
        const body = await res.text();
        if (attempt >= busyRetries || !isColdStartBusy(res.status, body)) {
          throw new LoopHttpError(res.status, body);
        }
        await abortableSleep(retryDelayMs(attempt), signal);
      }
    },
    async cancelSection(requestId, call) {
      const timeout = AbortSignal.timeout(opts.cancelTimeoutMs ?? 5_000);
      const res = await f(`${base}/section/${encodeURIComponent(requestId)}/cancel`, {
        method: "POST",
        headers: opts.headers,
        signal: call?.signal ? AbortSignal.any([timeout, call.signal]) : timeout,
      });
      if (!res.ok) throw new LoopHttpError(res.status, await res.text());
      const body = (await res.json()) as CancelResponse;
      // model_usd null: an answered call came back with no cost, so the total isn't known either
      // (the same rule loopUsd follows for a full reply) -- reported as null, never guessed.
      if (typeof body.model_usd !== "number") return { usd: null };
      const searchUsd =
        typeof body.search_usd === "number"
          ? body.search_usd
          : (body.search_calls ?? 0) * EXA_SEARCH_USD;
      return { usd: body.model_usd + searchUsd };
    },
  };
}

/** Reads a batch of pages; a page that cannot be read maps to null (never throws per page). */
export type ReadPages = (urls: string[]) => Promise<Map<string, PageText | null>>;

export type FreeFormDeps = {
  loop: LoopClient;
  readPages: ReadPages;
  sink?: RunSink;
  now?: () => number;
  mode?: "dry" | "live";
  /** Aborts the loop call (see LoopClient). */
  signal?: AbortSignal;
};

export type FreeFormSectionResult = {
  sectionId: string;
  markdown: string;
  sources: LoopSource[];
  graded: GradedNumber[];
  summary: GradeSummary;
  /** The figures the section asked for and the sources did not give (not-found.ts). */
  notFound: string[];
  usd: number;
  elapsedMs: number;
};

/** What the loop's model calls cost -- what the model host charged when the loop reports it
 *  (model_usd), else its tokens at models.ts prices for the host whose id it used -- plus what the
 *  search provider reported (or, when it reported nothing, its searches at Exa's price). With no
 *  model_usd, an unknown model id costs nothing here -- and says so by being absent from
 *  models.ts, which the fixture test pins. */
export function loopUsd(res: SectionResponse): number {
  let usd = res.search_usd ?? (res.search_calls ?? 0) * EXA_SEARCH_USD;
  if (typeof res.model_usd === "number") return usd + res.model_usd;
  const usage = res.usage?.length
    ? res.usage
    : [{ model: res.model, tokens_in: res.tokens_in, tokens_out: res.tokens_out }];
  for (const u of usage) {
    const id = u.model.replace(/^[a-z_]+:/, ""); // "together:deepseek-ai/..." -> "deepseek-ai/..."
    const host = (Object.values(MODELS) as ModelInfo[])
      .flatMap((m) => Object.values(m.hosts))
      .find((h) => h.id === id);
    if (host) usd += costUsd(host.price, u.tokens_in, 0, u.tokens_out);
  }
  return usd;
}

/** True when every model the loop used has a price in models.ts. */
export function loopModelsPriced(res: SectionResponse): boolean {
  const ids = (res.usage?.length ? res.usage.map((u) => u.model) : [res.model]).map((m) =>
    m.replace(/^[a-z_]+:/, "")
  );
  const known = (Object.values(MODELS) as ModelInfo[]).flatMap((m) =>
    Object.values(m.hosts).map((h) => h.id)
  );
  return ids.every((id) => known.includes(id));
}

export async function runFreeFormSection(
  input: { sectionId: string; request: SectionRequest },
  deps: FreeFormDeps
): Promise<FreeFormSectionResult> {
  const now = deps.now ?? Date.now;
  const sink = deps.sink;
  const events = new EventLog(null, now, sink ? (e) => sink.event(e) : undefined);
  const { sectionId, request } = input;
  const t0 = now();
  events.log("section_requested", { sectionId, title: request.section_title });

  const startedAt = new Date().toISOString();
  const res = await deps.loop.writeSection(
    request,
    deps.signal ? { signal: deps.signal } : undefined
  );
  const usd = loopUsd(res);
  if (sink) {
    const call: CallLogEntry = {
      callId: `${sectionId}:loop`,
      seq: 0,
      mode: deps.mode ?? "live",
      stage: "free_form_section",
      kind: "model",
      host: "research-loop",
      model: res.model,
      startedAt,
      ms: res.elapsed_ms,
      inTok: res.tokens_in,
      outTok: res.tokens_out,
      usd,
      usdSource: typeof res.model_usd === "number" ? "loop_reported" : "tokens_x_models.ts",
      attempts: 1,
      reservedUsd: 0,
    };
    sink.call(call);
  }

  // What the sources did not give is counted, not written: cut before anything reads the section.
  const { markdown, notFound } = cutNotFound(res.markdown);
  const numbers = extractNumbers(markdown, res.sources);
  const fieldId = (id: string) => `${sectionId}:${id}`;
  const written: SectionWrittenDetail = {
    sectionId,
    title: request.section_title,
    markdown,
    sources: res.sources.map((s) => ({ url: s.url, ...(s.title ? { title: s.title } : {}) })),
    numbers: numbers.map((n) => ({
      fieldId: fieldId(n.id),
      start: n.start,
      end: n.end,
      written: n.written,
    })),
    model: res.model,
    tokensIn: res.tokens_in,
    tokensOut: res.tokens_out,
    elapsedMs: res.elapsed_ms,
    ...(typeof res.search_calls === "number" ? { searches: res.search_calls } : {}),
  };
  events.log("section_written", written);

  // Every page any number cites, plus the section's other sources (a number missing from its
  // cited page may sit on another -- grade.ts says so rather than dropping it).
  const urls = [
    ...new Set([
      ...numbers.flatMap((n) => n.citations.map((c) => c.url)),
      ...res.sources.map((s) => s.url),
    ]),
  ];
  const pages = urls.length ? await deps.readPages(urls) : new Map<string, PageText | null>();
  for (const url of urls) {
    if (pages.get(url)) events.log("read_done", { url, sectionId });
    else events.log("read_failed", { url, sectionId });
  }

  const graded = gradeNumbers(numbers, pages, res.sources);
  for (const g of graded) {
    const detail: ValueSettledDetail = {
      fieldId: fieldId(g.id),
      stage: "final",
      outcome: g.state === "found" ? "confirmed" : "amber",
      value: g.value,
      ...(g.unit ? { unit: g.unit } : {}),
      ...(g.currency ? { currency: g.currency } : {}),
      ...(g.sourceValueText ? { sourceValueText: g.sourceValueText } : {}),
      ...(g.passage ? { passage: g.passage } : {}),
      ...(g.source ? { source: g.source } : {}),
      ...(g.doubts.length ? { doubts: g.doubts } : {}),
    };
    events.log("value_settled", {
      ...detail,
      sectionId,
      written: g.written,
      sentence: g.sentence,
      ...(g.period ? { period: g.period } : {}),
    });
  }
  const summary = summarise(graded);
  events.log("section_graded", { sectionId, ...summary, notFound });
  return {
    sectionId,
    markdown,
    sources: res.sources,
    graded,
    summary,
    notFound,
    usd,
    elapsedMs: now() - t0,
  };
}
