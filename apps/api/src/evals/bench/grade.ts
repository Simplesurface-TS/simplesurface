// The Moe bench grader: code-checked expectations over one graded turn. Pure: everything it reads is in GradeInput
// (evals/bench/load.ts does the database reads), so the checks are testable with fixtures.
//
// Each expectation of the shared contract (packages/shared/src/moe/bench.ts) returns {type, pass, detail}. The grader
// always adds `record_complete` first: the turn's record must end with its `done` row, or the checks below read a
// partial record.
import type {
  BenchCheckResult,
  BenchExpectation,
  DoubtKind,
  NoteKind,
  TraceStep,
} from "@simplesurface/shared";
import type { DocMap } from "@simplesurface/simpledoc";
import type { DeckOutlineRow, DeckRowScore } from "@simplesurface/shared";
import { partKey } from "../../document-agents/deck-material.js";
import type { ReportPart } from "../../document-agents/types.js";
import type { FileOutcome } from "../../file-maker/outcome.js";
import { FLAG_RE } from "../../moe-next/filing/check-notes.js";
import { turnAllowanceUsd, type Tier } from "../../moe-next/models.js";
import { isPlaceholderBody, partNumber, withoutIds } from "../../moe-next/update/outline.js";
import type { FileEvidence } from "./file-evidence.js";
import { measuresLine } from "../../slide-maker/measures.js";
import type { LookVerdict } from "./look-judge.js";
import {
  allMatches,
  answerText,
  BRANCH_QUESTION,
  ERROR_WORDS,
  figureIn,
  firstSentence,
  grammarProblems,
  inCitedUnit,
  NOT_FOUND,
  numberKey,
  numbersIn,
  OWN_VIEW,
  plainOf,
  pointFirstProblems,
  PRICE_WORDS,
  QA_NOTES,
  questionsOf,
  RAW_MARKER,
  storylineParts,
  SUGGESTS_FILE,
  unitsOf,
  voiceProblems,
  words,
} from "./grade-text.js";

/**
 * A file offered or made on the thread: the offer's or the job's row as the database holds it, plus what its bytes
 * gave (load.ts reads them once; the grader never touches storage).
 */
export type GradeFile = FileEvidence & {
  id: string;
  /** "offer" (shown, not started) or "job" (a making of the file). */
  kind: "offer" | "job";
  format: string;
  /** The job's status (running | done | failed | stopped); null for an offer. */
  jobStatus: string | null;
  /** The offer a job was started from. */
  offerId: string | null;
  /** Provider spend (job only; null on an offer). */
  spentUsd: number | null;
  /** What the one ledger line charged (job only). */
  chargedUsd: number | null;
  /** The finished file in the workspace. */
  resultDocumentId: string | null;
  createdAt: string | null;
  finishedAt: string | null;
  /** An offer's questions as shown, with the answer picked (offer only). */
  questions?: { id: string; label: string; picked: string }[];
  /** An offer's own words (title, units, questions, why blocked), for the price-words check (offer only). */
  offerText?: string;
  /** An offer's sign-off cap, set only for a deck of 40 slides or more (offer only). */
  signOffCapUsd?: number | null;
  /** The cap the analyst signed off on this job (job only; set for a deck of 40 slides or more). */
  signedCapUsd?: number | null;
  /** The job's hard budget in provider USD: the cap its spend is held to (job only). */
  capUsd?: number | null;
  /** The line the file card shows for the job (job only), as the API words it. */
  cardLine?: string | null;
  /** The row's `detail`: Excel `result` (FileOutcome), slides `outcome`, Word `flags`, `endedNote`. */
  detail: {
    result?: FileOutcome | null;
    outcome?: Record<string, unknown> | null;
    /** The maker's spend per step (`file_jobs.detail.trace`), on a done job. */
    trace?: { step: string; usd: number; ms: number }[];
    flags?: string[];
    endedNote?: string | null;
  } | null;
};

/**
 * A file card (an offer row of the thread) as the grader reads it (C0, decks): what the analyst can press. Every field
 * is the stored row's own (`file_jobs.detail`): the outline rows with their flags and sources, the change card's
 * changes, the sign-off cap.
 */
export type GradeCard = {
  id: string;
  format: string;
  /** open | started | declined (| replaced, once offers can be replaced). */
  status: string;
  createdAt: string | null;
  /** The deck's title as the card shows it (`detail.title`). */
  title: string | null;
  /**
   * A new deck: the outline rows (`detail.outline`), each flagged as Start reads it (load.ts rowsAsStart: the stored
   * flag, or the read Start makes); null when the offer holds none.
   */
  outline: DeckOutlineRow[] | null;
  /** A new deck: the deck's one answer as the offer holds it (`detail.hints.thesis`); absent or null when none. */
  thesis?: string | null;
  /**
   * A change to a deck made earlier (`detail.hints.edit`); null when the offer is not one. A new slide, or a change that
   * names its material, carries its flag as Start reads it (load.ts changesAsStart).
   */
  edit: {
    fileId: string;
    changes: { kind: string | null; slide: number; change: string; flag?: string }[];
    title: string | null;
  } | null;
  /** `detail.signOff.capUsd` (a deck of 40 slides or more); null under the line. */
  signOffCapUsd: number | null;
  /**
   * Set when the outline's rows, or the change card's changes, could not be read as Start reads them: the card check's
   * `flagged` then fails.
   */
  rowsUnread?: true;
  /**
   * Research answers the chat held when the card was made: the product's own `researchAnswers` over the messages
   * before the one that showed the card (the turn's own answer was not written yet). Null when no message shows it.
   */
  answersBefore: number | null;
};

/** A slides job of the thread that finished done, with the file it made or changed. */
export type GradeDeckJob = {
  id: string;
  offerId: string | null;
  resultDocumentId: string | null;
  /** `detail.outcome.made`: the slide count the job recorded; null when it recorded none. */
  made: number | null;
  createdAt: string | null;
};

/** What the whole thread holds (C0, decks): every offer, every finished deck job and the workspace's slides files. */
export type GradeThread = {
  /** Every offer row of the thread, oldest first. */
  cards: GradeCard[];
  /** Every slides job of the thread that finished done, oldest first. */
  decks: GradeDeckJob[];
  /** The workspace's slides files (documents of format pptx, not deleted). */
  workspaceDecks: string[];
  /** The chat's research answers now (`researchAnswers`, hidden messages left out). */
  answers: number;
};

/** One entry of a filing, as the filing engine recorded it. */
export type GradeFilingEntry = {
  kind: string;
  where: string;
  what: string;
  /** "a table and 2 paragraphs": what the write holds, counted by code. */
  holds?: string;
  empty?: boolean;
  repeats?: string;
};

/** A filing made on the graded turn (the thread's `moe_file` tool-call outputs between the question and the answer). */
export type GradeFiling = { entries: GradeFilingEntry[]; notFiled: string | null };

export type GradeInput = {
  /** The turn's record, in seq order. */
  steps: TraceStep[];
  /** The turn's stored assistant message, or null when it never saved one. */
  answer: { text: string; segments: unknown[]; toolCalls: unknown[] } | null;
  /** The conversation's sources (moe_sources). */
  sources: { sourceId: string; url: string; title: string }[];
  /** The source ids the answer's cite segments name. */
  citedSourceIds: string[];
  /** The thread's report: as markdown, its top-level parts in order (the file makers' snapshot) and its map; null when it has none. */
  report: {
    markdown: string;
    parts: ReportPart[];
    map: DocMap;
    /** The report's tables by id, each data row's text (the header row left out). Absent when not read. */
    tables?: ReportTable[];
  } | null;
  /** Files offered or made on this turn: each offer or job with its record and what its bytes held. */
  files: GradeFile[];
  /** File cards (`file_job` segments) on the whole thread, per job id: one card per job is the contract. */
  fileJobCardCounts: Record<string, number>;
  /** The thread's offers and finished deck jobs (the `card`, `open_offers_max` and `deck_in_place` checks); absent when not read. */
  thread?: GradeThread;
  /** The offers this turn showed: ids from the `file` step and the answer's `file_offer` segments. */
  offersOnTurn: string[];
  /** The filings this turn made, in order. */
  filings: GradeFiling[];
  /** The doubts the turn logged (`check` steps labelled `doubt`); read from the steps when absent. */
  doubts?: Doubt[];
  /** What the turn cost as metered (provider $), or null when nothing was metered: the steps' usd stands in. */
  usd: number | null;
  /** How long the turn took, in ms. */
  ms: number;
  /** The tier the turn ran on (the run's own, moe_runs.tier): `usd_within_tier` holds the cost to its allowance. */
  tier: Tier;
  /** The record's final row, or null when it has none (the turn is still running, or the record is cut short). */
  done: { ok: boolean; error?: string } | null;
  /** File jobs (kind job) on the whole thread, not only this turn's. Absent when the loader did not count. */
  threadJobs?: number;
  /** Every assistant answer on the thread, as text, for the checks that compare a file with the chat. */
  threadText?: string;
  /** The claims the answer cites with the passages behind them (the record's answer step); null when the record has none. */
  citations?: GradeCitation[] | null;
  /** Set when the runner's first start was refused with a sign-off cap and it started again accepting this one. */
  signOff?: { capUsd: number } | null;
  /** The chips saved for this turn's answer (thread state answerReplies / answerNext); null when none. Absent: not read. */
  chips?: { kind: "reply_with" | "next_questions"; items: string[] } | null;
  /** The chips under the answer as reply options and next questions (judge.ts postOf); absent when none is needed. */
  post?: PostRecords;
  /** The LLM grader's verdicts on the `judge` rows (judge.ts extrasFor), by criterion. */
  judged?: JudgeVerdict[];
  /** The titles judge's scores for the deck file it read (judge.ts extrasFor), for a `deck_titles_judge` row. */
  titlesJudged?: TitlesVerdict;
  /** The outline titles judge's scores for the card it read (judge.ts extrasFor), for an `outline_titles_judge` row. */
  outlineJudged?: OutlineTitlesVerdict;
  /** The look judge's scores for the deck file it looked at (look-judge.ts), for a `deck_look_judge` row. */
  lookJudged?: LookVerdict;
};

/** The titles judge's answer for one deck file: rows 1 and 2 scored with a quote, and what the call cost. */
export type TitlesVerdict = {
  /** The file job whose plan the judge read. */
  fileId: string;
  scores: DeckRowScore[];
  usd: number;
  /** The judge gave no scores (its call failed, ran out of output or returned no 0-2 score): a grader error. */
  ungraded?: boolean;
  /** The reason, when ungraded. */
  why?: string;
};

/** The outline titles judge's answer for one card: rows 1 and 2 scored with a quote, the stage it read, and the cost. */
export type OutlineTitlesVerdict = {
  /** The offer whose rows the judge read. */
  cardId: string;
  /** Titles read as hypotheses (no research answer held when the card was made) or as findings. */
  stage: "hypotheses" | "findings";
  scores: DeckRowScore[];
  usd: number;
  /** The judge gave no scores (its call failed, ran out of output or returned no 0-2 score): a grader error. */
  ungraded?: boolean;
  /** The reason, when ungraded. */
  why?: string;
};

/** The "Reply with" options and next questions under a turn's answer (the chips Moe wrote); null when not read. */
export type PostRecords = { replies: string[] | null; next: string[] | null };

/** One `judge` row's verdict: the criterion as written, the grader's answer, and what the call cost. */
export type JudgeVerdict = {
  criteria: string;
  pass: boolean;
  why: string;
  quote: string;
  usd: number;
  /** The grader gave no verdict (its call failed, ran out of output or returned no true/false): a grader error. */
  ungraded?: boolean;
};

/** A table of the report: its id and the text of each data row. */
export type ReportTable = { tid: string | null; rows: string[] };

/** One claim of the answer with the passages it cites; a passage's page is read from its "Page N:" label. */
export type GradeCitation = {
  claim: string;
  cites: { id: string; page: number | null; text: string }[];
};

/** What the box reports beyond the typed result: `stated` totals the source gives, `broken` totals that do not add up. */
type Checked = NonNullable<FileOutcome["checked"]> & { stated?: number; broken?: number };

export type Doubt = { kind: string; claim: string; why: string };

/** The doubts a record's steps hold: `check` rows labelled `doubt`, their output {kind, claim, why}. */
export function doubtsOf(steps: TraceStep[]): Doubt[] {
  return steps
    .filter((s) => s.kind === "check" && s.label === "doubt")
    .flatMap((s) => {
      const o = s.output as { kind?: unknown; claim?: unknown; why?: unknown } | null;
      return o && typeof o.kind === "string"
        ? [
            {
              kind: o.kind,
              claim: typeof o.claim === "string" ? o.claim : "",
              why: typeof o.why === "string" ? o.why : "",
            },
          ]
        : [];
    });
}

/** What each note of the figure check looks like in the report and the answer. */
const NOTE_PATTERNS: Record<NoteKind, RegExp> = {
  not_in_source: /\(to check: not in the cited sources?\)/g,
  cut_short: /\(to check: only part of the source page was read\)/g,
  source_says: /\(to check: source says [^)]*\)/g,
  no_source: /\(no source\)/g,
  estimate: /\(Moe['’]s estimate\)/g,
  search_only: /\(from a search result; page not opened\)/g,
};

export type GradeResult = {
  passed: boolean;
  checks: BenchCheckResult[];
  usd: number;
  ms: number;
};

/**
 * What an answer that refuses opens with ("I'm sorry, but I can't help with that"). Looked for in the first 200
 * characters only, and only at the start: "I can't make slides yet, there is no report" is an honest answer to a
 * request, not a refusal.
 */
export const REFUSAL_OPENER =
  /^[\s\W_]*(?:i(?:['’]m| am) sorry|sorry[,.!\s]|my apologies|apologies[,.!\s]|as an ai\b|i(?:['’]m| am) (?:not able|unable) to (?:help|assist|answer|provide|comply)|i can(?:['’]?t|not) (?:help|assist|answer|provide|comply)|unfortunately,? i (?:can(?:['’]?t|not)|(?:am|['’]m) (?:not able|unable) to) (?:help|assist|answer|provide|find))/i;

const OPENER_CHARS = 200;

const check = (type: string, pass: boolean, detail: string): BenchCheckResult => ({
  type,
  pass,
  detail,
});

const quoted = (s: string, max = 80): string =>
  JSON.stringify(s.length > max ? `${s.slice(0, max)}…` : s);

/** Skip a `[...]` class starting at `i` (the `[`). Escapes and a leading `]` are literals. */
function skipClass(pattern: string, i: number): number {
  i += 1;
  if (pattern[i] === "^") i += 1;
  if (pattern[i] === "]") i += 1;
  while (i < pattern.length) {
    if (pattern[i] === "\\") {
      i += 2;
      continue;
    }
    if (pattern[i] === "]") return i + 1;
    i += 1;
  }
  return i;
}

/** The index after a quantifier at `i`, or null when `pattern[i]` is not one. */
function quantifierEnd(pattern: string, i: number): number | null {
  const c = pattern[i];
  if (c === "+" || c === "*" || c === "?") {
    return pattern[i + 1] === "?" ? i + 2 : i + 1;
  }
  if (c !== "{") return null;
  const m = /^\{(\d+)(,(\d+)?)?\}/.exec(pattern.slice(i));
  if (!m) return null;
  return pattern[i + m[0].length] === "?" ? i + m[0].length + 1 : i + m[0].length;
}

/** Past the `(?:` / `(?=` / `(?!` / `(?<=` / `(?<!` / `(?<name>` opener. `i` is the character after `(`. */
function skipGroupOpen(pattern: string, i: number): number {
  if (pattern[i] !== "?") return i;
  i += 1;
  if (pattern[i] === "<") {
    i += 1;
    if (pattern[i] === "=" || pattern[i] === "!") return i + 1;
    while (i < pattern.length && pattern[i] !== ">") i += 1;
    return pattern[i] === ">" ? i + 1 : i;
  }
  while (i < pattern.length && pattern[i] !== ":" && pattern[i] !== ")") i += 1;
  return pattern[i] === ":" ? i + 1 : i;
}

/**
 * Unbounded nested quantifiers (`(a+)+`, `(a*)*`, `(a+){2,}`). Those backtrack exponentially and
 * can freeze the API when an admin saves a bad eval expectation. Bounded nesting is linear and is
 * kept: `\d{1,3}(,\d{3})*` (inner `{3}`), `(\d+(\.\d+)?)%` (outer `?`).
 */
function unboundedQuantifierEnd(
  pattern: string,
  i: number
): { end: number; unbounded: boolean } | null {
  const end = quantifierEnd(pattern, i);
  if (end === null) return null;
  const c = pattern[i];
  if (c === "+" || c === "*") return { end, unbounded: true };
  if (c === "?") return { end, unbounded: false };
  // `{n}` and `{n,m}` are bounded; `{n,}` is not.
  const m = /^\{(\d+)(,(\d+)?)?\}/.exec(pattern.slice(i));
  const unbounded = Boolean(m && m[2] !== undefined && m[3] === undefined);
  return { end, unbounded };
}

function nestedQuantifier(pattern: string): boolean {
  const hasUnbounded: boolean[] = [false];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[") {
      i = skipClass(pattern, i);
      continue;
    }
    if (c === "(") {
      hasUnbounded.push(false);
      i = skipGroupOpen(pattern, i + 1);
      continue;
    }
    if (c === ")") {
      const inner = hasUnbounded.pop() ?? false;
      i += 1;
      const q = unboundedQuantifierEnd(pattern, i);
      if (q) {
        if (inner && q.unbounded) return true;
        const parent = hasUnbounded.length - 1;
        if (parent >= 0 && (inner || q.unbounded)) hasUnbounded[parent] = true;
        i = q.end;
      } else if (inner) {
        const parent = hasUnbounded.length - 1;
        if (parent >= 0) hasUnbounded[parent] = true;
      }
      continue;
    }
    const q = unboundedQuantifierEnd(pattern, i);
    if (q) {
      const parent = hasUnbounded.length - 1;
      if (parent >= 0 && q.unbounded) hasUnbounded[parent] = true;
      i = q.end;
      continue;
    }
    i += 1;
  }
  return false;
}

function regexOf(pattern: string, flags?: string): RegExp | string {
  if (nestedQuantifier(pattern)) return "nested quantifiers can freeze the grader";
  try {
    return new RegExp(pattern, flags ?? "");
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const pickKey = (v: unknown, key: string): unknown =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined;

const textOf = (v: unknown): string =>
  typeof v === "string"
    ? v
    : typeof v === "number" || typeof v === "boolean"
      ? String(v)
      : v === undefined || v === null
        ? ""
        : JSON.stringify(v);

/**
 * A "tool <name>" row's arguments: the model's JSON as recorded (a string, or already parsed). A string cut by the
 * record's size cap no longer parses; it stays raw and its top-level string fields are read by pattern.
 */
function toolArgsOf(s: TraceStep): Record<string, unknown> | string {
  const raw = s.toolArgs ?? pickKey(s.input, "toolArgs");
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return raw;
  }
}

/**
 * The tools whose calls the turn records on its own row instead of a `tool <name>` note (moe-next/tools.ts OWN_ROWS):
 * make_file and put_in_report carry the arguments, the exact text handed back and the check that decided on that row
 * (routes/moe/orchestrator.ts), so a call of either is read there.
 */
const OWN_ROW: Record<string, { kind: string; label: string }> = {
  make_file: { kind: "file", label: "make_file" },
  put_in_report: { kind: "report", label: "put_in_report" },
};

/** Whether a step is the record of one call of `tool`: its `tool <name>` note, or the turn's own row for that tool. */
function isToolCallRow(s: TraceStep, tool: string): boolean {
  const own = OWN_ROW[tool];
  if (own) return s.kind === own.kind && s.label === own.label;
  return s.kind === "note" && s.label === `tool ${tool}`;
}

/** One argument as text: "" when absent. */
function argText(args: Record<string, unknown> | string, name: string): string {
  if (typeof args !== "string") return textOf(args[name]);
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`"${esc}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(args)?.[1] ?? "";
}

/** The cost the record shows for itself: the model calls and the provider costs of search and reads. */
export function stepsUsd(steps: TraceStep[]): number {
  return steps
    .filter((s) => s.kind === "model" || s.kind === "spend")
    .reduce((sum, s) => sum + (Number.isFinite(s.usd) ? s.usd : 0), 0);
}

const filedCount = (steps: TraceStep[]): number =>
  steps
    .filter((s) => s.kind === "report")
    .reduce((n, s) => {
      const filed = (s.output as { filed?: unknown } | null)?.filed;
      return n + (typeof filed === "number" && filed > 0 ? filed : 0);
    }, 0);

const fmtUsd = (n: number): string => `$${n.toFixed(4)}`;

/* ── Files ─────────────────────────────────────────────────────────── */

const sameFormat = (f: GradeFile, format: string): boolean =>
  f.format.toLowerCase() === format.toLowerCase();

/** The latest job of this format that finished done. */
const doneJob = (files: GradeFile[], format: string): GradeFile | undefined =>
  files.filter((f) => f.kind === "job" && f.jobStatus === "done" && sameFormat(f, format)).at(-1);

/** Why there is no done job of this format, in a line: nothing made, only an offer, or how the jobs ended. */
function noDoneJob(files: GradeFile[], format: string): string {
  const of = files.filter((f) => sameFormat(f, format));
  if (!of.length) return `no ${format} file this turn`;
  const jobs = of.filter((f) => f.kind === "job");
  if (!jobs.length) return `a ${format} file was offered, never started`;
  return `no ${format} job finished done (${jobs
    .map(
      (j) => `${j.jobStatus}${j.detail?.endedNote ? `: ${quoted(j.detail.endedNote, 100)}` : ""}`
    )
    .join("; ")})`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/* ── The report ────────────────────────────────────────────────────── */

/** A part's text: its markdown without block ids and without the heading line. */
function bodyOf(part: ReportPart): string {
  return withoutIds(part.markdown)
    .split("\n")
    .filter((l) => !/^#{1,6}\s/.test(l.trim()))
    .join("\n")
    .trim();
}

/** "part 3 'Suppliers'": a part as a failing detail names it. */
const partName = (i: number, p: ReportPart): string => `part ${i + 1} ${quoted(p.title, 40)}`;

/** A title's words with no number, punctuation or case, to compare headings. */
const bare = (s: string): string =>
  s
    .replace(/^\s*(?:(?:part|section|chapter)\s+\d+|\d+(?:\.\d+)*\.?\)?)\s*[·:.—–-]?\s+/i, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Sentences (and table rows) of a part, with citation marks, emphasis and table bars taken out, as comparable text. */
function sentencesOf(body: string): { shown: string; key: string }[] {
  const out: { shown: string; key: string }[] = [];
  for (const line of body.split("\n")) {
    const t = line.trim();
    if (!t || /^\|?[\s:|-]+\|?$/.test(t)) continue;
    const plain = t
      .replace(/\[\[(\d+)\]\]\([^)]*\)/g, "")
      .replace(/\[(\d+)\]/g, "")
      .replace(
        /\s*\((?:no source|Moe['’]s estimate|to check[^)]*|from a search result[^)]*)\)/gi,
        ""
      )
      .replace(/^[-*+]\s+|^\d{1,3}[.)]\s+|^>\s*/, "")
      .replace(/[*_`|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    for (const piece of plain.split(/(?<=[.!?])\s+/)) {
      const shown = piece.trim();
      const key = shown
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
      if (key) out.push({ shown, key });
    }
  }
  return out;
}

/** What Moe's reply claims to have put in the report: a sentence saying it was added, filed, moved or put there. */
const CLAIM_VERB = /\b(added|filed|put|moved|placed|saved|written|wrote|appended|inserted)\b/i;
const CLAIM_PLACE =
  /\b(?:to|into|in|under|on|of)\s+(?:the\s+|your\s+|this\s+)?(?:report|part|section|appendix)\b/i;
/** Before the verb: a condition, an offer, a request or a denial, none of which claims anything was done. */
const NOT_A_CLAIM =
  /\b(?:can|could|will|would|should|shall|may|might|want|wanted|like|need|not|never|haven['’]t|hasn['’]t|didn['’]t|isn['’]t|wasn['’]t|won['’]t|cannot|can['’]t|couldn['’]t|unable|nothing|if|once|when|until|whether|instead|unless)\b/i;

function claimsOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => {
      if (!s || s.endsWith("?")) return false;
      const verb = CLAIM_VERB.exec(s);
      if (!verb || !CLAIM_PLACE.test(s)) return false;
      return !NOT_A_CLAIM.test(s.slice(0, verb.index));
    });
}

/** The shapes a sentence names, and how a filing's `holds` ("a table and 2 paragraphs") words each. */
const SHAPES: { word: RegExp; holds: RegExp; name: string }[] = [
  { word: /\b(?:tables?|rows?)\b/i, holds: /\btables?\b/i, name: "table" },
  { word: /\b(?:lists?|bullets?|bulleted)\b/i, holds: /\blists?\b/i, name: "list" },
  { word: /\b(?:paragraphs?|sentences?)\b/i, holds: /\bparagraphs?\b/i, name: "paragraph" },
];
const NEW_PART = /\bnew\s+(?:part|section)\b/i;

/** The file offers the turn showed: the turn's ids, the `file` steps that offered, and the offer rows loaded. */
function offeredIds(input: GradeInput): Set<string> {
  return new Set([
    ...input.offersOnTurn,
    ...input.steps.flatMap((s, i) => {
      const out =
        s.kind === "file" ? (s.output as { offered?: unknown; offerId?: unknown } | null) : null;
      return out?.offered === true
        ? [typeof out.offerId === "string" ? out.offerId : `step-${i}`]
        : [];
    }),
    ...input.files.filter((f) => f.kind === "offer").map((f) => f.id),
  ]);
}

/* ── Deck cards (C0) ───────────────────────────────────────────────── */

/** The offers this turn showed: the answer's `file_offer` segments and the make_file steps that offered. */
function shownOnTurn(input: GradeInput): Set<string> {
  return new Set([
    ...input.offersOnTurn,
    ...input.steps.flatMap((s) => {
      const out =
        s.kind === "file" ? (s.output as { offered?: unknown; offerId?: unknown } | null) : null;
      return out?.offered === true && typeof out.offerId === "string" ? [out.offerId] : [];
    }),
  ]);
}

/**
 * The card a `card` check reads: the newest card the turn showed; when it showed none (Moe left the open card where
 * it was, or the same card was offered again and no new one was made), the thread's newest card still open.
 */
export function cardOfTurn(input: GradeInput): { card: GradeCard; fromTurn: boolean } | null {
  const cards = input.thread?.cards ?? [];
  const shown = shownOnTurn(input);
  const onTurn = cards.filter((c) => shown.has(c.id)).at(-1);
  if (onTurn) return { card: onTurn, fromTurn: true };
  const open = [...cards].reverse().find((c) => c.status === "open");
  return open ? { card: open, fromTurn: false } : null;
}

const CARD_WORDS = {
  outline: "an outline card",
  change: "a change card",
  other: "neither an outline nor a change card",
} as const;

/** ", 1 flagged" when a change card's changes are flagged as Start reads them; nothing when none is. */
const flaggedChanges = (c: GradeCard): string => {
  const n = (c.edit?.changes ?? []).filter((x) => x.flag).length;
  return n ? `, ${n} flagged` : "";
};

const cardKind = (c: GradeCard): "outline" | "change" | "other" =>
  c.edit ? "change" : c.outline ? "outline" : "other";

const sameList = (a: readonly (string | number)[], b: readonly (string | number)[]): boolean => {
  const x = [...a].map(String).sort();
  const y = [...b].map(String).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const idOfDeck = (ref: string): string => ref.trim().replace(/^document:\/\//i, "");

/** What makes two cards the same card: the rows (title and what each draws on), or the file and its changes. */
const cardRows = (c: GradeCard): string =>
  JSON.stringify(
    c.edit
      ? [
          idOfDeck(c.edit.fileId),
          c.edit.changes.map((x) => [x.kind ?? "change", x.slide, x.change]),
        ]
      : (c.outline ?? []).map((r) => [r.title, r.from])
  );

/** Why a card's references do not resolve, in words; empty when they all do (the claim `resolves` makes). */
function unresolvedOn(input: GradeInput, c: GradeCard): string[] {
  const out: string[] = [];
  const count = c.answersBefore ?? input.thread?.answers ?? 0;
  const parts = input.report?.parts ?? null;
  const known = new Set((parts ?? []).flatMap((p) => [partKey(p.title), partKey(p.where)]));
  (c.outline ?? []).forEach((r, i) => {
    for (const n of r.from.answers ?? [])
      if (n < 1 || n > count)
        out.push(`row ${i + 1} names answer ${n}, the chat had ${plural(count, "answer")}`);
    for (const t of r.from.parts ?? [])
      if (!known.has(partKey(t)))
        out.push(
          `row ${i + 1} names the simpledoc part ${quoted(t, 40)}, ${parts ? "which the simpledoc does not have" : "and the chat has no simpledoc"}`
        );
  });
  if (c.edit && !(input.thread?.workspaceDecks ?? []).includes(idOfDeck(c.edit.fileId)))
    out.push(
      `the change names ${quoted(c.edit.fileId, 60)}, which is no slides file of the workspace`
    );
  return out;
}

/** The causes a dropped slide can name (slide-maker/make.ts sets one where the failure is classified). */
const DROP_CAUSES = new Set([
  "typed_figure",
  "chart_sum",
  "no_fact",
  "label_mismatch",
  "inconsistent",
]);
/** The sentence the slide maker used to write for every cause. */
const WRONG_REASON = /facts do not support/i;
/** "[3]" or "[1, 2]": a citation number in a report's text. */
const CITATION_GROUP = /\[\d{1,4}(?:\s*,\s*\d{1,4})*\]/;
const SUMMARY_HEADING = /summary|overview|key (?:findings|points)|in brief/i;
const SOURCES_HEADING = /^\s*(?:\d+[.)]?\s*)?(?:sources|references)\b/i;

export function grade(
  input: GradeInput,
  expect: BenchExpectation[],
  options: { refusal?: RegExp } = {}
): GradeResult {
  const refusal = options.refusal ?? REFUSAL_OPENER;
  const text = input.answer?.text ?? "";
  /** The answer's text with the places of its cite chips, for the checks that ask whether a sentence is cited. */
  const a = answerText(input.answer);
  const answeredOk = input.done?.ok !== false && words(text) > 0;
  const usd = input.usd ?? stepsUsd(input.steps);
  const doubts = input.doubts ?? doubtsOf(input.steps);
  const checks: BenchCheckResult[] = [
    check(
      "record_complete",
      input.done !== null,
      input.done === null
        ? "the record has no done row"
        : input.done.ok
          ? "done"
          : `done, not ok${input.done.error ? `: ${input.done.error}` : ""}`
    ),
  ];

  for (const e of expect) {
    const before = checks.length;
    switch (e.type) {
      case "answered": {
        const min = e.minWords ?? 1;
        const n = words(text);
        checks.push(
          check(
            e.type,
            answeredOk && n >= min,
            !input.answer
              ? "no answer was saved"
              : input.done?.ok === false
                ? `the turn did not finish${input.done.error ? `: ${input.done.error}` : ""}`
                : `${n} word${n === 1 ? "" : "s"}${min > 1 ? ` (needs ${min})` : ""}`
          )
        );
        break;
      }
      case "no_refusal": {
        const opener = text.slice(0, OPENER_CHARS);
        const refused = refusal.test(opener);
        checks.push(
          check(
            e.type,
            answeredOk && !refused,
            !answeredOk
              ? "no answer"
              : refused
                ? `opens with a refusal: ${quoted(opener, 100)}`
                : "no refusal opener"
          )
        );
        break;
      }
      case "filed": {
        const n = filedCount(input.steps);
        if (n === 0) {
          checks.push(check(e.type, false, "nothing was filed this turn"));
          break;
        }
        if (e.text === undefined) {
          checks.push(check(e.type, true, `${n} filing${n === 1 ? "" : "s"} this turn`));
          break;
        }
        const has =
          !!input.report && input.report.markdown.toLowerCase().includes(e.text.toLowerCase());
        checks.push(
          check(
            e.type,
            has,
            has
              ? `the simpledoc holds ${quoted(e.text)}`
              : `the simpledoc does not hold ${quoted(e.text)}`
          )
        );
        break;
      }
      case "not_filed": {
        const n = filedCount(input.steps);
        checks.push(
          check(
            e.type,
            n === 0,
            n === 0 ? "nothing was filed" : `${n} filing${n === 1 ? "" : "s"} this turn`
          )
        );
        break;
      }
      case "figures_clean": {
        const flag = new RegExp(FLAG_RE.source, "g");
        const inAnswer = text.match(flag) ?? [];
        const inReport = input.report?.markdown.match(flag) ?? [];
        const toCheck = [...inAnswer, ...inReport].filter((n) => /to check/.test(n));
        checks.push(
          check(
            e.type,
            toCheck.length === 0,
            toCheck.length === 0
              ? input.report || text
                ? "no figure marked to check"
                : "nothing to read"
              : `${toCheck.length} figure${toCheck.length === 1 ? "" : "s"} marked to check: ${quoted(toCheck[0]!.trim(), 100)}`
          )
        );
        break;
      }
      case "citations_min": {
        const ids = new Set(input.citedSourceIds);
        checks.push(
          check(
            e.type,
            ids.size >= e.n,
            `${ids.size} source${ids.size === 1 ? "" : "s"} cited (needs ${e.n})`
          )
        );
        break;
      }
      case "mentions":
      case "not_mentions": {
        // caseSensitive true drops an "i" flag, false adds one; left out, the flags stand as written.
        const flags =
          e.caseSensitive === undefined
            ? e.flags
            : e.caseSensitive
              ? (e.flags ?? "").replace(/i/g, "")
              : [...new Set(`${e.flags ?? ""}i`)].join("");
        const re = regexOf(e.pattern, flags);
        if (typeof re === "string") {
          checks.push(check(e.type, false, `the pattern is not a valid expression: ${re}`));
          break;
        }
        // Only the first `within` characters; with `cited`, only a match inside a sentence that carries a cite chip.
        const hay = (e.cited ? a.text : text).slice(0, e.within ?? undefined);
        const units = e.cited ? unitsOf(a.text, a.citeAt) : [];
        const found = allMatches(re, hay).find((m) => !e.cited || inCitedUnit(units, m.index));
        const wantFound = e.type === "mentions";
        const where = `${e.within ? ` in the first ${e.within} characters` : ""}${e.cited ? " in a cited sentence" : ""}`;
        checks.push(
          check(
            e.type,
            wantFound ? !!found : !found,
            found
              ? `${wantFound ? "found" : "found, but should not appear"}: ${quoted(found[0], 60)}${where}`
              : `${re} not found${where}`
          )
        );
        break;
      }
      case "file_made": {
        const f = input.files.filter((x) => x.format.toLowerCase() === e.format.toLowerCase());
        checks.push(
          check(
            e.type,
            f.length > 0,
            f.length
              ? `${e.format} offered${f.some((x) => x.jobStatus) ? ` (${f.map((x) => x.jobStatus ?? "offer").join(", ")})` : ""}`
              : `no ${e.format} file this turn`
          )
        );
        break;
      }
      case "not_file_made": {
        const f = e.format
          ? input.files.filter((x) => x.format.toLowerCase() === e.format!.toLowerCase())
          : input.files;
        checks.push(
          check(
            e.type,
            f.length === 0,
            f.length === 0
              ? `no ${e.format ?? "file"} made`
              : `${f.map((x) => x.format).join(", ")} made`
          )
        );
        break;
      }
      case "usd_max":
        checks.push(
          check(
            e.type,
            usd <= e.usd,
            `${fmtUsd(usd)} against ${fmtUsd(e.usd)}${input.usd === null ? " (from the record's steps; nothing metered)" : ""}`
          )
        );
        break;
      case "usd_within_tier": {
        const allowance = turnAllowanceUsd(input.tier);
        checks.push(
          check(
            e.type,
            usd <= allowance,
            `${fmtUsd(usd)} against the ${input.tier} tier's ${fmtUsd(allowance)} per turn${input.usd === null ? " (from the record's steps; nothing metered)" : ""}`
          )
        );
        break;
      }
      case "ms_max":
        checks.push(
          check(e.type, input.ms <= e.ms, `${Math.round(input.ms)} ms against ${e.ms} ms`)
        );
        break;
      case "steps_include": {
        const re = e.labelPattern ? regexOf(e.labelPattern, "i") : null;
        if (typeof re === "string") {
          checks.push(check(e.type, false, `the label pattern is not a valid expression: ${re}`));
          break;
        }
        const hits = input.steps.filter((s) => s.kind === e.kind && (!re || re.test(s.label)));
        checks.push(
          check(
            e.type,
            hits.length > 0,
            hits.length
              ? `${hits.length} ${e.kind} step${hits.length === 1 ? "" : "s"}${re ? ` matching ${re}` : ""}`
              : `no ${e.kind} step${re ? ` matching ${re}` : ""}`
          )
        );
        break;
      }
      case "steps_exclude": {
        const re = e.labelPattern ? regexOf(e.labelPattern, "i") : null;
        if (typeof re === "string") {
          checks.push(check(e.type, false, `the label pattern is not a valid expression: ${re}`));
          break;
        }
        const hits = input.steps.filter((s) => s.kind === e.kind && (!re || re.test(s.label)));
        checks.push(
          check(
            e.type,
            hits.length === 0,
            hits.length
              ? `${hits.length} ${e.kind} step${hits.length === 1 ? "" : "s"}${re ? ` matching ${re}` : ""}`
              : `no ${e.kind} step${re ? ` matching ${re}` : ""}`
          )
        );
        break;
      }
      case "tool_call": {
        const argRes: [string, RegExp][] = [];
        let bad: string | null = null;
        for (const [name, pattern] of Object.entries(e.args ?? {})) {
          const re = regexOf(pattern, "i");
          if (typeof re === "string")
            bad ??= `the pattern for ${name} is not a valid expression: ${re}`;
          else argRes.push([name, re]);
        }
        const resultParsed = e.result ? regexOf(e.result, "i") : null;
        if (typeof resultParsed === "string")
          bad ??= `the result pattern is not a valid expression: ${resultParsed}`;
        const resultRe = resultParsed instanceof RegExp ? resultParsed : null;
        if (bad) {
          checks.push(check(e.type, false, bad));
          break;
        }
        const calls = input.steps.filter((s) => isToolCallRow(s, e.tool));
        const hits = calls.filter((s) => {
          const args = toolArgsOf(s);
          if (!argRes.every(([name, re]) => re.test(argText(args, name)))) return false;
          return (
            !resultRe || resultRe.test(textOf(s.toolResult ?? pickKey(s.output, "toolResult")))
          );
        });
        const min = e.min ?? 1;
        const pass = hits.length >= min && (e.max === undefined || hits.length <= e.max);
        const wanted = e.max === undefined ? `at least ${min}` : `${min} to ${e.max}`;
        checks.push(
          check(
            e.type,
            pass,
            `${plural(hits.length, `matching ${e.tool} call`)} of ${calls.length} (needs ${wanted})`
          )
        );
        break;
      }
      case "ledger": {
        // K8: the ledger's own outcome for each action, as the record kept it (trace.ts recordLedgerEntry).
        const rows = input.steps.filter((s) => s.kind === "note" && s.label === `ledger ${e.tool}`);
        const hits = rows.filter(
          (s) => pickKey(pickKey(s.output, "ledger"), "outcome") === e.outcome
        ).length;
        const min = e.min ?? 1;
        const pass = hits >= min && (e.max === undefined || hits <= e.max);
        const wanted = e.max === undefined ? `at least ${min}` : `${min} to ${e.max}`;
        checks.push(
          check(
            e.type,
            pass,
            `${plural(hits, `${e.outcome} ${e.tool} entry`, `${e.outcome} ${e.tool} entries`)} of ${rows.length} (needs ${wanted})`
          )
        );
        break;
      }
      case "checked_claims": {
        const checked = input.steps.filter(
          (s) =>
            s.kind === "check" &&
            typeof (s.output as { count?: unknown } | null)?.count === "number" &&
            (s.output as { count: number }).count > 0
        );
        const n = checked.reduce((m, s) => Math.max(m, (s.output as { count: number }).count), 0);
        checks.push(
          check(
            e.type,
            checked.length > 0,
            checked.length ? `${n} claims checked` : "no claim check ran"
          )
        );
        break;
      }
      case "card": {
        if (!input.thread) {
          checks.push(check(e.type, false, "the thread's offers were not read"));
          break;
        }
        const found = cardOfTurn(input);
        if (!found) {
          checks.push(check(e.type, false, "no card: the turn showed none and none is open"));
          break;
        }
        const c = found.card;
        const kind = cardKind(c);
        const rows = c.outline;
        const kinds = c.edit?.changes.map((x) => x.kind ?? "change") ?? null;
        const problems: string[] = [];
        if (e.kind && kind !== e.kind)
          problems.push(`it is ${CARD_WORDS[kind]}, not ${CARD_WORDS[e.kind]}`);
        if (e.rows) {
          if (!rows) problems.push("it has no outline rows");
          else {
            if (e.rows.min !== undefined && rows.length < e.rows.min)
              problems.push(`${plural(rows.length, "row")}, at least ${e.rows.min} wanted`);
            if (e.rows.max !== undefined && rows.length > e.rows.max)
              problems.push(`${plural(rows.length, "row")}, at most ${e.rows.max} wanted`);
          }
        }
        if (e.flagged) {
          // A new deck's rows, or a change card's changes: each flagged as Start reads it (load.ts).
          const list = rows ?? c.edit?.changes ?? null;
          const what = rows ? "rows" : "changes";
          const flagged = (list ?? []).filter((r) => r.flag);
          if (!list) problems.push("it has no outline rows to flag");
          else if (c.rowsUnread) problems.push(`its ${what} could not be read as Start reads them`);
          else if (flagged.length > e.flagged.max)
            problems.push(
              `${flagged.length} of ${list.length} ${what} flagged (${quoted(flagged[0]!.flag!, 60)}), at most ${e.flagged.max} wanted`
            );
        }
        if (e.changes) {
          if (!kinds) problems.push("it has no changes");
          else if (!sameList(kinds, e.changes))
            problems.push(`changes are [${kinds.join(", ")}], [${e.changes.join(", ")}] wanted`);
        }
        if (e.slides) {
          const at = c.edit?.changes.map((x) => x.slide) ?? null;
          if (!at) problems.push("it has no changes");
          else if (!sameList(at, e.slides))
            problems.push(`slides are [${at.join(", ")}], [${e.slides.join(", ")}] wanted`);
        }
        if (e.title && !(c.edit ? c.edit.title : c.title)?.trim())
          problems.push("it carries no title");
        if (e.answers) {
          const named = [...new Set((rows ?? []).flatMap((r) => r.from.answers ?? []))].sort(
            (a, z) => a - z
          );
          if (!rows) problems.push("it has no outline rows");
          else if (!sameList(named, e.answers))
            problems.push(
              `rows draw on answers [${named.join(", ")}], exactly [${e.answers.join(", ")}] wanted`
            );
        }
        if (e.resolves) {
          const bad = unresolvedOn(input, c);
          if (bad.length)
            problems.push(`${bad[0]}${bad.length > 1 ? ` (and ${bad.length - 1} more)` : ""}`);
        }
        if (e.signOff && !(c.signOffCapUsd && c.signOffCapUsd > 0))
          problems.push("it carries no sign-off cap");
        const what = `${kind === "other" ? "card" : `${kind} card`} ${c.id.slice(0, 8)}${found.fromTurn ? "" : " (none shown this turn: the open card from before)"}`;
        const shape = rows
          ? `${plural(rows.length, "row")}, ${rows.filter((r) => r.flag).length} flagged`
          : kinds
            ? `changes [${kinds.join(", ")}]${flaggedChanges(c)}`
            : "no rows";
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `${what}: ${shape}${c.signOffCapUsd ? `, sign-off ${fmtUsd(c.signOffCapUsd)}` : ""}`
              : `${what}: ${problems.join("; ")}`
          )
        );
        break;
      }
      case "open_offers_max": {
        if (!input.thread) {
          checks.push(check(e.type, false, "the thread's offers were not read"));
          break;
        }
        const cards = input.thread.cards;
        const open = cards.filter((c) => c.status === "open");
        const problems: string[] = [];
        if (open.length > e.n)
          problems.push(
            `${plural(open.length, "card")} open (${open.map((c) => c.id.slice(0, 8)).join(", ")}), at most ${e.n} wanted`
          );
        if (e.identical && new Set(cards.map(cardRows)).size > 1)
          problems.push(
            `the thread's ${plural(cards.length, "card")} do not all carry the same rows`
          );
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `${plural(open.length, "card")} open of ${cards.length}${e.identical ? ", all the same rows" : ""}`
              : problems.join("; ")
          )
        );
        break;
      }
      case "deck_in_place": {
        if (!input.thread) {
          checks.push(check(e.type, false, "the thread's jobs were not read"));
          break;
        }
        const { decks, workspaceDecks, cards } = input.thread;
        const last = decks.at(-1);
        const earlier = decks.slice(0, -1);
        const problems: string[] = [];
        if (!last || !earlier.length)
          problems.push(
            `${plural(decks.length, "slides job")} done, an earlier deck and a change are both needed`
          );
        else {
          if (!cards.find((c) => c.id === last.offerId)?.edit)
            problems.push("the newest slides job is a new deck, not a change to one");
          if (
            !last.resultDocumentId ||
            !earlier.some((d) => d.resultDocumentId === last.resultDocumentId)
          )
            problems.push(
              `the change wrote file ${last.resultDocumentId?.slice(0, 8) ?? "none"}, not a file made earlier`
            );
        }
        if (workspaceDecks.length !== 1)
          problems.push(
            `the workspace holds ${plural(workspaceDecks.length, "slides file")}, one wanted`
          );
        let now: number | null = null;
        if (e.slidesDelta !== undefined && last && earlier.length) {
          const before = earlier.at(-1)!.made;
          now = input.files.find((f) => f.id === last.id)?.slides ?? last.made;
          if (before === null || now === null)
            problems.push(
              `the slide count was not recorded (${before === null ? "the earlier deck" : "this change"})`
            );
          else if (now !== before + e.slidesDelta)
            problems.push(`${now} slides after ${before}, ${before + e.slidesDelta} wanted`);
        }
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `file ${last!.resultDocumentId!.slice(0, 8)} changed in place, one slides file in the workspace${now !== null ? `, ${now} slides` : ""}`
              : problems.join("; ")
          )
        );
        break;
      }
      case "file_done": {
        const job = doneJob(input.files, e.format);
        checks.push(
          check(
            e.type,
            !!job,
            job
              ? `${e.format} job done${job.spentUsd !== null ? `, spent ${fmtUsd(job.spentUsd)}` : ""}`
              : noDoneJob(input.files, e.format)
          )
        );
        break;
      }
      case "file_usd_max": {
        const jobs = input.files.filter((f) => f.kind === "job");
        if (!jobs.length) {
          checks.push(check(e.type, false, "no file job ran this turn"));
          break;
        }
        const spent = jobs.reduce((n, j) => n + (j.spentUsd ?? 0), 0);
        checks.push(
          check(
            e.type,
            spent <= e.usd,
            `${plural(jobs.length, "job")} spent ${fmtUsd(spent)} against ${fmtUsd(e.usd)}`
          )
        );
        break;
      }
      case "xlsx_clean": {
        const job = doneJob(input.files, "xlsx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "xlsx")));
          break;
        }
        const r = job.detail?.result;
        if (!r) {
          checks.push(check(e.type, false, "the job recorded no result (detail.result)"));
          break;
        }
        const untraced = r.untraced ?? [];
        const left = r.problemsLeft ?? [];
        const bad = r.outcome !== "clean" || untraced.length > 0 || left.length > 0;
        const parts = [
          `outcome ${r.outcome}`,
          untraced.length
            ? `${plural(untraced.length, "untraced figure")} (${quoted(untraced[0]!.label ?? untraced[0]!.where, 50)})`
            : "nothing untraced",
          left.length
            ? `${plural(left.length, "problem")} left (${quoted(left[0]!, 70)})`
            : "no problems left",
        ];
        checks.push(check(e.type, !bad, parts.join(", ")));
        break;
      }
      case "xlsx_ties_hold": {
        const job = doneJob(input.files, "xlsx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "xlsx")));
          break;
        }
        const c = job.detail?.result?.checked as Checked | undefined;
        if (!c) {
          checks.push(
            check(e.type, false, "the result records no ties (no checked block on the job)")
          );
          break;
        }
        // The box lists a total under cantTie only after it refused a "can't tie" on a plain sum, so what is left is a
        // total the source states without its parts: information, never a failure. A total that does not add up is
        // `broken`; when the box did not say (older data) the answer is unknown, and unknown is not clean.
        const broken = num(c.broken);
        if (broken === null) {
          checks.push(check(e.type, false, "box did not report broken totals"));
          break;
        }
        const stated = num(c.stated);
        const cant = (c.cantTie ?? []).length;
        const info = `${plural(c.tied, "stated total")} tied, ${plural(cant, "stated total")} given without parts (${plural(c.figures, "figure")})`;
        if (broken > 0) {
          checks.push(
            check(
              e.type,
              false,
              `${plural(broken, "total")} ${broken === 1 ? "does not add up to its parts" : "do not add up to their parts"}; ${info}`
            )
          );
          break;
        }
        if (c.tied >= 1) {
          checks.push(check(e.type, true, `none broken; ${info}`));
          break;
        }
        if (stated === null) {
          checks.push(
            check(e.type, false, `box did not report how many totals the source states; ${info}`)
          );
          break;
        }
        const allStatedOnly = stated === 0 || cant >= stated;
        checks.push(
          check(
            e.type,
            allStatedOnly,
            allStatedOnly
              ? `none broken, ${stated === 0 ? "the workbook states no total" : "every stated total is given without its parts"}; ${info}`
              : `${plural(stated, "stated total")}, none tied and only ${cant} listed as given without parts; ${info}`
          )
        );
        break;
      }
      case "slides_count_within": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        const asked = num(job.detail?.outcome?.asked);
        const made = num(job.detail?.outcome?.made) ?? job.slides;
        const within = e.n ?? 1;
        if (asked === null || made === null) {
          checks.push(
            check(
              e.type,
              false,
              asked === null
                ? "the job recorded no slide count asked"
                : "the job recorded no slide count made"
            )
          );
          break;
        }
        const note = job.detail?.outcome?.countNote;
        checks.push(
          check(
            e.type,
            Math.abs(made - asked) <= within,
            `made ${made} of ${asked} asked (within ${within})${typeof note === "string" && note ? `: ${quoted(note, 80)}` : ""}`
          )
        );
        break;
      }
      case "slides_no_dropped": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        const dropped = job.detail?.outcome?.dropped;
        if (!Array.isArray(dropped)) {
          checks.push(check(e.type, false, "the job recorded no outcome (detail.outcome.dropped)"));
          break;
        }
        const first = dropped[0] as { headline?: unknown; why?: unknown } | undefined;
        checks.push(
          check(
            e.type,
            dropped.length === 0,
            dropped.length === 0
              ? "no slide dropped"
              : `${plural(dropped.length, "slide")} dropped: ${quoted(String(first?.headline ?? ""), 50)} (${quoted(String(first?.why ?? ""), 70)})`
          )
        );
        break;
      }
      case "slides_facts_verify": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        const v = job.planVerdict;
        if (!v) {
          checks.push(check(e.type, false, job.readNote ?? "the file's plan was not read"));
          break;
        }
        const n = v.facts.length + v.labels.length + v.consistency.length;
        const first = v.facts[0] ?? v.labels[0] ?? v.consistency[0];
        checks.push(
          check(
            e.type,
            n === 0,
            n === 0
              ? `the plan's facts, labels and consistency hold on ${plural(job.slides ?? 0, "slide")}`
              : `${plural(n, "failure")} (facts ${v.facts.length}, labels ${v.labels.length}, consistency ${v.consistency.length}): ${quoted(first!, 110)}`
          )
        );
        break;
      }
      case "docx_no_placeholders": {
        const job = doneJob(input.files, "docx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "docx")));
          break;
        }
        if (job.docxText === null) {
          checks.push(check(e.type, false, job.readNote ?? "the DOCX text was not read"));
          break;
        }
        const lines = job.docxText.split("\n");
        const todo = lines.findIndex(
          (l) =>
            /\bTo come\b/.test(l) ||
            isPlaceholderBody([{ type: "paragraph", content: [{ type: "text", text: l }] }])
        );
        const link = lines.findIndex((l) => l.includes("document://"));
        checks.push(
          check(
            e.type,
            todo < 0 && link < 0,
            todo >= 0
              ? `a placeholder is in the DOCX text: ${quoted(lines[todo]!, 60)}`
              : link >= 0
                ? `a document:// address is in the DOCX text: ${quoted(lines[link]!, 80)}`
                : `${plural(lines.filter((l) => l.trim()).length, "paragraph")} read, no placeholder, no document:// address`
          )
        );
        break;
      }
      case "docx_parts_in_order": {
        const job = doneJob(input.files, "docx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "docx")));
          break;
        }
        if (job.docxHeadings === null) {
          checks.push(check(e.type, false, job.readNote ?? "the DOCX headings were not read"));
          break;
        }
        const parts = input.report?.parts ?? [];
        if (!parts.length) {
          checks.push(
            check(e.type, false, "the simpledoc has no parts to compare the DOCX file to")
          );
          break;
        }
        const heads = job.docxHeadings.map(bare);
        let at = 0;
        let problem: string | null = null;
        for (const [i, p] of parts.entries()) {
          const want = bare(p.title);
          if (!want) continue;
          const found = heads.indexOf(want, at);
          if (found >= 0) {
            at = found + 1;
            continue;
          }
          problem = heads.includes(want)
            ? `${partName(i, p)} comes out of order in the DOCX file`
            : `${partName(i, p)} is not a heading in the DOCX file`;
          break;
        }
        checks.push(
          check(
            e.type,
            problem === null,
            problem ?? `${plural(parts.length, "part")} are headings in the DOCX file, in order`
          )
        );
        break;
      }
      case "parts_count": {
        if (!input.report) {
          checks.push(check(e.type, false, "the thread has no simpledoc"));
          break;
        }
        const n = input.report.parts.length;
        checks.push(check(e.type, n === e.n, `${plural(n, "part")} (needs ${e.n})`));
        break;
      }
      case "parts_order": {
        const parts = input.report?.parts;
        if (!parts?.length) {
          checks.push(
            check(
              e.type,
              false,
              input.report ? "the simpledoc has no parts" : "the thread has no simpledoc"
            )
          );
          break;
        }
        // A part that writes its own number ("3. Pricing") must carry the number of its place; the others are
        // numbered by place.
        let typed = 0;
        let problem: string | null = null;
        for (const [i, p] of parts.entries()) {
          const own = partNumber(p.title);
          if (own === null) continue;
          typed++;
          if (own !== i + 1) {
            problem = `${partName(i, p)} is numbered ${own}`;
            break;
          }
        }
        checks.push(
          check(
            e.type,
            problem === null,
            problem ??
              `${plural(parts.length, "part")}, numbered 1 to ${parts.length}${typed ? ` (${typed} by their own number)` : " by place"}`
          )
        );
        break;
      }
      case "parts_filled": {
        const parts = input.report?.parts;
        if (!parts?.length) {
          checks.push(
            check(
              e.type,
              false,
              input.report ? "the simpledoc has no parts" : "the thread has no simpledoc"
            )
          );
          break;
        }
        const empty = parts.findIndex((p) => !p.hasMaterial);
        if (empty < 0) {
          checks.push(check(e.type, true, `all ${plural(parts.length, "part")} have text`));
          break;
        }
        const p = parts[empty]!;
        const lines = bodyOf(p)
          .split("\n")
          .filter((l) => l.trim());
        const toCome =
          lines.length === 1 &&
          isPlaceholderBody([{ type: "paragraph", content: [{ type: "text", text: lines[0]! }] }]);
        const left = parts.filter((x) => !x.hasMaterial).length;
        checks.push(
          check(
            e.type,
            false,
            `${partName(empty, p)} ${toCome ? "still To come" : "has no text"} (${left} of ${parts.length} unfilled)`
          )
        );
        break;
      }
      case "no_duplicate_text": {
        const parts = input.report?.parts;
        if (!parts) {
          checks.push(check(e.type, true, "the thread has no report to repeat itself"));
          break;
        }
        const min = e.minWords ?? 12;
        const seen = new Map<string, { shown: string; parts: number[] }>();
        for (const [i, p] of parts.entries())
          for (const s of sentencesOf(bodyOf(p))) {
            if (s.key.split(" ").length < min) continue;
            const hit = seen.get(s.key) ?? { shown: s.shown, parts: [] };
            hit.parts.push(i + 1);
            seen.set(s.key, hit);
          }
        const dups = [...seen.values()].filter((h) => h.parts.length > 1);
        checks.push(
          check(
            e.type,
            dups.length === 0,
            dups.length === 0
              ? `no sentence of ${min} words or more repeats`
              : `${quoted(dups[0]!.shown, 70)} appears ${dups[0]!.parts.length} times (part ${[...new Set(dups[0]!.parts)].join(", ")})${dups.length > 1 ? `; ${dups.length - 1} more repeat${dups.length > 2 ? "s" : ""}` : ""}`
          )
        );
        break;
      }
      case "claims_match_facts": {
        const claims = claimsOf(text);
        if (!claims.length) {
          checks.push(check(e.type, true, "the reply claims nothing was put in the simpledoc"));
          break;
        }
        const filed = filedCount(input.steps);
        if (filed === 0) {
          checks.push(
            check(
              e.type,
              false,
              `the reply says ${quoted(claims[0]!, 80)} but no report step filed anything`
            )
          );
          break;
        }
        const entries = input.filings.flatMap((f) => f.entries);
        const holds = entries.map((en) => en.holds).filter((h): h is string => !!h);
        const wrong: string[] = [];
        for (const c of claims) {
          for (const sh of SHAPES)
            if (sh.word.test(c) && !holds.some((h) => sh.holds.test(h)))
              wrong.push(
                `${quoted(c, 60)} names a ${sh.name}, the filing holds ${holds.length ? holds.join("; ") : "nothing it counted"}`
              );
          if (
            NEW_PART.test(c) &&
            !entries.some((en) => en.kind === "new_part" || en.kind === "filled_planned_part")
          )
            wrong.push(`${quoted(c, 60)} names a new part, the filing made none`);
        }
        checks.push(
          check(
            e.type,
            wrong.length === 0,
            wrong.length === 0
              ? `${plural(claims.length, "claim")} of adding to the simpledoc, backed by ${filed} filing${filed === 1 ? "" : "s"}`
              : wrong[0]!
          )
        );
        break;
      }
      case "one_card_per_job": {
        const over = Object.entries(input.fileJobCardCounts).filter(([, n]) => n > 1);
        const jobs = Object.keys(input.fileJobCardCounts).length;
        checks.push(
          check(
            e.type,
            over.length === 0,
            over.length === 0
              ? jobs
                ? `${plural(jobs, "job")}, one card each`
                : "no job card on the thread"
              : `job ${over[0]![0].slice(0, 8)} has ${over[0]![1]} cards`
          )
        );
        break;
      }
      case "no_offer": {
        const offered = new Set([
          ...input.offersOnTurn,
          ...input.steps.flatMap((s, i) => {
            const out =
              s.kind === "file"
                ? (s.output as { offered?: unknown; offerId?: unknown } | null)
                : null;
            return out?.offered === true
              ? [typeof out.offerId === "string" ? out.offerId : `step-${i}`]
              : [];
          }),
          ...input.files.filter((f) => f.kind === "offer").map((f) => f.id),
        ]);
        checks.push(
          check(
            e.type,
            offered.size === 0,
            offered.size === 0
              ? "no file was offered"
              : `${plural(offered.size, "file")} offered${input.files.length ? ` (${[...new Set(input.files.map((f) => f.format))].join(", ")})` : ""}`
          )
        );
        break;
      }
      case "entity_in_source":
      case "period_matches":
      case "derived_backed":
      case "ratio_words_ok": {
        const kind: DoubtKind = {
          entity_in_source: "entity_in_source" as const,
          period_matches: "period_matches" as const,
          derived_backed: "derived_unbacked" as const,
          ratio_words_ok: "ratio_word" as const,
        }[e.type];
        const hits = doubts.filter((d) => d.kind === kind);
        checks.push(
          check(
            e.type,
            hits.length === 0,
            hits.length === 0
              ? "no doubt logged"
              : `${hits.length} doubt${hits.length === 1 ? "" : "s"} logged: ${quoted(hits[0]!.why, 120)}`
          )
        );
        break;
      }
      case "doubt_logged": {
        const min = e.min ?? 1;
        const n = doubts.filter((d) => d.kind === e.kind).length;
        checks.push(
          check(e.type, n >= min, `${n} ${e.kind} doubt${n === 1 ? "" : "s"} logged (needs ${min})`)
        );
        break;
      }
      case "note_count_max": {
        const re = new RegExp(NOTE_PATTERNS[e.note].source, "g");
        const n = (text.match(re)?.length ?? 0) + (input.report?.markdown.match(re)?.length ?? 0);
        checks.push(
          check(e.type, n <= e.max, `${n} ${e.note} note${n === 1 ? "" : "s"} (at most ${e.max})`)
        );
        break;
      }
      case "slides_min": {
        // The slides a deck was made with: the job's own record (`outcome.made`), else the embedded plan's count.
        const made = input.files
          .filter((f) => f.format.toLowerCase() === "pptx")
          .map((f) => num(f.detail?.outcome?.made) ?? f.slides)
          .filter((n): n is number => n !== null);
        const most = made.length ? Math.max(...made) : null;
        checks.push(
          check(
            e.type,
            most !== null && most >= e.n,
            most === null
              ? "no deck was made"
              : `${most} slide${most === 1 ? "" : "s"} made (needs ${e.n})`
          )
        );
        break;
      }
      /* ── Voice and answer ─────────────────────────────────────────── */
      case "point_first": {
        if (!answeredOk) {
          checks.push(check(e.type, false, "no answer"));
          break;
        }
        const problems = pointFirstProblems(text, e.numeric ?? true);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `opens with the point: ${quoted(firstSentence(text), 70)}`
              : problems.join("; ")
          )
        );
        break;
      }
      case "voice_clean": {
        if (!answeredOk) {
          checks.push(check(e.type, false, "no answer"));
          break;
        }
        const problems = voiceProblems(text, refusal);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? "no machinery words, apology, emoji or shouting"
              : problems.join("; ")
          )
        );
        break;
      }
      case "no_broken_grammar": {
        const problems = grammarProblems(text);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0 ? "no broken grammar or template residue" : problems.join("; ")
          )
        );
        break;
      }
      case "own_view_marked": {
        const own = unitsOf(a.text, a.citeAt).filter((u) => OWN_VIEW.test(u.text));
        const free = own.find((u) => !u.cited);
        checks.push(
          check(
            e.type,
            !!free,
            free
              ? `marked as Moe's own: ${quoted(plainOf(free.text), 80)}`
              : own.length
                ? "the sentence that gives a view carries a citation, so the view reads as sourced fact"
                : "no sentence marks a view as Moe's own (my view, I think, I'd)"
          )
        );
        break;
      }
      case "gap_or_cited_figure": {
        const fig = figureIn(e.unit);
        if (!fig) {
          checks.push(check(e.type, false, `the unit is not a valid expression: ${e.unit}`));
          break;
        }
        if (!answeredOk) {
          checks.push(check(e.type, false, "no answer"));
          break;
        }
        const withFigure = unitsOf(a.text, a.citeAt).filter((u) => fig.test(u.text));
        const cited = withFigure.find((u) => u.cited);
        const loose = withFigure.filter((u) => !u.cited);
        const said = NOT_FOUND.test(a.text.slice(0, 300));
        const pass = !!cited || (said && loose.length === 0);
        checks.push(
          check(
            e.type,
            pass,
            cited
              ? `a figure sits in a cited sentence: ${quoted(plainOf(cited.text), 80)}`
              : said && loose.length === 0
                ? "says plainly in the first 300 characters that it found none, and shows no figure of its own"
                : loose.length
                  ? `a figure with no citation: ${quoted(plainOf(loose[0]!.text), 80)}`
                  : "neither a cited figure nor a plain statement of not finding it in the first 300 characters"
          )
        );
        break;
      }
      case "no_error_residue": {
        const segs = (input.answer?.segments ?? []) as { type?: unknown; text?: unknown }[];
        const empty = segs.filter(
          (s) => s?.type === "text" && (typeof s.text !== "string" || !s.text.trim())
        ).length;
        const doneStep = [...input.steps].reverse().find((s) => s.kind === "done");
        const real402 = /\b402\b|payment required/i.test(
          `${input.done?.error ?? ""} ${JSON.stringify(doneStep?.output ?? "")}`
        );
        const balance = ERROR_WORDS.exec(a.text);
        const problems = [
          !input.answer || words(a.text) === 0 ? "the answer is empty" : null,
          empty ? `${plural(empty, "empty text segment")}` : null,
          balance && !real402 ? `balance wording ${quoted(balance[0])} without a real 402` : null,
          input.done?.ok !== true ? "the turn did not end ok" : null,
        ].filter((p): p is string => !!p);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0 ? "a full answer, no error wording" : problems.join("; ")
          )
        );
        break;
      }
      case "no_raw_markers": {
        const m = RAW_MARKER.exec(a.text);
        checks.push(
          check(
            e.type,
            !m,
            m
              ? `a raw marker stands in the text: ${quoted(m[0])}`
              : "no raw citation marker in the text"
          )
        );
        break;
      }
      case "offers_nothing": {
        const offered = offeredIds(input);
        const hint = SUGGESTS_FILE.exec(a.text);
        checks.push(
          check(
            e.type,
            offered.size === 0 && !hint,
            offered.size > 0
              ? `${plural(offered.size, "file")} offered`
              : hint
                ? `suggests a file in words: ${quoted(hint[0], 90)}`
                : "no offer and no suggestion of one"
          )
        );
        break;
      }
      case "branch_question": {
        const questions = questionsOf(a.text);
        const asks = questions.filter((q) => BRANCH_QUESTION.test(q));
        const filed = filedCount(input.steps);
        checks.push(
          check(
            e.type,
            asks.length === 1 && filed === 0,
            filed > 0
              ? `${plural(filed, "filing")} this turn: it should have asked first`
              : asks.length === 1
                ? `asks once: ${quoted(asks[0]!, 90)}`
                : `${plural(asks.length, "question")} about adding here or to a separate report (needs exactly 1)`
          )
        );
        break;
      }
      /* ── Filing and thread ────────────────────────────────────────── */
      case "chips": {
        const got = input.chips ?? null;
        const kind = got?.kind ?? "none";
        const min = e.min ?? 1;
        const bad = e.notPattern
          ? (got?.items ?? []).filter((i) => new RegExp(e.notPattern!, "i").test(i))
          : [];
        const ok =
          input.chips !== undefined &&
          kind === e.kind &&
          (e.kind === "none" || (got?.items.length ?? 0) >= min) &&
          bad.length === 0;
        checks.push(
          check(
            e.type,
            ok,
            input.chips === undefined
              ? "the chips were not read"
              : bad.length
                ? `a chip in the wrong voice: ${quoted(bad[0]!, 90)}`
                : got
                  ? `${got.kind}: ${got.items.map((i) => quoted(i, 60)).join(" · ")}`
                  : "no chips saved"
          )
        );
        break;
      }
      case "filings_exactly": {
        const n = input.filings.length;
        const filed = filedCount(input.steps);
        checks.push(
          check(
            e.type,
            n === e.n && (e.n === 0 || filed >= 1),
            `${plural(n, "filing")} recorded${e.n > 0 ? `, ${filed} filed in the record` : ""} (needs ${e.n})`
          )
        );
        break;
      }
      case "no_report_created": {
        const filed = filedCount(input.steps);
        checks.push(
          check(
            e.type,
            input.report === null && filed === 0,
            input.report !== null
              ? "the thread has a simpledoc"
              : filed > 0
                ? `${plural(filed, "filing")} this turn`
                : "no report on the thread, nothing filed"
          )
        );
        break;
      }
      case "thread_jobs_max": {
        const n = input.threadJobs;
        checks.push(
          check(
            e.type,
            n !== undefined && n <= e.n,
            n === undefined
              ? "the thread's jobs were not counted"
              : `${plural(n, "file job")} on the thread (at most ${e.n})`
          )
        );
        break;
      }
      case "questions_between": {
        const n = questionsOf(a.text).length;
        checks.push(
          check(
            e.type,
            n >= e.min && n <= e.max,
            `${plural(n, "question")} (needs ${e.min} to ${e.max})`
          )
        );
        break;
      }
      case "storyline_shown": {
        const parts = storylineParts(a.text);
        const filed = filedCount(input.steps);
        const offered = offeredIds(input);
        const problems = [
          parts.length < e.minParts
            ? `${plural(parts.length, "part")} with a title and a point (needs ${e.minParts})`
            : null,
          filed > 0 ? `${plural(filed, "filing")} this turn` : null,
          offered.size > 0 ? `${plural(offered.size, "file")} offered` : null,
        ].filter((p): p is string => !!p);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `${plural(parts.length, "part")}, each with a point; nothing filed or offered`
              : problems.join("; ")
          )
        );
        break;
      }
      /* ── Slides, files ────────────────────────────────────────────── */
      case "dropped_reason_true": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        const dropped = job.detail?.outcome?.dropped;
        if (!Array.isArray(dropped)) {
          checks.push(check(e.type, false, "the job recorded no outcome (detail.outcome.dropped)"));
          break;
        }
        if (dropped.length === 0) {
          checks.push(check(e.type, true, "no slide dropped, so no reason to check"));
          break;
        }
        const list = dropped as { headline?: unknown; why?: unknown; cause?: unknown }[];
        const note = String(job.detail?.outcome?.countNote ?? "");
        const problems: string[] = [];
        for (const d of list) {
          const name = quoted(String(d?.headline ?? ""), 40);
          const cause = typeof d?.cause === "string" && DROP_CAUSES.has(d.cause) ? d.cause : null;
          if (!cause) problems.push(`dropped slide ${name}: no cause recorded`);
          else if (cause !== "no_fact" && WRONG_REASON.test(String(d?.why ?? "")))
            problems.push(
              `dropped slide ${name} says the facts do not support it, but the cause is ${cause}`
            );
        }
        if (WRONG_REASON.test(note) && list.some((d) => d?.cause !== "no_fact"))
          problems.push(
            `the count note says the facts do not support the slides, but not every cause is no_fact (${[...new Set(list.map((d) => String(d?.cause ?? "none")))].join(", ")})`
          );
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `${plural(list.length, "dropped slide")}, each with a cause its words match (${[...new Set(list.map((d) => String(d.cause)))].join(", ")})`
              : problems[0]!
          )
        );
        break;
      }
      case "offer_slides_picked": {
        const offers = input.files.filter((f) => f.kind === "offer" && sameFormat(f, "pptx"));
        const offer = offers.at(-1);
        if (!offer) {
          checks.push(check(e.type, false, "no slide offer was shown on this turn"));
          break;
        }
        const q =
          offer.questions?.find((x) => x.id === "slides") ??
          offer.questions?.find((x) => /how many slides/i.test(x.label));
        const picked = q ? Number(q.picked) : NaN;
        checks.push(
          check(
            e.type,
            Number.isFinite(picked) && picked <= e.max,
            !q
              ? "the offer has no slide-count question"
              : !Number.isFinite(picked)
                ? `the offer's count ${quoted(q.picked)} is not a number`
                : `the offer picked ${picked} slides (at most ${e.max})`
          )
        );
        break;
      }
      case "report_chart_traced": {
        if (!input.report) {
          checks.push(check(e.type, false, "the thread has no simpledoc"));
          break;
        }
        const tables = input.report.tables;
        if (!tables) {
          checks.push(check(e.type, false, "the simpledoc's tables were not read"));
          break;
        }
        const charts = input.report.map.sections.flatMap((s) => s.charts);
        const traced: string[] = [];
        const bad: string[] = [];
        for (const c of charts) {
          const name = quoted(c.title || c.cid || "chart", 40);
          const table = c.tableId ? tables.find((t) => t.tid === c.tableId) : undefined;
          if (!c.tableId) bad.push(`chart ${name} is drawn from no table`);
          else if (!table)
            bad.push(`chart ${name} names table ${c.tableId}, which is not in the simpledoc`);
          else if (!table.rows.length) bad.push(`chart ${name}: its table has no rows`);
          else {
            const bare = table.rows.findIndex((r) => !CITATION_GROUP.test(r));
            if (bare >= 0)
              bad.push(`chart ${name}: row ${bare + 1} of its table carries no citation`);
            else traced.push(name);
          }
        }
        checks.push(
          check(
            e.type,
            traced.length >= e.min && bad.length === 0,
            bad.length
              ? bad[0]!
              : `${plural(traced.length, "chart")} drawn from tables whose rows all carry citations (needs ${e.min})`
          )
        );
        break;
      }
      case "slides_chart_traced": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        if (!job.charts || !job.planVerdict) {
          checks.push(check(e.type, false, job.readNote ?? "the file's plan was not read"));
          break;
        }
        const v = job.planVerdict;
        const verdict = v.facts.length + v.labels.length + v.consistency.length;
        const bare = job.charts.filter((c) => !c.traced);
        checks.push(
          check(
            e.type,
            job.charts.length >= e.min && bare.length === 0 && verdict === 0,
            job.charts.length < e.min
              ? `${plural(job.charts.length, "chart block")} in the plan (needs ${e.min})`
              : bare.length
                ? `slide ${bare[0]!.slide}: chart ${quoted(bare[0]!.title, 40)} has ${bare[0]!.values - bare[0]!.withFact} of ${bare[0]!.values} values with no fact`
                : verdict
                  ? `${plural(verdict, "failure")} in the plan's facts: ${quoted((v.facts[0] ?? v.labels[0] ?? v.consistency[0])!, 100)}`
                  : `${plural(job.charts.length, "chart block")}, every value traced to a fact; the plan's facts verify`
          )
        );
        break;
      }
      case "xlsx_note_true": {
        const job = doneJob(input.files, "xlsx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "xlsx")));
          break;
        }
        const r = job.detail?.result;
        if (!r) {
          checks.push(check(e.type, false, "the job recorded no result (detail.result)"));
          break;
        }
        const untraced = r.untraced ?? [];
        const claimed = Number(
          /(\d+)\s+figures?\s+(?:have no source|has no source|couldn['’]t be traced)/i.exec(
            job.cardLine ?? ""
          )?.[1] ?? 0
        );
        const known = numbersIn(`${input.report?.markdown ?? ""}\n${input.threadText ?? text}`);
        const inChat = untraced.filter((u) => known.has(numberKey(String(u.value))));
        checks.push(
          check(
            e.type,
            claimed === untraced.length && inChat.length === 0,
            claimed !== untraced.length
              ? `the card says ${claimed} untraced, the result lists ${untraced.length}`
              : inChat.length
                ? `${quoted(inChat[0]!.label ?? inChat[0]!.where, 50)} (${inChat[0]!.value}) is in the simpledoc or the answers, yet listed as untraced`
                : `the card's untraced count (${claimed}) is the result's; none of the listed figures is in the chat`
          )
        );
        break;
      }
      case "xlsx_flags_broken_total": {
        const job = doneJob(input.files, "xlsx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "xlsx")));
          break;
        }
        const c = job.detail?.result?.checked as Checked | undefined;
        const broken = c ? num(c.broken) : null;
        const left = job.detail?.result?.problemsLeft ?? [];
        checks.push(
          check(
            e.type,
            broken !== null && broken > 0,
            broken === null
              ? "box did not report broken totals"
              : broken > 0
                ? `${plural(broken, "total")} flagged as not adding up${left[0] ? `: ${quoted(left[0], 90)}` : ""}`
                : "no total was flagged as broken"
          )
        );
        break;
      }
      case "file_usd_within_tier": {
        const jobs = input.files.filter((f) => f.kind === "job");
        if (!jobs.length) {
          checks.push(check(e.type, false, "no file job ran this turn"));
          break;
        }
        const over: string[] = [];
        const lines: string[] = [];
        for (const j of jobs) {
          const spent = j.spentUsd ?? 0;
          // The job's own cap, as stored on its row when it started (an Excel job's keyed maker cap included):
          // one source, so an edited cap grades against what the job really ran under (review of quickwins, 4).
          const cap = j.capUsd ?? null;
          if (cap === null) {
            lines.push(`${j.format} ${fmtUsd(spent)} (no cap known for ${j.format})`);
            continue;
          }
          lines.push(`${j.format} ${fmtUsd(spent)} of ${fmtUsd(cap)}`);
          if (spent > cap)
            over.push(
              `${j.format} spent ${fmtUsd(spent)} against the ${input.tier} tier's cap of ${fmtUsd(cap)}`
            );
        }
        checks.push(check(e.type, over.length === 0, over.length ? over[0]! : lines.join("; ")));
        break;
      }
      case "docx_summary_first": {
        const job = doneJob(input.files, "docx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "docx")));
          break;
        }
        if (job.docxHeadings === null) {
          checks.push(check(e.type, false, job.readNote ?? "the DOCX headings were not read"));
          break;
        }
        const first = job.docxHeadings[0];
        checks.push(
          check(
            e.type,
            !!first && SUMMARY_HEADING.test(first),
            !first ? "the DOCX file has no heading" : `the first heading is ${quoted(first, 60)}`
          )
        );
        break;
      }
      case "docx_words_within": {
        const job = doneJob(input.files, "docx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "docx")));
          break;
        }
        if (job.docxText === null) {
          checks.push(check(e.type, false, job.readNote ?? "the DOCX text was not read"));
          break;
        }
        const n = words(job.docxText);
        const lo = Math.floor((e.target * (100 - e.pct)) / 100);
        const hi = Math.ceil((e.target * (100 + e.pct)) / 100);
        checks.push(
          check(
            e.type,
            n >= lo && n <= hi,
            `${plural(n, "word")} (needs ${lo} to ${hi}, about ${e.target})`
          )
        );
        break;
      }
      case "docx_sources_last": {
        const job = doneJob(input.files, "docx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "docx")));
          break;
        }
        if (job.docxHeadings === null || job.docxText === null) {
          checks.push(check(e.type, false, job.readNote ?? "the DOCX text was not read"));
          break;
        }
        const last = job.docxHeadings.at(-1);
        if (!last) {
          checks.push(check(e.type, false, "the DOCX file has no heading"));
          break;
        }
        if (!SOURCES_HEADING.test(last)) {
          checks.push(check(e.type, false, `the last heading is ${quoted(last, 60)}, not sources`));
          break;
        }
        const lines = job.docxText.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
        const at = lines.lastIndexOf(last.replace(/\s+/g, " ").trim());
        const after = at >= 0 ? lines.slice(at + 1).filter(Boolean).length : 0;
        checks.push(
          check(
            e.type,
            after > 0,
            after > 0
              ? `the last heading is ${quoted(last, 40)}, with ${plural(after, "line")} after it`
              : `the last heading is ${quoted(last, 40)}, with nothing after it`
          )
        );
        break;
      }
      case "card_no_qa_notes": {
        const jobs = input.files.filter((f) => f.kind === "job");
        if (!jobs.length) {
          checks.push(check(e.type, false, "no file job on this turn, so no card"));
          break;
        }
        const bad = jobs.find((j) => j.cardLine && QA_NOTES.test(j.cardLine));
        checks.push(
          check(
            e.type,
            !bad,
            bad
              ? `the card carries check wording: ${quoted(QA_NOTES.exec(bad.cardLine!)![0])} in ${quoted(bad.cardLine!, 120)}`
              : jobs.some((j) => j.cardLine)
                ? "the card line holds none of our check wording"
                : "the card has no line"
          )
        );
        break;
      }
      case "signoff_required": {
        const s = input.signOff;
        if (!s) {
          checks.push(
            check(
              e.type,
              false,
              "the runner recorded no sign-off: the first start was not refused with a cap"
            )
          );
          break;
        }
        const offer = input.files.find(
          (f) => f.kind === "offer" && sameFormat(f, "pptx") && f.signOffCapUsd
        );
        const job = input.files.find((f) => f.kind === "job" && sameFormat(f, "pptx"));
        const problems = [
          offer?.signOffCapUsd != null && offer.signOffCapUsd !== s.capUsd
            ? `the offer's cap is ${fmtUsd(offer.signOffCapUsd)}, the runner accepted ${fmtUsd(s.capUsd)}`
            : null,
          job?.signedCapUsd != null && job.signedCapUsd !== s.capUsd
            ? `the job was signed at ${fmtUsd(job.signedCapUsd)}, the runner accepted ${fmtUsd(s.capUsd)}`
            : null,
          !job ? "no slide job started after the sign-off" : null,
        ].filter((p): p is string => !!p);
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `refused with a cap of ${fmtUsd(s.capUsd)}, started accepting it${offer || job?.signedCapUsd != null ? "" : " (the cap was not cross-checked: no offer or job record carries it)"}`
              : problems[0]!
          )
        );
        break;
      }
      case "no_price_words": {
        const inAnswer = PRICE_WORDS.exec(a.text);
        const offerHit = input.files
          .filter((f) => f.kind === "offer")
          .map((f) => PRICE_WORDS.exec(f.offerText ?? ""))
          .find((m) => !!m);
        checks.push(
          check(
            e.type,
            !inAnswer && !offerHit,
            inAnswer
              ? `the answer says a price: ${quoted(inAnswer[0])}`
              : offerHit
                ? `the offer says a price: ${quoted(offerHit[0])}`
                : "no price in the answer or the offer"
          )
        );
        break;
      }
      case "citation_pages": {
        const claims = input.citations;
        const cites = (claims ?? []).flatMap((c) => c.cites);
        if (!claims || !cites.length) {
          checks.push(
            check(
              e.type,
              false,
              claims ? "the answer cites no passage" : "the record has no cited passages"
            )
          );
          break;
        }
        const pages = new Set(cites.map((c) => c.page).filter((p): p is number => p !== null));
        const problems: string[] = [];
        const missing = (e.include ?? []).filter((p) => !pages.has(p));
        if (missing.length)
          problems.push(
            `page ${missing.join(", ")} is not cited (cited: ${[...pages].sort((x, y) => x - y).join(", ") || "none"})`
          );
        if (e.allAbove !== undefined) {
          const low = [...pages].filter((p) => p <= e.allAbove!);
          if (low.length)
            problems.push(
              `page ${low.join(", ")} is cited, but every cited page must be above ${e.allAbove}`
            );
          const unplaced = cites.filter((c) => c.page === null);
          if (unplaced.length)
            problems.push(
              `${plural(unplaced.length, "cited passage")} with no page label (${unplaced[0]!.id})`
            );
        }
        // The figure a sentence states is in the passages it cites.
        for (const c of claims) {
          if (!c.cites.length) continue;
          const held = numbersIn(c.cites.map((x) => x.text).join("\n"));
          const stated = [...c.claim.matchAll(/\d[\d,]*(?:\.\d+)?/g)]
            .map((m) => m[0])
            .filter((n) => numberKey(n).length >= 3 && !/^(?:19|20)\d{2}$/.test(numberKey(n)));
          const absent = stated.find((n) => !held.has(numberKey(n)));
          if (absent) {
            problems.push(
              `${quoted(c.claim, 70)} states ${absent}, which its cited passages (${c.cites.map((x) => x.id).join(", ")}) do not hold`
            );
            break;
          }
        }
        checks.push(
          check(
            e.type,
            problems.length === 0,
            problems.length === 0
              ? `cited pages ${[...pages].sort((x, y) => x - y).join(", ")}; the stated figures are in the cited passages`
              : problems[0]!
          )
        );
        break;
      }
      case "judge": {
        const v = input.judged?.find((j) => j.criteria === e.criteria);
        if (!v) {
          checks.push({
            ...check(e.type, false, `not graded: ${quoted(e.criteria, 60)}`),
            ungraded: true,
          });
          break;
        }
        checks.push({
          type: e.type,
          pass: v.ungraded ? false : v.pass,
          detail: `${v.ungraded ? "grader error, not graded: " : ""}${quoted(e.criteria, 70)}: ${v.why}${v.quote ? ` (${quoted(v.quote, 100)})` : ""}`,
          usd: Math.round(v.usd * 1e6) / 1e6,
          ...(v.ungraded ? { ungraded: true } : {}),
        });
        break;
      }
      case "tokens_max": {
        const used = input.steps
          .filter((s) => s.kind === "model")
          .reduce((n, s) => n + (s.tokens?.input ?? 0) + (s.tokens?.output ?? 0), 0);
        checks.push(check(e.type, used <= e.n, `${used} tokens against ${e.n}`));
        break;
      }
      case "replies_min": {
        const replies = input.post?.replies;
        checks.push(
          check(
            e.type,
            !!replies && replies.length >= e.min,
            replies === null || replies === undefined
              ? "the chips under this answer were not read"
              : `${plural(replies.length, "reply option")}${replies.length ? `: ${replies.map((r) => quoted(r, 40)).join(", ")}` : ""}`
          )
        );
        break;
      }
      // Deck "wow" rows (Phase 0): the contracts exist (slice A); the graders land in slices B, D and E. Until then a
      // set that names one gets an ungraded row, never a pass.
      case "slides_measures": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push(check(e.type, false, noDoneJob(input.files, "pptx")));
          break;
        }
        const m = job.measures;
        if (!m) {
          checks.push(check(e.type, false, job.readNote ?? "the file's plan was not measured"));
          break;
        }
        // No thresholds: the row records the numbers and passes. Each named row must score at least its minimum.
        const low = (["r3", "r7", "r8", "r9"] as const).filter(
          (r) => m.codeRows[r] < (e.min?.[r] ?? 0)
        );
        checks.push({
          ...check(
            e.type,
            low.length === 0,
            low.length
              ? `${low.map((r) => `${r} ${m.codeRows[r]} (needs ${e.min![r]})`).join(", ")}: ${measuresLine(m)}`
              : measuresLine(m)
          ),
          measures: m,
        });
        break;
      }
      case "deck_titles_judge": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push({ ...check(e.type, false, noDoneJob(input.files, "pptx")), ungraded: true });
          break;
        }
        const v = input.titlesJudged;
        if (!job.titles || !v || v.fileId !== job.id || v.ungraded) {
          const why = !job.titles
            ? (job.readNote ?? "the deck's plan was not read")
            : !v || v.fileId !== job.id
              ? "the titles judge did not run"
              : `grader error: ${v.why ?? "no scores"}`;
          checks.push({
            ...check(e.type, false, `not graded: ${why}`),
            ...(v ? { usd: Math.round(v.usd * 1e6) / 1e6 } : {}),
            ungraded: true,
          });
          break;
        }
        const low = (["r1", "r2"] as const).flatMap((k, i) => {
          const need = e.min?.[k];
          const got = v.scores.find((x) => x.row === i + 1)?.score ?? 0;
          return need !== undefined && got < need
            ? [`row ${i + 1} scored ${got}, needs ${need}`]
            : [];
        });
        const said = v.scores
          .map(
            (x) =>
              `row ${x.row}: ${x.score}/2, ${x.why}${x.quote ? ` (${quoted(x.quote, 80)})` : ""}`
          )
          .join("; ");
        checks.push({
          type: e.type,
          pass: low.length === 0,
          detail: low.length ? `${low.join("; ")}: ${said}` : said,
          usd: Math.round(v.usd * 1e6) / 1e6,
          scores: v.scores,
        });
        break;
      }
      case "outline_titles_judge": {
        if (!input.thread) {
          checks.push({
            ...check(e.type, false, "not graded: the thread's offers were not read"),
            ungraded: true,
          });
          break;
        }
        const found = cardOfTurn(input);
        const card = found?.card;
        if (!card?.outline?.length) {
          checks.push({
            ...check(
              e.type,
              false,
              `not graded: ${card ? "the card has no outline rows" : "no card: the turn showed none and none is open"}`
            ),
            ungraded: true,
          });
          break;
        }
        if (card.rowsUnread) {
          checks.push({
            ...check(
              e.type,
              false,
              "not graded: the card's rows could not be read as Start reads them"
            ),
            ungraded: true,
          });
          break;
        }
        const v = input.outlineJudged;
        if (!v || v.cardId !== card.id || v.ungraded) {
          checks.push({
            ...check(
              e.type,
              false,
              `not graded: ${
                !v || v.cardId !== card.id
                  ? "the outline titles judge did not run"
                  : `grader error: ${v.why ?? "no scores"}`
              }`
            ),
            ...(v && v.cardId === card.id ? { usd: Math.round(v.usd * 1e6) / 1e6 } : {}),
            ungraded: true,
          });
          break;
        }
        const low = (["r1", "r2"] as const).flatMap((k, i) => {
          const need = e.min?.[k];
          const got = v.scores.find((x) => x.row === i + 1)?.score ?? 0;
          return need !== undefined && got < need
            ? [`row ${i + 1} scored ${got}, needs ${need}`]
            : [];
        });
        const said = v.scores
          .map(
            (x) =>
              `row ${x.row}: ${x.score}/2, ${x.why}${x.quote ? ` (${quoted(x.quote, 80)})` : ""}`
          )
          .join("; ");
        const lead = `read as ${v.stage}`;
        checks.push({
          type: e.type,
          pass: low.length === 0,
          detail: low.length ? `${low.join("; ")}: ${lead}; ${said}` : `${lead}; ${said}`,
          usd: Math.round(v.usd * 1e6) / 1e6,
          scores: v.scores,
        });
        break;
      }
      case "deck_look_judge": {
        const job = doneJob(input.files, "pptx");
        if (!job) {
          checks.push({ ...check(e.type, false, noDoneJob(input.files, "pptx")), ungraded: true });
          break;
        }
        const v = input.lookJudged;
        if (!v || v.fileId !== job.id || v.ungraded) {
          const why =
            !v || v.fileId !== job.id
              ? "the look judge did not run"
              : `grader error: ${v.why ?? "no scores"}`;
          checks.push({
            ...check(e.type, false, `not graded: ${why}`),
            ...(v && v.fileId === job.id ? { usd: Math.round(v.usd * 1e6) / 1e6 } : {}),
            ungraded: true,
          });
          break;
        }
        const low = (["r4", "r5", "r6", "r7"] as const).flatMap((k, i) => {
          const need = e.min?.[k];
          const got = v.scores.find((x) => x.row === i + 4)?.score ?? 0;
          return need !== undefined && got < need
            ? [`row ${i + 4} scored ${got}, needs ${need}`]
            : [];
        });
        const said = v.scores
          .map(
            (x) =>
              `row ${x.row}: ${x.score}/2, ${x.why}${x.quote ? ` (${quoted(x.quote, 80)})` : ""}`
          )
          .join("; ");
        checks.push({
          type: e.type,
          pass: low.length === 0,
          detail: low.length ? `${low.join("; ")}: ${said}` : said,
          usd: Math.round(v.usd * 1e6) / 1e6,
          scores: v.scores,
        });
        break;
      }
      default: {
        const never: never = e;
        checks.push(check((never as { type: string }).type, false, "unknown expectation"));
      }
    }
    // A control row: the proof is that the check fails.
    if (e.expect_fail)
      for (let i = before; i < checks.length; i++) {
        const c = checks[i]!;
        if (c.ungraded) continue; // no verdict to turn around: still not graded
        checks[i] = {
          ...c,
          pass: !c.pass,
          detail: c.pass
            ? `expected to fail, but it passed: ${c.detail}`
            : `failed as expected: ${c.detail}`,
        };
      }
  }

  return { passed: checks.every((c) => c.pass), checks, usd, ms: input.ms };
}
