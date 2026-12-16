/**
 * A source's figure ledger for the checks (wave 1 batch 1). Every figure Moe reads becomes one record when it enters
 * (`@simplesurface/shared/figures`); a check looks records up instead of re-reading prose. A source of an earlier turn
 * has its ledger persisted (moe_source_figures, db/moe-source-figures.ts); when there is no current row (a fork, a
 * source from before the table, an older extractor) it is rebuilt from the stored body. Both go through the one
 * function below, so no call site knows which it got.
 */
import {
  EXTRACTOR_VERSION,
  extractFigures,
  sourceFiguresOf,
  type Figure,
  type FigureHow,
  type SourceFigures,
  type SourceState,
} from "@simplesurface/shared/figures";
import { SCALE_FACTOR, readHeader } from "@simplesurface/shared/report-numbers";
import { ledgerFromBody } from "../db/moe-source-figures.js";

/** What Moe stored for one source (a session source row). */
export type StoredSource = {
  sourceId: string;
  title?: string | null;
  /** The page text, when Moe kept it. */
  bodyText?: string | null;
  /** The start of the page, when there is no body. */
  excerpt?: string | null;
  /** The source's persisted ledger, when a current row exists. */
  figures?: SourceFigures | null;
};

/**
 * The ledger of a source: the persisted one when it is current, else rebuilt from the stored text in `state` (the one
 * stateOfSource gives). Null when Moe stored no text for the source at all (a source with no text is not checked).
 */
export function ledgerFor(s: StoredSource, state: SourceState): SourceFigures | null {
  if (s.figures && s.figures.extractor >= EXTRACTOR_VERSION) return s.figures;
  const text = s.bodyText?.trim() || s.excerpt?.trim();
  if (!text) return null;
  return ledgerFromBody({
    sourceId: s.sourceId,
    bodyText: text,
    state,
    ...(s.title ? { title: s.title } : {}),
  });
}

/** The text Moe stored for a source, and whether it covers only part of the page; null when there is none. */
export function storedText(
  s: StoredSource,
  state: SourceState
): { text: string; partial: boolean } | null {
  const text = s.bodyText?.trim() || s.excerpt?.trim();
  return text ? { text, partial: state === "cut" || state === "excerpt" } : null;
}

/** A ledger from a text Moe was shown (the passages of an evidence store), in the state its depth gives. */
export function ledgerOfText(
  text: string,
  sourceId: string,
  state: SourceState,
  how: FigureHow = "read"
): SourceFigures {
  return sourceFiguresOf(text, { sourceId, how, state });
}

/**
 * The figures of a text as records, tables through the shared table reader: a bare cell under "INR crore" is INR
 * 92,500 crore (its row label's unit when the column has none), a cell with its own unit keeps it. Citation marks, links
 * and comments are blanked (same length), so none reads as a figure.
 */
export function figuresInUnits(markdown: string): Figure[] {
  const text = markdown.replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length));
  return extractFigures(text, { sourceId: "text", how: "read" }).figures;
}

/** A cell written as bare digits ("925", "1,234.5"), with no unit or word of its own. */
const BARE_DIGITS = /^[-−–]?[\d,.\u00a0\u202f\u2009 ]+$/;

/**
 * The scale a heading declares in brackets ("By country (thousands of units)" → 1e3, "(US$ billions)" → 1e9), else
 * null. A figure outside brackets ("A $5 billion market") declares none.
 */
function headingScale(heading: string | undefined): number | null {
  for (const m of heading?.matchAll(/\(([^()]*)\)/g) ?? []) {
    const scale = readHeader(`(${m[1]})`).measure.scale;
    if (scale) return SCALE_FACTOR[scale];
  }
  return null;
}

/**
 * A table cell's other reading, for matching only. A cell that gave a unit: its digits as written, with no unit (a
 * claim's "925" under "INR crore" still matches the source's "INR 925 billion" by its digits). A bare cell under a
 * heading that declares a scale in brackets: the cell in that scale ("356" under "### By country (thousands of
 * units)" matches a source's 356,000; 18 Nov curation). The cell's own record never takes the heading's unit (PR 1071
 * review 3: a heading may sit over measures of several kinds); this is one more reading a source may bear out. Null
 * otherwise.
 */
export function asWritten(f: Figure): Figure | null {
  if (!f.cell || !BARE_DIGITS.test(f.raw)) return null;
  if (f.unit === null && f.scale === 1) {
    const scale = headingScale(f.hints.heading);
    return scale ? { ...f, value: f.value * scale, scale, tolerance: f.tolerance * scale } : null;
  }
  return { ...f, value: f.shown, scale: 1, unit: null, tolerance: f.tolerance / f.scale };
}

/** Every reading a figure may take: as the table gave it, and its digits as written. */
export const readingsOf = (f: Figure): Figure[] => {
  const bare = asWritten(f);
  return bare ? [f, bare] : [f];
};
