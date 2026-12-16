/**
 * Comparing figures: the same value within the rounding the claim shows, a record that backs a claim, periods that
 * agree, and whether a record is about the entity a claim names. Plus a small index of records by value, so a check
 * looks a figure up instead of re-reading prose. Pure.
 */
import { samePeriod, type Period } from "../report-numbers/read.js";
import type { Figure, SourceHead } from "./types.js";

/** What the comparison needs of a figure: a read figure or a record. */
type Valued = { value: number; unit: string | null; tolerance: number };
type Shown = Valued & { shown: number; scale: number };

/**
 * The same value, within the rounding `a` shows ("726 cr" is 725.8 crore; "7,258" is 7,258.4 million). Units must
 * agree when both sides have one; a per cent is never a currency amount.
 */
export const sameValue = (a: Valued, b: Valued): boolean =>
  (a.unit === b.unit || a.unit === null || b.unit === null) &&
  !(a.unit === "%" && b.unit !== "%" && b.unit !== null) &&
  Math.abs(a.value - b.value) <= Math.max(a.tolerance, Math.abs(a.value) * 1e-9);

/**
 * `source` backs the figure `claim` writes: the same value, or (a bare number such as "23.28" in "23.28 × 95.15")
 * the source's number as written, whatever scale word the source gives it ("USD 23.28 Billion").
 */
export const backs = (claim: Shown, source: Shown): boolean =>
  sameValue(claim, source) ||
  (claim.unit === null &&
    claim.scale === 1 &&
    Math.abs(claim.shown - source.shown) <= claim.tolerance);

/** The claim's period is unknown, the record's is unknown, or both agree on basis and year. */
export const periodMatches = (
  claim: Period | null | undefined,
  fig: Pick<Figure, "period">
): boolean => (!claim || !fig.period ? true : samePeriod(claim, fig.period));

const STOP = new Set([
  "the",
  "and",
  "of",
  "for",
  "inc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "company",
  "co",
  "plc",
  "llc",
  "group",
  "holdings",
  "its",
  "in",
  "on",
  "a",
  "an",
  "s",
]);

/** The words of an entity name that identify it: lower case, no punctuation, no company suffixes. */
export function entityTokens(about: string): string[] {
  return about
    .toLowerCase()
    .replace(/[’']s\b/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2 && !STOP.has(t));
}

/**
 * Whether the record is about the entity a claim names: every identifying word of the name appears in the record's
 * hints (heading, caption, row, column), its sentence, or the source's head (title, site, first heading, first line).
 * An empty name says nothing, so it passes.
 */
export function entityInHints(about: string, fig: Figure, head?: SourceHead): boolean {
  const tokens = entityTokens(about);
  if (!tokens.length) return true;
  const hay = [
    fig.hints.heading,
    fig.hints.caption,
    fig.hints.row,
    fig.hints.column,
    fig.sentence,
    head?.title,
    head?.site,
    head?.h1,
    head?.lead,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/* ───────────────────────── the index ───────────────────────── */

/** Records by value: `find` gives those within a tolerance of a value. */
export type FigureIndex = {
  add(figures: readonly Figure[]): void;
  /** Takes out the records `drop` says yes to. */
  remove(drop: (f: Figure) => boolean): void;
  /** The records whose value is within `tol` of `value` (an exact match when `tol` is 0). */
  find(value: number, tol?: number): Figure[];
  readonly size: number;
  all(): readonly Figure[];
};

export function figureIndex(initial: readonly Figure[] = []): FigureIndex {
  const items: Figure[] = [];
  let sorted = true;
  const ensure = () => {
    if (!sorted) {
      items.sort((a, b) => a.value - b.value);
      sorted = true;
    }
  };
  const index: FigureIndex = {
    add(figures) {
      for (const f of figures) items.push(f);
      if (figures.length) sorted = false;
    },
    remove(drop) {
      let w = 0;
      for (const f of items) if (!drop(f)) items[w++] = f;
      items.length = w;
    },
    find(value, tol = 0) {
      ensure();
      const slack = Math.max(tol, Math.abs(value) * 1e-9);
      let lo = 0;
      let hi = items.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (items[mid]!.value < value - slack) lo = mid + 1;
        else hi = mid;
      }
      const out: Figure[] = [];
      for (let i = lo; i < items.length && items[i]!.value <= value + slack; i++)
        out.push(items[i]!);
      return out;
    },
    get size() {
      return items.length;
    },
    all() {
      return items;
    },
  };
  index.add(initial);
  return index;
}
