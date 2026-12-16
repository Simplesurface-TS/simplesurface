/**
 * A second reading of "is this figure in the material", in code, for the figures the box's trace listed as untraced
 * (apps/file-box/box/nums.py is the first). The box sees the answer, the report and the cited sources; the analyst's
 * own typed numbers and the thread's other answers are material too, and a figure printed there is traced. The card
 * says "N figures couldn't be traced" only for figures that are in none of it.
 *
 * Number reading matches the box: thousands commas, Indian grouping, space-grouped thousands (33 160, as Swedish and
 * French filings print them), a decimal comma, and a figure written to decimals standing for what rounds to it.
 * Rescales by a power of ten (MSEK against billions, crore against million) are allowed; only a close match counts.
 */
import type { UntracedFigure } from "./types.js";

export type Written = { value: number; dec: number };

const TEXT_NUMBER = /(?<![\w.])\(?-?[₹$€£]?\s?(?:\d{1,3}(?:,\d{2,3})+(?!\d)|\d+)(?:\.\d+)?\)?%?/g;
const SPACE_GROUPED = /(?<![\w.,])(\d{1,3}(?:[ \u00a0\u202f\u2009]\d{3})+)(?!\d)(?:[.,](\d+))?/g;
const DECIMAL_COMMA = /(?<![\w.,])(\d{1,3}),(\d{1,2})(?![\d,])/g;

/** Every number a text writes, with the decimals it was written with. A superset of the plain reading. */
export function numbersIn(text: string): Written[] {
  const out: Written[] = [];
  for (const m of text.matchAll(TEXT_NUMBER)) {
    const tok = m[0];
    const neg =
      (tok.startsWith("(") && tok.endsWith(")")) || tok.replace(/^\(/, "").startsWith("-");
    const t = tok.replace(/[^\d.]/g, "");
    if (!t || t === ".") continue;
    const v = Number(t);
    if (!Number.isFinite(v)) continue;
    out.push({ value: neg ? -v : v, dec: t.includes(".") ? t.split(".")[1]!.length : 0 });
  }
  for (const m of text.matchAll(SPACE_GROUPED)) {
    const frac = m[2] ?? "";
    out.push({
      value: Number(m[1]!.replace(/\D/g, "") + (frac ? `.${frac}` : "")),
      dec: frac.length,
    });
  }
  for (const m of text.matchAll(DECIMAL_COMMA))
    out.push({ value: Number(`${m[1]}.${m[2]}`), dec: m[2]!.length });
  return out;
}

const SCALES = [1, 100, 1000, 1e5, 1e6, 1e7, 1e9, 1e12];
/** A figure written with decimals stands for what rounds to it only when it shows three or more figures. */
const ROUNDED = 0.005;

function lowerBound(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class NumberIndex {
  private readonly v: number[];
  private readonly fine: { value: number; half: number }[];
  private readonly fineV: number[];
  private widest = 0;

  constructor(values: Written[]) {
    this.v = values
      .filter((x) => x.value)
      .map((x) => Math.abs(x.value))
      .sort((a, b) => a - b);
    this.fine = values
      .filter((x) => x.value && x.dec >= 1 && 0.5 * 10 ** -x.dec <= ROUNDED * Math.abs(x.value))
      .map((x) => ({ value: Math.abs(x.value), half: 0.5 * 10 ** -x.dec }))
      .sort((a, b) => a.value - b.value);
    this.fineV = this.fine.map((f) => f.value);
    for (const f of this.fine) this.widest = Math.max(this.widest, f.half);
  }

  get size(): number {
    return this.v.length;
  }

  private rounded(cand: number): boolean {
    if (!this.fine.length) return false;
    let i = lowerBound(this.fineV, cand - this.widest - 1e-9);
    while (i < this.fine.length && this.fine[i]!.value <= cand + this.widest + 1e-9) {
      if (Math.abs(this.fine[i]!.value - cand) <= this.fine[i]!.half + 1e-9) return true;
      i++;
    }
    return false;
  }

  has(x: number, opts: { rel?: number; scaled?: boolean } = {}): boolean {
    const rel = opts.rel ?? 0.002;
    const a = Math.abs(x);
    if (a === 0) return true;
    for (const s of opts.scaled === false ? [1] : SCALES) {
      const cands = s === 1 ? [a] : [a * s, a / s];
      for (const cand of cands) {
        const tol = Math.max(
          (s === 1 ? rel : Math.min(rel, 0.0005)) * cand,
          s === 1 ? (cand >= 10 ? 0.51 : 0.0051) : 0
        );
        const i = lowerBound(this.v, cand - tol);
        if (i < this.v.length && this.v[i]! <= cand + tol) return true;
        if (s !== 1 && this.rounded(cand)) return true;
      }
    }
    return false;
  }
}

/** True when the figure is printed in the texts (as it is, as a percent of a fraction, or rescaled). */
export function isTraced(value: number, index: NumberIndex): boolean {
  return index.has(value) || index.has(value * 100, { scaled: false });
}

/**
 * The untraced figures that really are in none of the texts. `texts` are the material (the answer, the report, the
 * cited sources, the analyst's uploads and own words, the thread's other answers).
 */
export function dropTraced(untraced: UntracedFigure[], texts: readonly string[]): UntracedFigure[] {
  if (!untraced.length) return untraced;
  const index = new NumberIndex(texts.flatMap((t) => numbersIn(t)));
  if (!index.size) return untraced;
  return untraced.filter((u) => !isTraced(u.value, index));
}
