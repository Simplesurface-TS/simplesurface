// The seam a caller outside the CLI watches a live run through (STAGING-LIVE-RUNS-SCOPE
// 2026-09-25 §2.5 "The seam", item 2). A staging job hands runPipeline() one of these
// (RunOptions.sink); EventLog and CallLog call it as they append, so the caller sees every
// event and call in the same order run.ts itself does, without reading events.jsonl/calls.jsonl
// off disk. With no sink (the CLI's own case), nothing here runs and output stays unchanged.
import type { EventEntry } from "./outputs.js";
import type { CallLogEntry } from "./types.js";

export interface RunSink {
  /** Called once per EventLog.log(), after it is appended to events.jsonl. */
  event(e: EventEntry): void;
  /** Called once per CallLog.append(), after it is appended to calls.jsonl. */
  call(c: CallLogEntry): void;
  /** Asked at every whole-run stop check (checkWholeRunStop), alongside the cap and wall-clock
   *  checks already there. A non-null return is the stop reason -- the run stops at the next
   *  step, exactly like those. Returns null to let the run continue. */
  shouldStop(): string | null;
}

// ── Event details a live view folds (apps/web/lib/engine-runs.ts foldRun) ─────────────────────
// Types only: EventEntry.detail stays a plain record on the wire. They name what the emitters put
// there, so a second emitter (the free-form grader, free-form/section.ts) cannot drift from it.

/** value_settled (run.ts logValueSettled). The free-form grader sends outcome "confirmed" for a
 *  number its page holds and "amber" for "check this", always with stage "final". */
export type ValueSettledDetail = {
  fieldId: string;
  stage: string;
  outcome: "confirmed" | "amber" | "gap" | "rejected" | "null";
  value?: number;
  unit?: string;
  currency?: string;
  /** The number exactly as the page writes it, so a viewer can mark it in `passage.text`. */
  sourceValueText?: string;
  passage?: {
    kind: string;
    text: string;
    locator: string;
    heading?: string;
    caption?: string;
    headers?: string[];
    rowLabel?: string;
  };
  source?: { url: string; title: string; host: string; pageDate: string | null };
  /** Why a value is flagged, in plain words. */
  doubts?: string[];
};

/** section_written (free-form mode, slice 1A): one section as the research loop wrote it, with its
 *  inline citations kept, and every number in it by id and span, so a viewer can render the prose
 *  and put each number's flag inline. Each `fieldId` gets its own value_settled after grading. */
export type SectionWrittenDetail = {
  sectionId: string;
  title: string;
  markdown: string;
  sources: { url: string; title?: string }[];
  numbers: { fieldId: string; start: number; end: number; written: string }[];
  model: string;
  tokensIn: number;
  tokensOut: number;
  elapsedMs: number;
  /** Web searches the loop ran to write it (the live view's "N searches"). */
  searches?: number;
};
