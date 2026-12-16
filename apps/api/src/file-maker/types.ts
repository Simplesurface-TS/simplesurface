/**
 * The file maker's contract (apps/file-box/README.md "Interface"). Stable: the slide maker builds on it.
 *
 *   openBox(inputs)  → a BoxSession: one fresh, empty sandbox for ONE file job (all its rounds), destroyed by close().
 *   session.run(r)   → runs one script, then the checks for its output type; returns the files and the problems.
 *   runInBox(...)    → open, one run, close (a one-off script).
 *   makeFile(...)    → the loop: the model writes code → run → checks → feedback, at most 5 rounds (loop.ts).
 */
import type { SourceFigures } from "@simplesurface/shared/figures";
import type { CallOpts, CallResult } from "../moe-next/llm.js";
import type { SpendStep } from "../document-agents/types.js";
import type { SheetContext } from "./simplesheet.js";
import type { InputProvenance } from "../sheets/sourcing.js";

/** A file the script can read at /work/in/<name> (read-only). */
export type BoxInput = { name: string; bytes: Buffer };

export type BoxLang = "python" | "node";
/** Which checks run on the output: "xlsx" (recalc, errors, text-numbers, ties, trace, records, dates), "pptx" (the
 *  slide maker's hook: box/pptx_checks.py; until it lands the deck is only opened), "none". */
export type BoxCheckKind = "xlsx" | "pptx" | "none";

export type BoxRound = {
  lang: BoxLang;
  script: string;
  checks: BoxCheckKind;
  /** Wall clock for the script; capped at 90 s. */
  timeoutSec?: number;
  /**
   * Code's own work on the script's output before the checks see it (sheets.ts finishWorkbook: the Ties sheet). Runs in
   * the API between the script's box and the check box; its problems join the checks'. Never sent to the box.
   */
  finish?: (files: { name: string; base64: string }[]) => {
    files: { name: string; base64: string }[];
    problems: BoxProblem[];
  };
};

/**
 * A problem the checks found. An error must be fixed; a warning (`level: "warning"`) is a question asked of the model
 * once (e.g. "the input may state a total you did not declare") and never a target the file must hit.
 */
export type BoxProblem = { check: string; message: string; level?: "warning" };

export type BoxChecks = {
  type: BoxCheckKind;
  /** The output file the checks read (the largest of that type in /work/out); null when there was none. */
  file: string | null;
  /** Plain sentences the model can act on. Empty = clean. */
  problems: BoxProblem[];
  /** The checks' own findings (xlsx: formulas, sheets, charts, ties, trace {untraced}, records, dates). */
  details: Record<string, unknown>;
};

export type BoxFile = { name: string; bytes: Buffer };

export type BoxRun = {
  /** The script's exit code; 124 when the wall clock stopped it. */
  exit: number | null;
  timedOut: boolean;
  seconds: number;
  /** Tails (4 KB). */
  stdout: string;
  stderr: string;
  /** Every file the script left in /work/out. */
  files: BoxFile[];
  checks: BoxChecks;
};

export interface BoxSession {
  /** Compact structure of the binary inputs (xlsx cells, pptx shapes) by name, for the model's prompt. */
  describeInputs(): Promise<Record<string, string>>;
  run(round: BoxRound, signal?: AbortSignal): Promise<BoxRun>;
  /**
   * Moe's change to a simplesheet (box/sheet_ops.mjs): the sheets engine applies `ops` to the session's one input,
   * book.xlsx, and returns what it answered (sheets/engine-ops.ts reads it). No script runs.
   */
  sheet?(ops: unknown[], signal?: AbortSignal): Promise<unknown>;
  /** Destroys the sandbox. Safe to call twice. */
  close(): Promise<void>;
}

export interface BoxDriver {
  /** "docker" (local: one container per job), "cloud-run" (one instance per request), or "none" (no box here). */
  kind: string;
  open(inputs: BoxInput[], signal?: AbortSignal): Promise<BoxSession>;
}

/** The box could not run (not configured, docker missing, the service down). The card says so in plain words. */
export class BoxUnavailable extends Error {}

/** A request too large to send to the box service (Cloud Run caps one at 32 MiB). Refused before it is sent. */
export class BoxTooLarge extends Error {}

/* ───────────────────────── makeFile ───────────────────────── */

export type MakeFormat = "xlsx" | "pptx";

/** A source the answer cites, read in full (capped) through moe-next/readers. */
export type MakerSource = {
  n: number;
  title: string;
  url: string;
  text: string;
  /** The figure records of this very text, when the session already read the page whole (no second read was made). */
  figures?: SourceFigures | null;
  /** Not cited by the answer: a source the request's figures name (material.ts gatherMaterial). */
  named?: true;
  /**
   * A file Moe made earlier (a file job's result in this workspace): read as material, never independent evidence. Its
   * figures are never a source of a new model (walk 18 Nov: an earlier workbook's price came back "sourced").
   */
  moeMade?: true;
};
/** An upload of the analyst's, as stored (the original bytes, not extracted text). */
export type MakerUpload = { name: string; bytes: Buffer };

export type MakeFileInput = {
  format: MakeFormat;
  /** What the analyst asked for, in their words. */
  request: string;
  /** The chat answer the file is made from (markdown with its [n] citations), when there is one. */
  answer?: string | null;
  uploads?: MakerUpload[];
  sources?: MakerSource[];
  /** A short name for the file ("GSK P&L FY26"); the model picks one when left out. */
  title?: string | null;
  /**
   * A simplesheet build (setting:sheets.simplesheets): what its checks read besides the files. Absent: today's maker.
   */
  sheet?: SheetContext;
};

export type MakeFileDeps = {
  /** The model client (tests pass a scripted one). */
  chat: (o: CallOpts) => Promise<CallResult>;
  box: BoxDriver;
  signal?: AbortSignal;
  /** Progress steps, as in MAKER_STEPS. */
  onStep?: (index: number) => void;
  onProgress?: (p: { done: number; total: number; label?: string }) => void;
  /** Hears every paid call's provider cost as it lands (the job's spend trace and its cap): model calls and box time. */
  onSpend?: (usd: number) => void;
  log?: (msg: string, obj?: object) => void;
  /** The clock box time is measured with (tests pass a fake one). Default Date.now. */
  now?: () => number;
};

export type MakeFileLimits = {
  /** At most this many write → run → check rounds (default 5). */
  maxRounds?: number;
  /** Hard cap on our model cost for this file, US dollars (default 0.50). */
  capUsd?: number;
  /** Hard cap on the whole job's time, ms (default 10 minutes). */
  timeMs?: number;
  model?: CallOpts["model"];
  /**
   * The next model for the maker's role, when the Bench lists one (model:maker_fallback.<tier>): a reply with no code is
   * asked of it once, and the job goes on with it. Absent, or the maker itself: the same model again with more room.
   */
  fallbackModel?: CallOpts["model"];
  /** Output allowance per model call (default 24,000 tokens). */
  maxTokens?: number;
  /**
   * No fix round and no logic review starts once the job has spent this much (provider USD): about what a typical file
   * costs, so a file whose checks keep finding something is handed over near its quote, not at the hard cap. None: only
   * the cap and the time limit bound it.
   */
  fixBudgetUsd?: number;
};

export type MakeOutcome =
  /** The last round's checks found nothing. */
  | "clean"
  /** Rounds ran out with a file that still has problems; it is handed over with them named. */
  | "problems-left"
  /** The same problems came back twice in a row; the file is handed over with them named. */
  | "repeated"
  /** The cost or time cap stopped it; the best file so far (if any) is handed over. */
  | "capped"
  /** No file was made. */
  | "failed";

export type RoundRecord = {
  round: number;
  lang: BoxLang | null;
  exit: number | null;
  file: string | null;
  problems: string[];
  usd: number;
  ms: number;
  /** The first reply ran out of room before any code and was asked again with more room (its cost is in `usd`). */
  retried?: boolean;
  /** The self-review round after the checks passed. */
  review?: boolean;
  /**
   * What the checks found on this round's file (the box's, the lint's and a simplesheet's pre-delivery findings), with
   * each one's kind: what a fix round was asked to fix. Kept on the job for us, never on the card.
   */
  findings?: { check: string; level?: "warning"; message: string }[];
};

/** A typed-in figure the checks could not find in any input. */
export type UntracedFigure = {
  /** "P&L!C12" */
  where: string;
  sheet?: string;
  cell?: string;
  /** What the cell is, as the analyst reads it: its row label and column header ("Revenue FY25"). */
  label?: string;
  value: number;
};

/** A simplesheet's inputs by whose each is, as code reconciled them (file-maker/simplesheet.ts). */
export type InputCounts = { source: number; analyst: number; assumption: number };

export type MakeFileResult = {
  outcome: MakeOutcome;
  /** The file handed over (from the last round that made one); null when none was made. */
  file: { name: string; bytes: Buffer; mime: string } | null;
  /** Problems the handed-over file still has, in plain words. */
  problemsLeft: string[];
  /** Typed-in figures the checks could not trace to any input; the card and Moe's next turn name them. */
  untraced: UntracedFigure[];
  /** Figures the script could not find and left out of the workbook (/work/out/left_out.json); Moe tells the analyst. */
  leftOut?: { what: string; why: string }[];
  /** The checks' details for the handed-over file (xlsx: sheets, formulas, charts, ties, trace, records, dates). */
  details: Record<string, unknown>;
  /** What the script printed about what it built (its summary), trimmed. */
  summary: string;
  rounds: RoundRecord[];
  spentUsd: number;
  trace: SpendStep[];
  /** Why it stopped, in plain words, when it did not end clean. */
  stopNote: string | null;
  /** A simplesheet's inputs by whose each is, on the file handed over. */
  inputs?: InputCounts;
  /** Per figure, what the file handed over labels Source and Moe's assumption (sheets/sourcing.ts). */
  provenance?: InputProvenance;
  /** No reply held a script, so nothing ran and no check ran (the stop note says so: copy:maker.NO_CODE). */
  noCode?: true;
  /**
   * It stopped because the inputs gave the workbook nothing (no_data: a scan, or figures none of which trace): the
   * same material would stop the same way, so the card offers no Try again.
   */
  noData?: true;
};
