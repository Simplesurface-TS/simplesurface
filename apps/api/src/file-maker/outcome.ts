/**
 * What a made file's job says about it, written by code from makeFile's result (never by a model): the line on the
 * file card, the line in Moe's next-turn briefing, and the record kept on the file-job row so a failed file can be
 * diagnosed later. Plain, literally true words; the checks' own terms stay out of the analyst's view.
 */
import type { InputCounts, MakeFileResult, MakeOutcome, UntracedFigure } from "./types.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { provenanceText, type InputProvenance } from "../sheets/sourcing.js";

/** Kept on the file job (`detail.result`): the outcome and its evidence. */
export type FileOutcome = {
  outcome: MakeOutcome;
  untraced: UntracedFigure[];
  problemsLeft: string[];
  spentUsd: number;
  rounds: {
    round: number;
    exit: number | null;
    file: string | null;
    problems: number;
    usd: number;
    ms: number;
    /**
     * What the checks found on the round's file, each with its kind (what a fix round was asked to fix): ours, for the
     * Bench and the job's record, never on the card. Absent on rows before it existed, and on a round with none.
     */
    findings?: { check: string; level?: "warning"; message: string }[];
  }[];
  stopNote: string | null;
  /**
   * A simplesheet's inputs by whose each is, as code reconciled them on the file handed over (file-maker/simplesheet.ts):
   * the card's line says these counts, never "every figure is from your material". Absent on any other workbook.
   */
  inputs?: InputCounts;
  /**
   * Per figure, what the file handed over labels Source (with its source) and Moe's assumption (with why), from code's
   * reconciled record (sheets/sourcing.ts): Moe's briefing names them, so his words say what the file says. Absent on
   * any other workbook and on rows before it existed (the briefing then gives the counts alone).
   */
  provenance?: InputProvenance;
  /** Answers the file was made from (1-based) and notes on the material (a source cut at the cap…). */
  answers: number[];
  notes: string[];
  /**
   * Figures the maker could not find, left out of the workbook with every formula that would use them (the file never
   * holds an empty input). Moe tells the analyst in the chat; absent on rows before it existed.
   */
  leftOut?: { what: string; why: string }[];
  /** Files the request named that the workspace does not hold (so nothing in the workbook comes from them). */
  missingUploads?: string[];
  /**
   * What the checks found in the handed-over file, so the card claims only what is true: how many figures it holds,
   * how many stated totals were tied, and the ones marked "can't tie" with their reasons. A total the source states
   * without its parts is information, not a defect; a total whose parts really do not add up is `broken`.
   * `stated`: totals the source states that the maker declared (accepted by the box); `broken`: ties that failed.
   * `stated`, `broken` and `mismatches` are absent on older rows.
   */
  checked?: {
    figures: number;
    tied: number;
    cantTie: { what: string; reason: string }[];
    stated?: number;
    broken?: number;
    /** The broken ties that name both numbers: what the parts give against what the source states. */
    mismatches?: { what: string; ours: number; source: number }[];
    /** Inputs the box could read nothing from (a scanned PDF), by file name; absent on rows before it existed. */
    unreadable?: string[];
  };
};

const MAX_KEPT = 40;
/** The store's read of it (setting:maker.max_kept), once per outcome. */
const maxKept = defineNumber("setting:maker.max_kept", MAX_KEPT);

/**
 * Why a workbook with no figures from the inputs is not handed over (the box's own message is the maker's, not the
 * analyst's), and what would help: the same material fails the same way, so the card shows this line in place of Try
 * again.
 */
export const NO_FIGURES =
  "None of the inputs had figures I could use. Ask for the figures in the chat first, then make the spreadsheet again.";
/**
 * The store's read of it (copy:maker.NO_FIGURES): the maker sets it as the stop note and the card's line knows it by
 * it, so a row stored under an earlier wording reads as a plain "Not made." line.
 */
export const noFigures = defineText("copy:maker.NO_FIGURES", NO_FIGURES);

export function outcomeOf(
  r: MakeFileResult,
  material: { answers: number[]; notes: string[]; missingUploads?: string[] }
): FileOutcome {
  const kept = maxKept();
  const leftOut = (r.leftOut ?? []).slice(0, kept);
  const missing = (material.missingUploads ?? []).slice(0, 10).map((m) => m.slice(0, 120));
  return {
    ...(leftOut.length ? { leftOut } : {}),
    ...(missing.length ? { missingUploads: missing } : {}),
    outcome: r.outcome,
    untraced: r.untraced.slice(0, kept),
    problemsLeft: r.problemsLeft.slice(0, kept).map((p) => p.slice(0, 400)),
    spentUsd: r.spentUsd,
    rounds: r.rounds.map((x) => ({
      round: x.round,
      exit: x.exit,
      file: x.file,
      problems: x.problems.length,
      usd: x.usd,
      ms: x.ms,
      ...(x.findings?.length ? { findings: x.findings.slice(0, kept) } : {}),
    })),
    ...(r.inputs ? { inputs: r.inputs } : {}),
    ...(r.provenance ? { provenance: r.provenance } : {}),
    stopNote: r.stopNote,
    answers: material.answers,
    notes: material.notes.slice(0, 20),
    checked: checkedOf(r.details),
  };
}

function checkedOf(details: Record<string, unknown>): FileOutcome["checked"] {
  const data = details.data as { figures?: number; unreadable?: { name?: string }[] } | undefined;
  type Broken = { what?: unknown; ours?: unknown; source?: unknown; self_tie?: unknown };
  const ties = details.ties as
    | {
        rows?: number;
        stated?: number;
        broken?: Broken[];
        cant_tie?: { what?: string; reason?: string }[];
      }
    | undefined;
  const broken = Array.isArray(ties?.broken) ? ties.broken : [];
  const unreadable = (data?.unreadable ?? [])
    .map((u) => String(u.name ?? "").slice(0, 80))
    .filter(Boolean)
    .slice(0, 10);
  return {
    ...(unreadable.length ? { unreadable } : {}),
    figures: typeof data?.figures === "number" ? data.figures : 0,
    tied: typeof ties?.rows === "number" ? ties.rows : 0,
    cantTie: (ties?.cant_tie ?? []).slice(0, 20).map((c) => ({
      what: String(c.what ?? "").slice(0, 80),
      reason: String(c.reason ?? "")
        .replace(/^\s*(can'?t|cannot) tie:?\s*/i, "")
        .slice(0, 120),
    })),
    stated: typeof ties?.stated === "number" ? ties.stated : 0,
    broken: broken.length,
    mismatches: broken
      .filter((b) => typeof b.ours === "number" && typeof b.source === "number" && !b.self_tie)
      .slice(0, 5)
      .map((b) => ({
        what: String(b.what ?? "").slice(0, 80),
        ours: b.ours as number,
        source: b.source as number,
      })),
  };
}

/** "Segment B revenue 2024 (not found in the annual report); Segment C revenue 2024" */
function leftOutList(ls: { what: string; why: string }[], max: number): string {
  const shown = ls
    .slice(0, max)
    .map((l) => (l.why ? `${l.what} (${l.why})` : l.what))
    .join("; ");
  return ls.length > max ? `${shown}; and ${ls.length - max} more` : shown;
}

/** "Subtotal (first 20 orders) (garbled source); Total equity (not in the filing)" */
function cantTieList(cs: { what: string; reason: string }[], max: number): string {
  const shown = cs
    .slice(0, max)
    .map((c) => (c.reason ? `${c.what} (${c.reason})` : c.what))
    .join("; ");
  return cs.length > max ? `${shown}; and ${cs.length - max} more` : shown;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const num = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** "1 total doesn't add up: Total sales (the parts give 95, the source says 100)." A real mismatch, said plainly. */
function brokenTotals(c: NonNullable<FileOutcome["checked"]>): string | null {
  const n = c.broken ?? 0;
  if (!n) return null;
  const named = (c.mismatches ?? []).map(
    (m) => `${m.what} (the parts give ${num(m.ours)}, the source says ${num(m.source)})`
  );
  const head = `${plural(n, "total doesn't", "totals don't")} add up`;
  return named.length ? `${head}: ${named.slice(0, 3).join("; ")}.` : `${head}.`;
}

/** Problems the broken-total sentence already states (the box words each failed tie as "Tie broken, Ties row …"). */
const TIE_PROBLEM = /^(Tie broken|Ties row \d)/;

/** "Revenue FY25 (sheet P&L, C12)" */
export function figureWords(u: UntracedFigure): string {
  const [sheet, cell] = u.sheet && u.cell ? [u.sheet, u.cell] : splitWhere(u.where);
  const at = sheet ? `sheet ${sheet}, ${cell}` : u.where;
  return u.label ? `${u.label} (${at})` : `${fmt(u.value)} (${at})`;
}

function splitWhere(where: string): [string, string] {
  const i = where.lastIndexOf("!");
  return i > 0 ? [where.slice(0, i), where.slice(i + 1)] : ["", where];
}

const fmt = (v: number) =>
  Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(v);

/** The names of up to `max` untraced figures, "and N more" after. */
function figureList(us: UntracedFigure[], max: number): string {
  const shown = us.slice(0, max).map(figureWords).join("; ");
  return us.length > max ? `${shown}; and ${us.length - max} more` : shown;
}

/** The sheet a problem sentence is about ("Orders!B6 shows #REF! …", "'P&L'!C4 holds …"), or null. */
function sheetOf(p: string): string | null {
  const m = /^'?([^'!\n]{1,60})'?!\$?[A-Z]{1,3}\$?\d+/.exec(p.trim());
  return m ? m[1]!.trim() : null;
}

/** What a problem is, in a few plain words, when the box's sentence says (never the box's own instructions). */
function whatIsWrong(p: string): string | null {
  if (/shows #?[A-Z/0!?]+ after recalculation|show an error/i.test(p))
    return "a cell shows an error";
  if (/number stored as text/i.test(p)) return "a number is stored as text";
  return null;
}

/** A problem the analyst can act on, in their words: the sheet it is on, or what is wrong with the file as a whole. */
function problemWords(p: string): string {
  const sheet = sheetOf(p);
  if (sheet) {
    const what = whatIsWrong(p);
    return `sheet ${sheet}${what ? ` (${what})` : ""}`;
  }
  if (/macros/i.test(p)) return "the file still has macros, which don't run here";
  if (/did not open or recalculate|could not read the file/i.test(p))
    return "the file may not open cleanly";
  if (/^Tie broken/i.test(p)) return "a total doesn't add up";
  if (/Ties row|There is no Ties sheet|stated_totals|may state a total/i.test(p))
    return "some totals weren't checked against the source";
  if (/formula\(s\) refer to the sheet/i.test(p)) return "some formulas show an error";
  return "something in the file didn't come out right";
}

/** The problems still open that the card words itself: not the untraced list, not the ties (said as totals). */
function otherProblems(o: FileOutcome): string[] {
  const tiesSaid = (o.checked?.broken ?? 0) > 0;
  return o.problemsLeft.filter(
    (p) => !/typed-in figure\(s\) are in no input/.test(p) && !(tiesSaid && TIE_PROBLEM.test(p))
  );
}

/** "Worth a look: sheet Orders (a cell shows an error); sheet P&L." Each thing once, up to three. */
function worthALook(problems: string[]): string | null {
  const things = [...new Set(problems.map(problemWords))];
  if (!things.length) return null;
  const shown = things.slice(0, 3).join("; ");
  return `Worth a look: ${shown}${things.length > 3 ? `; and ${things.length - 3} more` : ""}.`;
}

/**
 * A simplesheet's made line (copy:simplesheet.MADE): how many of its inputs are from the sources, the analyst's, and
 * Moe's assumptions, counted by code on the file handed over (walk 18 Nov: "Every figure is from your material" with 9 of
 * 10 inputs Moe's assumptions).
 */
const SIMPLESHEET_MADE = {
  made: "Made. Of its {{total}} inputs, {{parts}}.",
  none: "Made. It has no inputs.",
  source_one: "1 is from your sources",
  source_many: "{{n}} are from your sources",
  analyst_one: "1 is yours",
  analyst_many: "{{n}} are yours",
  assumption_one: "1 is Moe's assumption",
  assumption_many: "{{n}} are Moe's assumptions",
  and: " and ",
  tie: "The totals tie.",
};
const madeWords = defineTable("copy:simplesheet.MADE", SIMPLESHEET_MADE);

/** Moe's briefing on a simplesheet's inputs (prompt:simplesheet.BRIEFING_INPUTS), so Moe never calls them all sourced. */
const briefingInputs = defineText(
  "prompt:simplesheet.BRIEFING_INPUTS",
  "Inputs: {{source}} from the sources, {{analyst}} the analyst's, {{assumption}} Moe's assumptions."
);

/** "Made. Of its 10 inputs, 1 is from your sources and 9 are Moe's assumptions." */
function inputsLine(c: InputCounts): string {
  const w = madeWords();
  const total = c.source + c.analyst + c.assumption;
  if (!total) return w.none;
  const part = (n: number, one: string, many: string) =>
    n ? [n === 1 ? one : fill(many, { n: String(n) })] : [];
  const parts = [
    ...part(c.source, w.source_one, w.source_many),
    ...part(c.analyst, w.analyst_one, w.analyst_many),
    ...part(c.assumption, w.assumption_one, w.assumption_many),
  ];
  const joined =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")}${w.and}${parts.at(-1)}` : parts[0]!;
  return fill(w.made, { total: String(total), parts: joined });
}

/**
 * A done simplesheet's counts line for the card (walk 18 Nov r3: the card showed only the cost): "Made. Of its 6 inputs,
 * 1 is from your sources and 5 are Moe's assumptions." (copy:simplesheet.MADE). Null for any other file.
 */
export function madeLine(o: Pick<FileOutcome, "inputs" | "outcome">): string | null {
  return o.inputs && o.outcome !== "failed" ? inputsLine(o.inputs) : null;
}

/**
 * What the file leaves out, said on the card (copy:maker.LEFT_OUT; walk 18 Nov: 7 items left out, among them the price
 * and every revenue row, and the card said nothing). The count and the names, up to `max`.
 */
const LEFT_OUT = {
  one: "Left out: {{names}}, which nothing in the material gives.",
  many: "Left out, {{n}} items nothing in the material gives: {{names}}.",
  more: "; and {{n}} more",
};
const leftOutWords = defineTable("copy:maker.LEFT_OUT", LEFT_OUT);

/** "Left out, 7 items nothing in the material gives: Price per unit; …; and 2 more." Null when nothing was. */
export function leftOutLine(o: Pick<FileOutcome, "leftOut">): string | null {
  const ls = o.leftOut ?? [];
  if (!ls.length) return null;
  const w = leftOutWords();
  const max = 5;
  const names =
    ls
      .slice(0, max)
      .map((l) => l.what)
      .join("; ") + (ls.length > max ? fill(w.more, { n: String(ls.length - max) }) : "");
  return fill(ls.length === 1 ? w.one : w.many, { n: String(ls.length), names }).slice(0, 600);
}

/** The card's line, from the stored outcome. */
export function resultLine(o: FileOutcome): string {
  if (o.outcome === "failed") {
    // A workbook with nothing from the inputs: "Not made: none of the inputs had figures I could use."
    const none = noFigures();
    return (
      o.stopNote === none
        ? `Not made: ${none.charAt(0).toLowerCase()}${none.slice(1)}`
        : `Not made. ${o.stopNote ?? "No round produced a file."}`
    ).slice(0, 600);
  }
  const parts: string[] = [];
  const untraced = o.untraced.length;
  // The checks report every untraced figure; a stored list is cut at MAX_KEPT, so say "at least" only then.
  // Claim only what the checks showed: figures from the material, totals tied. A file with no figures claims nothing
  // about figures.
  const c = o.checked;
  const cantTie = c?.cantTie ?? [];
  if (o.inputs) {
    // A simplesheet says whose its inputs are, by count, and claims ties only when every stated total tied.
    parts.push(inputsLine(o.inputs));
    if (o.outcome === "clean" && c && c.tied > 0 && !cantTie.length) parts.push(madeWords().tie);
  } else if (o.outcome === "clean" && !untraced) {
    const figures = c ? c.figures > 0 : true;
    const tied = c ? c.tied > 0 && !cantTie.length : true;
    parts.push(
      !figures
        ? "Made."
        : tied
          ? "Made. Every figure is from your material and the totals tie."
          : "Made. Every figure is from your material."
    );
  } else parts.push("Made.");
  // A typed-in figure with no source is never named on the card (CEO, 22 Oct): the workbook labels it "Assumption" in
  // its Sources sheet, and Moe's briefing (briefingLine) still knows it.
  const broken = c ? brokenTotals(c) : null;
  // A total that really does not add up is said plainly. (A total the source states without its parts is not said on
  // the card: it is the source's business, kept in Moe's briefing.)
  if (broken) parts.push(broken);
  const look = worthALook(otherProblems(o));
  if (look) parts.push(look);
  const left = leftOutLine(o);
  if (left) parts.push(left);

  if (c?.unreadable?.length)
    parts.push(
      `${c.unreadable.join(", ")} couldn't be read, so nothing in the workbook comes from ${c.unreadable.length === 1 ? "it" : "them"}.`
    );
  if (o.outcome === "capped" && o.stopNote) parts.push(o.stopNote);
  return parts.join(" ").slice(0, 600);
}

/** What the card's line states, as facts for the chat voice (moe-next/voice.ts outcome): its counts, what is open. */
export function outcomeFacts(o: FileOutcome): {
  counts: Record<string, number>;
  unresolved: string[];
} {
  const others = otherProblems(o);
  const broken = o.checked?.broken ?? 0;
  const counts: Record<string, number> = {};
  // A simplesheet's inputs by whose: the voice keeps every count the card's line gives.
  if (o.inputs) {
    if (o.inputs.source) counts["inputs from the sources"] = o.inputs.source;
    if (o.inputs.analyst) counts["inputs the analyst gave"] = o.inputs.analyst;
    if (o.inputs.assumption) counts["inputs that are Moe's assumptions"] = o.inputs.assumption;
  }
  if (others.length) counts["things worth a look"] = new Set(others.map(problemWords)).size;
  if (broken) counts["totals that don't add up"] = broken;
  if (o.leftOut?.length) counts["items left out"] = o.leftOut.length;
  return {
    counts,
    unresolved: [
      ...[...new Set(others.map(problemWords))].slice(0, 3).map((w) => `worth a look: ${w}`),
      ...(o.checked?.mismatches ?? [])
        .slice(0, 3)
        .map(
          (m) => `total doesn't add up: ${m.what} (parts ${num(m.ours)}, source ${num(m.source)})`
        ),

      ...(o.checked?.unreadable ?? []).slice(0, 3).map((n) => `could not be read: ${n}`),
      ...(o.leftOut ?? []).slice(0, 3).map((l) => `left out, not found: ${l.what}`),
    ],
  };
}

/**
 * One line for Moe's briefing: what happened to this file, so Moe never calls a failed file done. `provenance: false`
 * leaves a simplesheet's per-figure sourcing out (and its counts with it): the chat briefing says it on its own, never
 * cut with the line (moe-next/briefing.ts filesMadeBlock).
 */
export function briefingLine(o: FileOutcome, opts: { provenance?: boolean } = {}): string {
  const untraced = o.untraced.length
    ? ` Figures with no source: ${figureList(o.untraced, 5)}.`
    : "";
  const open = otherProblems(o);
  const looks = [...new Set(open.map(problemWords))];
  const left = looks.length ? ` Worth a look: ${looks.slice(0, 2).join("; ")}.` : "";
  const what =
    o.outcome === "failed"
      ? `not made (${o.stopNote ?? "no file"})`
      : o.outcome === "clean"
        ? "made; nothing left to fix"
        : "made, with problems left";
  // Per figure, as the file labels it, and how to speak of it (sheets/sourcing.ts): said last, never cut by the line's
  // cap. A row from before it: the counts alone.
  const sourced = !!o.provenance && o.outcome !== "failed";
  const labelled = sourced && opts.provenance !== false ? provenanceText(o.provenance!) : "";
  const inputs =
    !sourced && o.inputs
      ? ` ${fill(briefingInputs(), {
          source: String(o.inputs.source),
          analyst: String(o.inputs.analyst),
          assumption: String(o.inputs.assumption),
        })}`
      : "";
  const from = o.answers.length ? ` From answer ${o.answers.join(", ")}.` : "";
  const cant = o.checked?.cantTie.length
    ? ` Totals the source states without their parts (information, not a fault): ${cantTieList(o.checked.cantTie, 5)}.`
    : "";
  const broken = o.checked ? brokenTotals(o.checked) : null;
  const unread = o.checked?.unreadable?.length
    ? ` Could not be read: ${o.checked.unreadable.join(", ")}.`
    : "";
  // What the workbook leaves out because it was not found: the analyst hears it from Moe, never from the file.
  const gaps = o.leftOut?.length
    ? ` Left out because the material doesn't give it (tell the analyst): ${leftOutList(o.leftOut, 5)}.`
    : "";
  const missing = o.missingUploads?.length
    ? ` Not in the workspace, so not used: ${o.missingUploads.join(", ")}.`
    : "";
  const line =
    `${what}.${inputs}${from}${gaps}${missing}${untraced}${broken ? ` ${broken}` : ""}${cant}${unread}${left}`.slice(
      0,
      900
    );
  return labelled ? `${line} ${labelled}` : line;
}
