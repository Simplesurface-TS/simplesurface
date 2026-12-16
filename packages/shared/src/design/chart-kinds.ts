/**
 * The chart kinds, in one place: every kind the shared block schema knows (storyboard.ts BlockSchema), the ones
 * simpleslides draws, and the ones a Bench piece may name. Every list of chart kinds on the live simpleslides path reads
 * these (assemble.ts's chart gate, the writer's contract in words.ts, the Bench's piece check), so a new kind is added
 * here once. Pure.
 */
import type { BlockType } from "./storyboard.js";

/** Every chart kind the block schema knows, in the schema's order. */
export const CHART_KINDS = [
  "column",
  "bar_ranked",
  "stacked",
  "line",
  "donut",
  "waterfall",
  "scatter",
  "area",
  "combo",
] as const satisfies readonly BlockType[];
export type ChartBlockKind = (typeof CHART_KINDS)[number];

/** The kinds simpleslides draws (assemble.ts): a slide's chart spec names one of these, in this order in its words. */
export const SIMPLESLIDES_CHART_KINDS = [
  "column",
  "bar_ranked",
  "stacked",
  "line",
  "donut",
  "waterfall",
  "scatter",
  "area",
  "combo",
] as const satisfies readonly ChartBlockKind[];
export type SimpleslidesChartKind = (typeof SIMPLESLIDES_CHART_KINDS)[number];

/** Whether a spec's type is a chart simpleslides draws. */
export const isSimpleslidesChart = (type: unknown): type is SimpleslidesChartKind =>
  (SIMPLESLIDES_CHART_KINDS as readonly unknown[]).includes(type);

/**
 * The Bench's chart kinds: a piece's `chart:<kind>` renderer names one of these. A kind joins only once it works on the
 * page and natively in the .pptx (W1-C: scatter, area and combo, 4 Dec), so it is its own list, not a copy of the one above.
 */
export const SLIDE_CHART_KINDS = [
  "column",
  "bar_ranked",
  "stacked",
  "line",
  "donut",
  "waterfall",
  "scatter",
  "area",
  "combo",
] as const satisfies readonly SimpleslidesChartKind[];
