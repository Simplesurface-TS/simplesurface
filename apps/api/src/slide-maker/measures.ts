/**
 * What code measures about a made deck (Phase 0, slice B; spikes/phase0-plan.md §2). Pure over the plan part inside the
 * PowerPoint and, for cost and time, the job's record. It lays the plan out again with `pagesOf`, the one function that
 * drew the preview and the file, and counts: it never parses pixels and changes no slide-maker file. The numbers are
 * frozen in the result row with the commit that measured them: laying an old plan out under newer code is a new reading.
 *
 * The 0-2 mapping of the four rows code scores (rubric rows 3, 7, 8 and 9) reads its cut-offs from the Bench key
 * `rule:decks.SCORE_THRESHOLDS`; the numbers it reports do not depend on them.
 */
import { CHART_KINDS, pageMeasures, type SlideLayout } from "@simplesurface/shared/design";
import {
  DeckMeasuresSchema,
  type DeckMeasures,
  type DeckMeasuresPerSlide,
} from "@simplesurface/shared";
import { figuresInReach } from "../document-agents/row-material.js";
import { layoutContext } from "./checks.js";
import { messageKindOf, mismatchedSlides, slideBlocks } from "./message-blocks.js";
import { readFacts } from "./facts.js";
import { firstPage, pagesOf } from "./make.js";
import { scoreThresholds, type ScoreThresholds } from "./score-thresholds.js";
import type { PlanFile } from "./types.js";

/** The job record's fields the measures read (a `GradeFile` fits). */
export type MeasuredJob = {
  spentUsd: number | null;
  createdAt: string | null;
  finishedAt: string | null;
  detail: {
    trace?: { step: string; usd: number; ms: number }[];
    outcome?: Record<string, unknown> | null;
  } | null;
};

export type MeasureOptions = {
  thresholds?: ScoreThresholds;
  /** The time to stamp; the clock by default. */
  now?: Date;
  /** The build that measures; `COMMIT_SHA` by default. */
  commit?: string;
  /**
   * The definition version stamped on the result. 2 (the default) scores coverage against ONE common body zone
   * (pageMeasures "common") and fills messageMismatch and perSlide.message; 1 is the older reading (a body zone that is
   * taller without a so-what line) and is kept for tests and for rows already stored with version 1.
   */
  version?: 1 | 2;
};

export const CHART_BLOCK_TYPES = new Set<string>(CHART_KINDS);

/** What a slide shows as its exhibit, from its block types: a chart, else a table, else tiles, else words. The one place
 *  this is derived (the deck measures and the titles judge's input both read it). */
export function exhibitOf(blocks: readonly string[]): "chart" | "table" | "tiles" | "words" {
  if (blocks.some((b) => CHART_BLOCK_TYPES.has(b))) return "chart";
  if (blocks.includes("table")) return "table";
  return blocks.includes("kpi_tiles") ? "tiles" : "words";
}

const REF_IN_HEADLINE = /\{[A-Za-z]\d+:n\d+\}/;

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const round = (n: number, d = 4): number => Math.round(n * 10 ** d) / 10 ** d;
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The length of the longest run of one value in a list. */
export function longestRun(list: readonly string[]): number {
  let best = 0;
  let run = 0;
  list.forEach((c, i) => {
    run = i > 0 && list[i - 1] === c ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

/** What `codeRowsOf` reads. `sourcedFigureSlides` is the slides that show a figure and name a source. */
export type CodeRowInputs = Pick<
  DeckMeasures,
  | "slides"
  | "figureBearing"
  | "exhibitCredit"
  | "halfEmpty"
  | "longestSameRun"
  | "tilesOnlyShare"
  | "figureSlidesNoSource"
> & { sourcedFigureSlides: number };

/** Rubric rows 3, 7, 8 and 9 as 0-2, from the measures and the cut-offs. */
export function codeRowsOf(m: CodeRowInputs, t: ScoreThresholds): DeckMeasures["codeRows"] {
  // Row 3: no slide with figures in reach is nothing to show, scored 0 ("no slide shows a figure at all").
  const r3 =
    m.figureBearing === 0
      ? 0
      : m.exhibitCredit >= t.r3.full
        ? 2
        : m.exhibitCredit >= t.r3.partial
          ? 1
          : 0;
  const r7 =
    m.halfEmpty === 0 ? 2 : m.slides > 0 && m.halfEmpty / m.slides <= t.r7.halfEmptyShare ? 1 : 0;
  const r8 =
    m.longestSameRun >= t.r8.runZero || m.tilesOnlyShare > t.r8.tilesZero
      ? 0
      : m.longestSameRun <= t.r8.runFull && m.tilesOnlyShare <= t.r8.tilesFull
        ? 2
        : 1;
  const r9 =
    m.figureSlidesNoSource >= 2
      ? 0
      : m.figureSlidesNoSource === 1
        ? 1
        : m.sourcedFigureSlides > 0
          ? 2
          : 0;
  return { r3, r7, r8, r9 } as DeckMeasures["codeRows"];
}

/** The job's cost and time. No job: zeros. */
function jobFacts(job: MeasuredJob | undefined) {
  const trace = job?.detail?.trace ?? [];
  const stepUsd: Record<string, number> = {};
  for (const s of trace) stepUsd[s.step] = round((stepUsd[s.step] ?? 0) + num(s.usd), 6);
  const start = job?.createdAt ? Date.parse(job.createdAt) : NaN;
  const end = job?.finishedAt ? Date.parse(job.finishedAt) : NaN;
  const dc = job?.detail?.outcome?.designCheck;
  const check = isObj(dc) && dc.ran === true ? dc : null;
  return {
    jobUsd: round(num(job?.spentUsd), 6),
    makerMs: Math.round(trace.reduce((n, s) => n + num(s.ms), 0)),
    jobSeconds:
      Number.isFinite(start) && Number.isFinite(end)
        ? round(Math.max(0, (end - start) / 1000), 1)
        : 0,
    stepUsd,
    designCheck: {
      ran: !!check,
      found: check ? Math.max(0, Math.trunc(num(check.found))) : 0,
      left: check ? Math.max(0, Math.trunc(num(check.left))) : 0,
    },
  };
}

/**
 * The measures of a deck: its plan laid out again (`pagesOf`), counted slide by slide. The cover is not a content slide.
 * A plan slide that code cannot lay out is not drawn in the file either (`pagesOf` leaves it out), so it is not counted.
 */
export function deckMeasures(
  file: PlanFile,
  job?: MeasuredJob,
  opts: MeasureOptions = {}
): DeckMeasures {
  const t = opts.thresholds ?? scoreThresholds();
  const facts = readFacts(file.facts);
  const pages = new Map(pagesOf(file.plan, facts).map((p) => [p.page, p.layout] as const));
  const first = firstPage(file.plan);
  const perSlide: DeckMeasuresPerSlide[] = [];
  const kinds: { chart: boolean; table: boolean; tiles: boolean; tilesOnly: boolean }[] = [];
  const version = opts.version ?? 2;
  const versioned = version === 2;
  const drawn: typeof file.plan.slides = [];
  let withRef = 0;
  let creditSum = 0;
  let figureBearing = 0;
  let sourcedFigureSlides = 0;
  let noSource = 0;
  const sections = new Set<string>();
  file.plan.slides.forEach((s, i) => {
    const page = i + first;
    const layout: SlideLayout | undefined = pages.get(page);
    if (!layout) return;
    const raw = isObj(s.slide) ? s.slide : {};
    const blocks = slideBlocks(raw);
    const skeleton = typeof raw.skeleton === "string" ? raw.skeleton : (s.planned.skeleton ?? "");
    const chart = blocks.some((b) => CHART_BLOCK_TYPES.has(b));
    const table = blocks.includes("table");
    const tiles = blocks.includes("kpi_tiles");
    const exhibit = exhibitOf(blocks);
    const hasSowhat = typeof raw.sowhat === "string" ? raw.sowhat.trim() !== "" : !!raw.sowhat;
    const pm = pageMeasures(layout, hasSowhat, versioned ? "common" : "legacy");
    // The one count of figures in reach, shared with the outline card's row (document-agents/row-material.ts).
    const inReach = figuresInReach(facts, new Set(s.planned.from ?? []));
    // The slide's own source line: the same `sourceFor` it was drawn with, over the refs it shows.
    const sourced =
      layout.keys.length > 0 &&
      layoutContext(facts, { section: s.section, page, summary: s.summary })
        .sourceFor(layout.keys)
        .trim() !== "";
    if (inReach >= 2) {
      figureBearing++;
      creditSum += chart || table ? 1 : exhibit === "tiles" ? 0.5 : 0;
    }
    if (layout.keys.length > 0) {
      if (sourced) sourcedFigureSlides++;
      else noSource++;
    }
    if (REF_IN_HEADLINE.test(s.planned.headline ?? "")) withRef++;
    if (s.section.trim()) sections.add(s.section.trim());
    kinds.push({
      chart,
      table,
      tiles,
      tilesOnly: blocks.length === 1 && blocks[0] === "kpi_tiles",
    });
    drawn.push(s);
    const message = messageKindOf(s.planned.message);
    perSlide.push({
      page,
      composition: [skeleton, ...[...blocks].sort()].join("+"),
      exhibit,
      refs: layout.keys.length,
      figuresInReach: inReach,
      words: pm.words,
      coverage: pm.coverage,
      emptyBelowPt: pm.emptyBelowPt,
      sourced,
      overflow: pm.overflow,
      ...(versioned && message ? { message } : {}),
    });
  });
  const n = perSlide.length;
  const share = (k: number) => (n ? round(k / n) : 0);
  const compositions = perSlide.map((p) => p.composition);
  const halfEmpty = perSlide.filter((p) => p.coverage < t.r7.minCoverage).length;
  const exhibitCredit = figureBearing ? round(creditSum / figureBearing) : 0;
  const tilesOnlyShare = share(kinds.filter((k) => k.tilesOnly).length);
  const words = perSlide.map((p) => p.words);
  const cover = perSlide.map((p) => p.coverage);
  const measures: DeckMeasures = {
    version,
    gradedAt: (opts.now ?? new Date()).toISOString(),
    commit: opts.commit ?? process.env.COMMIT_SHA ?? "unknown",
    slides: n,
    chartShare: share(kinds.filter((k) => k.chart).length),
    tableShare: share(kinds.filter((k) => k.table).length),
    tilesOnlyShare,
    wordsOnlyShare: share(kinds.filter((k) => !k.chart && !k.table && !k.tiles).length),
    figureBearing,
    exhibitCredit,
    figuresPerSlide: round(mean(perSlide.map((p) => p.refs)), 2),
    titlesWithFigure: share(withRef),
    wordsPerSlide: { mean: round(mean(words), 1), max: words.length ? Math.max(...words) : 0 },
    coverage: { mean: round(mean(cover)), min: cover.length ? Math.min(...cover) : 0 },
    halfEmpty,
    emptyBelowPt: round(mean(perSlide.map((p) => p.emptyBelowPt)), 2),
    longestSameRun: longestRun(compositions),
    compositions,
    overflowCount: perSlide.reduce((a, p) => a + p.overflow, 0),
    figureSlidesNoSource: noSource,
    ...(versioned ? { messageMismatch: mismatchedSlides(drawn).length } : {}),
    sections: sections.size,
    ...jobFacts(job),
    perSlide,
    codeRows: { r3: 0, r7: 0, r8: 0, r9: 0 },
  };
  measures.codeRows = codeRowsOf({ ...measures, sourcedFigureSlides }, t);
  return DeckMeasuresSchema.parse(measures);
}

/** The compact line the Bench shows for a deck (spikes/phase0-plan.md §2). */
export function measuresLine(m: DeckMeasures): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return [
    `chart ${pct(m.chartShare)}`,
    `tiles ${pct(m.tilesOnlyShare)}`,
    `fig titles ${Math.round(m.titlesWithFigure * m.slides)}/${m.slides}`,
    `coverage ${m.coverage.mean.toFixed(2)} (min ${m.coverage.min.toFixed(2)})`,
    `run ${m.longestSameRun}`,
    `no-source ${m.figureSlidesNoSource}`,
    `$${m.jobUsd.toFixed(2)}`,
    `${Math.round(m.jobSeconds)} s`,
    `rows 3/7/8/9 = ${m.codeRows.r3}/${m.codeRows.r7}/${m.codeRows.r8}/${m.codeRows.r9}`,
  ].join(" · ");
}
