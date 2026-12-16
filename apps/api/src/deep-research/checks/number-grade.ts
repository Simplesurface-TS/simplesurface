// The number check (catalogue id `number_grade`), ported from the old engine's grader (free-form/extract.ts, reread.ts,
// grade.ts) onto Moe's evidence: every number a section writes is found, its passage-id citation resolved to the page
// gather stored, the page re-read for the sentence that holds it (as written, or in an equal form: 1.2 million = 12
// lakh; rounded: 11.5 lakh for 11,50,790), and graded "found" or "check this" with plain reasons. Never drops a number.
//
// Model infers, code verifies: the writer chose the figure and its citation; code only checks the page holds it. The
// algorithm is code. Its thresholds, which doubts count, the words and the gate's bar are bench content.
import { defineNumber, defineTable } from "../../moe-content/store.js";
import { defineWordsRule } from "../../moe-content/rules.js";
import { extractNumbers } from "../../free-form/extract.js";
import {
  DOUBT_WORDS,
  gradeNumbers,
  summarise,
  type DoubtCode,
  type DoubtWords,
  type GradedNumber,
  type GradeSummary,
} from "../../free-form/grade.js";
import type { PageText, RereadTolerances } from "../../free-form/reread.js";
import type { EvidenceStore } from "../../moe-next/evidence.js";
import { addressOf, idResolver, loopSourcesOf, pagesFromEvidence } from "./evidence-pages.js";
import { getSource } from "../../moe-next/evidence.js";

// ---------------------------------------------------------------- bench content

/** The re-read's thresholds, in basis points (hundredths of a per cent) and per cent (reread.ts DEFAULT_TOLERANCES). */
const scaleBp = defineNumber("setting:check.number_grade.scale_tolerance_bp", 50);
const roundedBp = defineNumber("setting:check.number_grade.rounded_tolerance_bp", 500);
const nearBandBp = defineNumber("setting:check.number_grade.near_band_bp", 2_500);
const nearOverlapPct = defineNumber("setting:check.number_grade.near_overlap_pct", 60);
/** In gate mode, a section is held back when fewer than this share of its numbers are found. */
const gateFoundPct = defineNumber("setting:check.number_grade.gate_found_pct", 80);

const ALL_CODES: readonly DoubtCode[] = [
  "no_citation",
  "page_unreadable",
  "not_on_page",
  "found_elsewhere",
  "other_scale",
  "period",
  "percent",
  "currency",
];
/** The doubts that make a number "check this"; a number whose doubts are all left out reads as found. */
const countedDoubts = defineWordsRule("rule:check.number_grade.COUNTED", ALL_CODES);
/** The doubts' words (grade.ts DOUBT_WORDS), and the two states' names. */
const doubtWords = defineTable("copy:check.number_grade.DOUBTS", { ...DOUBT_WORDS });
const stateWords = defineTable("copy:check.number_grade.STATES", {
  found: "Confirmed",
  check_this: "To check",
});

/** The check's settings and words as they stand in the request's scope (the bench record and the golden test). */
export const numberGradeSettings = () => ({
  tolerances: numberGradeTolerances(),
  gateFoundPct: gateFoundPct(),
  counted: [...countedDoubts()],
  doubts: doubtWords(),
  states: stateWords(),
});

export const numberGradeTolerances = (): RereadTolerances => ({
  scale: scaleBp() / 10_000,
  rounded: roundedBp() / 10_000,
  nearBand: nearBandBp() / 10_000,
  nearOverlap: nearOverlapPct() / 100,
});

// ---------------------------------------------------------------- the check

export type GradedFigure = GradedNumber & { label: string };

export type NumberGradeResult = {
  graded: GradedFigure[];
  summary: GradeSummary;
  /** Gate mode's answer: true when the found share is under the bar (no numbers: never held). */
  holds: boolean;
};

/**
 * Grades every number of one section against the evidence store. `sourceIds` limits the pages a number missing from
 * its cited page is looked for on (the section's own sources); all of the run's sources when absent. `pages` lets the
 * offline evals pass recorded pages in place of the store's.
 */
export function numberGrade(
  markdown: string,
  ev: EvidenceStore,
  opts: {
    sourceIds?: readonly string[];
    pages?: Map<string, PageText | null>;
    /** The gate's bar for this step (its `params`); the setting when absent. */
    gateFoundPct?: number;
  } = {}
): NumberGradeResult {
  const ids = idResolver(ev);
  const numbers = extractNumbers(markdown, [], { ids });
  let pages = opts.pages ?? pagesFromEvidence(ev);
  if (opts.sourceIds) {
    const keep = new Set(
      opts.sourceIds
        .map((id) => getSource(ev, id))
        .filter((s) => !!s)
        .map((s) => addressOf(s!))
    );
    for (const n of numbers) for (const c of n.citations) keep.add(c.url);
    pages = new Map([...pages].filter(([u]) => keep.has(u)));
  }
  const graded = gradeNumbers(numbers, pages, loopSourcesOf(ev), {
    tol: numberGradeTolerances(),
    words: doubtWords() as DoubtWords,
  });
  const counted = new Set(countedDoubts());
  const states = stateWords();
  const out: GradedFigure[] = graded.map((g) => {
    const state =
      g.state === "check_this" && !g.codes.some((c) => counted.has(c)) ? "found" : g.state;
    return { ...g, state, label: states[state] ?? state };
  });
  const summary = summarise(out);
  const bar = opts.gateFoundPct ?? gateFoundPct();
  const holds = summary.numbers > 0 && (summary.found / summary.numbers) * 100 < bar;
  return { graded: out, summary, holds };
}
