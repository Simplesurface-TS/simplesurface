/**
 * The figure record: one number as it entered a turn (read from a page, found by a search, taken from a file,
 * worked out by calculate), with the words around it. Every check and maker looks records up instead of re-reading
 * prose. Plain data, JSON-safe, no dependencies beyond the period and measure types of report-numbers.
 */
import type { Measure, Period } from "../report-numbers/read.js";

export type Qualifier = "over" | "about" | "under";

/** One figure as written, at its place in a text. What the number reader gives (moe-next/numbers.ts re-exports it). */
export type ReadFigure = {
  /** The figure's value, its sign and scale applied: "726 cr" is 7.26e9, "−5%" is −5. */
  value: number;
  /** The number as written, without its scale: "726 cr" is 726. */
  shown: number;
  /** What the scale word multiplies by (1 when there is none). */
  scale: number;
  /** "$", "€", "₹", "%", "pp", "x", an ISO code ("JPY") … or null for a bare number. */
  unit: string | null;
  qualifier: Qualifier | null;
  /** The qualifier as written ("over", "+", ">"), else null. */
  qualifierText: string | null;
  /** The figure as written, qualifier included. */
  raw: string;
  /** Where the number starts (its sign and currency included) and where the figure ends (after its scale and currency). */
  start: number;
  end: number;
  /** Rounding the figure shows ("2.5M" is ±0.05M, "726 cr" is ±0.5 cr). */
  tolerance: number;
  /** Set on each end of a range ("2,000–3,000"). */
  range?: true;
  /** What a rate is per, as a currency: "95.15 INR/USD" is "₹" per "$". */
  per?: string;
};

/** How a figure entered the turn. */
export type FigureHow = "read" | "search" | "file" | "image" | "calculate";

/** The words that say what a figure is about, nearest first. All optional, all short. */
export type FigureHints = {
  /** The nearest heading above it. */
  heading?: string;
  /** A table's caption: the line right above it, or a "Table N" line. */
  caption?: string;
  /** The row label of its table row. */
  row?: string;
  /** The column header of its table column. */
  column?: string;
};

/** Where a table cell sits, and the unit its column gives it. */
export type FigureCell = {
  /** 0-based position among the page's tables. */
  table: number;
  row: string;
  column: string;
  /** The unit the column gave a bare cell ("₹" for a "(INR crore)" column, "%"), else null. */
  unit: string | null;
};

export type Figure = Omit<ReadFigure, "start" | "end"> & {
  /**
   * `s7@45012` for a figure of a page (source, offset), `S3.2#118` for a figure inside a shown passage (passage,
   * offset; memory only), `C2`, `C2:converted`, `C2:percent` for a calculation, `t<seq>.C2` once persisted.
   */
  id: string;
  sourceId: string;
  how: FigureHow;
  /** Where the figure starts and ends in the stored text (the page, or the passage for `S3.2#118` ids). */
  at: number;
  end: number;
  /** The shown passage it sits in ("S3.2"); memory only, never persisted. */
  passage?: string;
  /** What the figure counts, as the report-numbers reader names it. */
  measure?: Measure;
  /** The period written beside it (or in its row or column), else null. */
  period: Period | null;
  /** The sentence it is in (≤ 240 chars), or "Row · Column" for a table cell. */
  sentence: string;
  cell?: FigureCell;
  hints: FigureHints;
  /** The page it is on, from "Page N:" labels. */
  page?: number;
  /** A worked-out figure: its expression and the ids of the figures it was worked from. */
  derived?: { expression: string; operands: string[] };
};

/** A source's state: the page read in full, a page cut at the fetch cap, search highlights, or an excerpt. */
export type SourceState = "full" | "cut" | "search" | "excerpt";

/** What the page says it is: its title, publisher, first heading and first line. */
export type SourceHead = {
  title?: string;
  site?: string;
  h1?: string;
  lead?: string;
  /** The passages Moe was shown from the source (stored with the ledger, so a later turn is handed the same ones). */
  shown?: string[];
};

/** All the figures of one source. */
export type SourceFigures = {
  sourceId: string;
  state: SourceState;
  /** Length of the text the offsets refer to. */
  chars: number;
  /** The extractor's version; a stored ledger with an older one is rebuilt from the body. */
  extractor: number;
  head: SourceHead;
  figures: Figure[];
  /** True when the figure cap cut the list short. */
  truncated?: boolean;
};

/**
 * The extractor's version. Bump it when what a record holds changes, so stored ledgers are rebuilt. 2 (12 Nov): digits
 * grouped with plain spaces ("MSEK 78 259") are one number, and a dash with a space only before it is a sign. 3 (18 Nov):
 * header and heading scales ("(millions)", "(thousands of units)"), a "%" in a label is not a unit, German numbers
 * ("139.500", "1,2 Mio.", "46 Prozent"), "went up to" is a level, a dated year before a figure is not a range, and a
 * "13 countries" cell is not a figure. 4 (18 Nov): a scale word that is a figure's own ("EUR 300 million" above a table)
 * is not the unit of the table's bare cells, nor is a scale around a table whose cells write their own. 5 (26 Nov): a
 * cell the strict reader leaves as text ("~3.3", "around 4.4") is read in its column's measure, as a bare cell beside
 * it is ("3.47" under "(mn b/d)" was 3.47 million, "around 4.4" 4.4 plain units).
 */
export const EXTRACTOR_VERSION = 5;

/** The most figures one source keeps. */
export const MAX_FIGURES_PER_SOURCE = 1_500;
