// A whole report as one free-form engine run (slice 2): every section of an outline (free-form/
// outline.ts) not yet done, at most MAX_SECTIONS_AT_ONCE at a time, each through the same section
// pipeline a single plan uses (free-form.ts attemptSection), each saved to report_sections the
// moment it finishes. Stop aborts the sections in flight and keeps the finished ones; Resume is a
// new run on the same report that runs only what is left (routes/admin/engine-runs.ts).
//
// Stop must reach the research service, not just abort the job's own HTTP call: on Cloud Run, the
// client hang-up behind that abort doesn't reach the service's container, so a section already in
// flight used to run to completion regardless -- spending model and search money for nothing. Each
// section is sent with a request id, and the moment Stop is seen, cancelInFlight below calls the
// service's POST /section/{id}/cancel for every section still in flight, alongside the existing
// abort. cancelSection carries its own short timeout (httpLoopClient) and never rejects here (its
// failure is swallowed to null) -- a slow or unreachable service delays that one section's own
// bookkeeping by at most that timeout, but never breaks Stop or the rest of the run. When it does
// answer with what the section had spent, that figure is charged instead of the fail-safe flat
// FAILED_SECTION_USD.
//
// Events, over the run's sink, in the order a watcher folds them (REPORTS-CONTRACT.md):
//   report_started  { reportId, outlineId, title, sections: [{ sectionId, title, state }], toRun }
//   section_state   { sectionId, state, usd?, reason?, error? }   every change of a section's state
//   ...each section's own section_requested / section_written / read_done / value_settled /
//      section_graded, all carrying its sectionId (free-form/section.ts)
//   stopped         { reason }            once, when the run stops starting sections early
//   done            { stoppedReason, error?, reportId, reportStatus }
//
// Money: the run's cap (budget.ts CAP_PER_RUN_USD) is never passed by starting a section: a section
// starts only if what the run has spent, plus one section's high estimate for every section in
// flight, plus one more, stays within the cap. Otherwise the run stops starting sections and ends
// "cap" with what it finished saved.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventLog } from "../probe0/outputs.js";
import type { RunSink } from "../probe0/sink.js";
import type { ReportSectionState, ReportStatus } from "../db/schema.js";
import type { GradedNumber } from "../free-form/grade.js";
import { sectionRequestFromOutline, type Outline } from "../free-form/outline.js";
import type { FreeFormSectionResult, LoopClient } from "../free-form/section.js";
import {
  attemptSection,
  FREE_FORM_ESTIMATE_USD,
  resultFields,
  sectionResult,
  type FreeFormOutcome,
  type FreeFormResults,
  type LoopFailure,
} from "./free-form.js";

/** How many sections of one report are written at once. The research service takes 4 at a time
 *  per instance on at most 2 instances (deploy/cloudbuild.yaml), so 6 leaves it headroom. */
export const MAX_SECTIONS_AT_ONCE = 6;

/** How often the run checks for Stop between sections' own progress. The sink learns of a Stop
 *  at its heartbeat (db-sink.ts, every 15 s); this turns that into aborted calls within a second. */
export const STOP_POLL_MS = 1_000;

/** A report section as report_sections.result keeps it once it is done. */
export type SavedSection = {
  markdown: string;
  sources: { url: string; title?: string }[];
  /** Every number in the section with its verdict: confirmed (found on its page) or amber (check
   *  this, with its doubts). `fieldId` matches the live view's value_settled events. */
  numbers: (Omit<GradedNumber, "codes" | "match"> & {
    fieldId: string;
    verdict: "confirmed" | "amber";
  })[];
  summary: FreeFormSectionResult["summary"];
  /** The figures the section asked for and the sources did not give: counted, not written. */
  notFound: string[];
};

export function savedSection(sectionId: string, result: FreeFormSectionResult): SavedSection {
  return {
    markdown: result.markdown,
    sources: result.sources.map((s) => ({ url: s.url, ...(s.title ? { title: s.title } : {}) })),
    numbers: result.graded.map(({ codes: _codes, match: _match, ...g }) => ({
      fieldId: `${sectionId}:${g.id}`,
      verdict: g.state === "found" ? "confirmed" : "amber",
      ...g,
    })),
    summary: result.summary,
    notFound: result.notFound,
  };
}

export type StoredSection = {
  sectionId: string;
  title: string;
  ordinal: number;
  state: ReportSectionState;
};

/** The report's rows, as the run reads and writes them (report-store.ts is the Postgres one). */
export interface ReportStore {
  /** The report's sections, in outline order. */
  sections(reportId: string): Promise<StoredSection[]>;
  /** Sets these sections' state; "looking" also stamps startedAt, "waiting" clears the error. */
  mark(
    reportId: string,
    sectionIds: string[],
    state: "waiting" | "looking",
    at: Date
  ): Promise<void>;
  /** A section's outcome: its state, its result when done, its error when failed, and what this
   *  attempt cost (added to the section's running total). */
  save(
    reportId: string,
    sectionId: string,
    outcome: {
      state: "done" | "failed" | "waiting";
      result?: SavedSection;
      error?: string | null;
      addUsd: number;
      at: Date;
    }
  ): Promise<void>;
  /** At the end of a run: any section still waiting or looking becomes stopped, and the report
   *  becomes done (every section done) or incomplete. */
  settle(reportId: string): Promise<ReportStatus>;
}

/** What the run needs of its sink beyond RunSink: what it has spent so far (DbSink has it). */
export type ReportSink = RunSink & { readonly spentSoFarUsd: number };

export type ReportRunInput = {
  reportId: string;
  outline: Outline;
  sink: ReportSink;
  loop: LoopClient;
  store: ReportStore;
  runDir: string;
  capUsd: number;
  mode?: "dry" | "live";
  now?: () => number;
  maxAtOnce?: number;
  stopPollMs?: number;
};

export type ReportResults = Omit<FreeFormResults, "request"> & {
  kind: "report";
  reportId: string;
  outlineId: string;
  reportStatus: ReportStatus;
};

export async function runReport(input: ReportRunInput): Promise<FreeFormOutcome<ReportResults>> {
  const { reportId, outline, sink, store, runDir, capUsd } = input;
  const mode = input.mode ?? "live";
  const now = input.now ?? Date.now;
  const maxAtOnce = input.maxAtOnce ?? MAX_SECTIONS_AT_ONCE;
  const events = new EventLog(null, now, (e) => sink.event(e));
  const at = () => new Date(now());

  const stored = await store.sections(reportId);
  const specById = new Map(outline.sections.map((s) => [s.id, s]));
  const todo = stored.filter((s) => s.state !== "done" && specById.has(s.sectionId));
  await store.mark(
    reportId,
    todo.map((s) => s.sectionId),
    "waiting",
    at()
  );
  events.log("report_started", {
    reportId,
    outlineId: outline.id,
    title: outline.title,
    sections: stored.map((s) => ({
      sectionId: s.sectionId,
      title: s.title,
      state: s.state === "done" ? "done" : "waiting",
    })),
    toRun: todo.length,
  });

  const controller = new AbortController();
  // Set from inside the sections' own promises, so kept on one object (TypeScript would otherwise
  // narrow a `let` to its initial null at every read below).
  const st = {
    /** Stop pressed, the job interrupted, progress not recorded: the sink's reason. */
    stopReason: null as string | null,
    capReached: false,
    /** A refusal every other section would get too (no key, refused, unsigned). */
    serviceDown: null as LoopFailure | null,
    /** Grading failed after the loop answered: an internal fault. */
    fault: null as string | null,
    firstFailure: null as LoopFailure | null,
  };
  const written: { sectionId: string; title: string; result: FreeFormSectionResult }[] = [];

  // The service's own id for each section still running (report-run.ts's own making: no retries
  // exist today, so the attempt is always 1) and, once Stop has asked the service to cancel a
  // section, its answer -- resolved to `{ usd: null }` rather than rejecting, so a failed or slow
  // cancel is never awaited as an error and never blocks anything beyond its own short timeout.
  const inFlightRequestIds = new Map<string, string>();
  const cancelResults = new Map<string, Promise<{ usd: number | null }>>();

  function cancelInFlight(): void {
    if (!input.loop.cancelSection) return; // tolerated: no Stop reaches the service, same as before
    for (const [sectionId, requestId] of inFlightRequestIds) {
      if (cancelResults.has(sectionId)) continue;
      cancelResults.set(
        sectionId,
        input.loop.cancelSection(requestId).catch((): { usd: number | null } => ({ usd: null }))
      );
    }
  }

  const checkStop = (): string | null => {
    if (!st.stopReason) {
      const reason = sink.shouldStop();
      if (reason) {
        st.stopReason = reason;
        controller.abort();
        cancelInFlight();
      }
    }
    return st.stopReason;
  };
  const stoppedEarly = () => st.stopReason ?? (st.fault ? "error" : null) ?? st.serviceDown?.reason;

  async function runOne(stored: StoredSection): Promise<void> {
    const { sectionId } = stored;
    const spec = specById.get(sectionId)!;
    const request = sectionRequestFromOutline(outline, spec);
    const requestId = `${reportId}:${sectionId}:1`;
    inFlightRequestIds.set(sectionId, requestId);
    try {
      await store.mark(reportId, [sectionId], "looking", at());
      events.log("section_state", { sectionId, state: "looking" });

      const attempt = await attemptSection({
        sectionId,
        request,
        loop: input.loop,
        sink,
        runDir,
        responseFile: `section-${sectionId}.response.json`,
        mode,
        now,
        signal: controller.signal,
        requestId,
      });

      if (attempt.outcome === "written") {
        const { result } = attempt;
        await store.save(reportId, sectionId, {
          state: "done",
          result: savedSection(sectionId, result),
          addUsd: result.usd,
          at: at(),
        });
        written.push({ sectionId, title: spec.title, result });
        events.log("section_state", { sectionId, state: "done", usd: result.usd });
        return;
      }
      if (attempt.outcome === "fault") {
        st.fault ??= attempt.error;
        await store.save(reportId, sectionId, {
          state: "failed",
          error: attempt.error,
          addUsd: attempt.usd,
          at: at(),
        });
        events.log("section_state", {
          sectionId,
          state: "failed",
          reason: "error",
          error: attempt.error,
        });
        return;
      }
      const { failure, usd } = attempt;
      if (controller.signal.aborted) {
        // Aborted by Stop: back to waiting, charged what the service's cancel reply said it had
        // spent when that's known, else the fail-safe flat charge (cancelSection missing, failed,
        // or itself not sure).
        const cancelled = await cancelResults.get(sectionId);
        const addUsd = cancelled?.usd ?? usd;
        await store.save(reportId, sectionId, { state: "waiting", addUsd, at: at() });
        events.log("section_state", {
          sectionId,
          state: "waiting",
          reason: st.stopReason,
          usd: addUsd,
        });
        return;
      }
      st.firstFailure ??= failure;
      // A key missing on the service, a refused or unsigned call: every other section would get
      // the same answer, so no more are started. "research_busy" (retries exhausted on a cold-start
      // 429/503) is explicitly excluded: it says nothing about whether another section's own call
      // would succeed -- most likely a second instance is booting right now -- so it must not stop
      // the run from starting the rest (fixed 2026-09-27: a 6-section burst from 0 instances hit
      // this on staging and one 429 stopped every section that had not already started).
      if (!failure.mayHaveSpent && failure.reason !== "research_busy") st.serviceDown ??= failure;
      await store.save(reportId, sectionId, {
        state: "failed",
        error: failure.error ?? failure.reason,
        addUsd: usd,
        at: at(),
      });
      events.log("section_state", {
        sectionId,
        state: "failed",
        reason: failure.reason,
        ...(failure.error ? { error: failure.error } : {}),
        usd,
      });
    } finally {
      inFlightRequestIds.delete(sectionId);
      cancelResults.delete(sectionId);
    }
  }

  const poll = setInterval(checkStop, input.stopPollMs ?? STOP_POLL_MS);
  const queue = [...todo];
  const inFlight = new Set<Promise<void>>();
  let stopLogged = false;
  try {
    for (;;) {
      while (queue.length > 0 && inFlight.size < maxAtOnce && !checkStop() && !stoppedEarly()) {
        const reservedUsd = (inFlight.size + 1) * FREE_FORM_ESTIMATE_USD.highUsd;
        if (sink.spentSoFarUsd + reservedUsd > capUsd) {
          st.capReached = true;
          break;
        }
        const next = queue.shift()!;
        const p: Promise<void> = runOne(next).finally(() => inFlight.delete(p));
        inFlight.add(p);
      }
      const early = stoppedEarly() ?? (st.capReached ? "cap" : null);
      if (early && !stopLogged) {
        // Nothing more starts; the sections in flight finish (or, on Stop, are aborted).
        stopLogged = true;
        queue.length = 0;
        events.log("stopped", {
          reason: early,
          ...(early === "cap"
            ? {
                detail: `$${sink.spentSoFarUsd.toFixed(2)} spent of the run's $${capUsd.toFixed(2)} cap`,
              }
            : {}),
        });
      }
      if (inFlight.size === 0) break;
      await Promise.race(inFlight);
    }
  } finally {
    clearInterval(poll);
  }

  const reportStatus = await store.settle(reportId);
  let stoppedReason: string | null = null;
  let error: string | null = null;
  if (st.stopReason) stoppedReason = st.stopReason;
  else if (st.fault) [stoppedReason, error] = ["error", st.fault];
  else if (st.serviceDown) [stoppedReason, error] = [st.serviceDown.reason, st.serviceDown.error];
  else if (st.capReached) stoppedReason = "cap";
  else if (st.firstFailure)
    [stoppedReason, error] = [st.firstFailure.reason, st.firstFailure.error];

  written.sort(
    (a, b) =>
      outline.sections.findIndex((s) => s.id === a.sectionId) -
      outline.sections.findIndex((s) => s.id === b.sectionId)
  );
  const results: ReportResults = {
    planId: outline.id,
    mode: "free-form",
    kind: "report",
    reportId,
    outlineId: outline.id,
    reportStatus,
    sections: written.map((w) => sectionResult(w.sectionId, w.title, w.result)),
    fields: written.flatMap((w) => resultFields(w.sectionId, w.result)),
  };
  writeFileSync(join(runDir, "results.json"), JSON.stringify(results, null, 2));
  events.log("done", {
    stoppedReason,
    ...(error ? { error } : {}),
    reportId,
    reportStatus,
  });
  return { stoppedReason, ...(error ? { error } : {}), results };
}
