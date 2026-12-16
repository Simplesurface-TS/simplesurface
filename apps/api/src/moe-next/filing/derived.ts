/**
 * A figure worked out in the answer from a sourced figure and the analyst's own assumption (staging 12 Nov, thread
 * 8fbc4efa): "a table of Compressor Technique revenue for 2024–2029, starting from the reported 2024 figure and
 * growing 6% a year". The 2025–2029 rows are 78,259 × 1.06ⁿ. No page holds them and none should: their source is the
 * reported figure and the analyst's 6%, and code can work them out again. Such a figure is backed, and stays marked as
 * a forecast; a figure nothing derives is still left out.
 *
 * Code recomputes, never trusts: a figure is derived only when it is, within the rounding both show, a base figure of
 * the same text that a cited source (or a calculation) backs, grown or shrunk at a rate the analyst wrote, compounded
 * over a whole number of periods (1 to {@link MAX_PERIODS}). One rule for every check that leaves figures out: the
 * filing and the simpledoc edits (figure-check.ts), the slides' material (document-agents/deck-material.ts, through
 * checkFigures) and Moe's content (put-in-report.ts prepareContent).
 */
import { readFigures, type Figure, type ReadFigure } from "../numbers.js";
import { asWritten } from "../figures-ledger.js";
import { sourceable } from "../update/guards.js";

/** The most periods a rate is compounded over (years of a forecast). */
const MAX_PERIODS = 30;

/** Words that make a per cent in the analyst's message a rate to grow by, not a share. */
const RATE_WORDS =
  /\b(?:grow\w*|growth|cagr|compound\w*|increas\w*|ris(?:e|es|ing)|declin\w*|fall\w*|shrink\w*|drop\w*|decreas\w*|contract\w*|a year|per year|per annum|p\.?\s?a\.?|annual(?:ly)?|each year|every year|yearly|y\/y|yoy)\b/i;
/** Words that make the rate a fall. */
const FALL_WORDS = /\b(?:declin\w*|fall\w*|shrink\w*|drop\w*|decreas\w*|contract\w*)\b/i;

/** What says a figure is worked out, not reported: a forecast, a projection, an assumption, a scenario. */
export const FORECAST_WORDS =
  /\b(?:forecast\w*|project(?:ed|ion|ions)|estimat\w*|scenario\w*|assum\w*|illustrative|implied|outlook|plan(?:ned)?|budget\w*|target\w*|expected)\b/i;

/** The note after a derived figure whose sentence, row and table say nothing of it being worked out. */
export const DERIVED_NOTE = "(forecast)";

/** A rate the analyst wrote: the fraction it grows by a period (−0.03 for "falling 3% a year"), and as written. */
type AnalystRate = { rate: number; raw: string };

/** The sentences of a message (a decimal never splits). */
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?;\n])\s+/);

/**
 * The growth rates the analyst's own messages state: a per cent in a sentence that speaks of growing or falling
 * ("growing 6% a year", "my 6% annual growth", "a 5% CAGR", "falling 3% a year"). Moe's words never count.
 */
export function analystRates(said: readonly string[]): AnalystRate[] {
  const out: AnalystRate[] = [];
  for (const text of said)
    for (const s of sentencesOf(text)) {
      if (!RATE_WORDS.test(s)) continue;
      for (const f of readFigures(s, { every: true })) {
        if (f.unit !== "%" || f.range || f.value === 0 || Math.abs(f.value) >= 100) continue;
        const rate = ((f.value < 0 || FALL_WORDS.test(s) ? -1 : 1) * Math.abs(f.value)) / 100;
        if (!out.some((r) => r.rate === rate)) out.push({ rate, raw: f.raw });
      }
    }
  return out;
}

/** A figure's readings: as written with its unit, and a table cell's bare digits. */
const readings = (
  f: Figure | ReadFigure
): { value: number; unit: string | null; tolerance: number }[] => {
  const bare = "cell" in f ? asWritten(f as Figure) : null;
  return bare ? [f, bare] : [f];
};

/**
 * The base and the periods that derive `f` from one of `bases` at one of `rates`, or null. Units must agree (or one
 * side has none); the result must match within the rounding the figure shows plus the base's, carried through the
 * periods (and the figure's own rounding once a period, for a model that rounded as it went).
 */
export function derivedFrom(
  f: Figure | ReadFigure,
  bases: readonly Figure[],
  rates: readonly AnalystRate[]
): { base: Figure; rate: AnalystRate; periods: number } | null {
  if (!rates.length || !bases.length) return null;
  for (const mine of readings(f)) {
    if (!mine.value || mine.unit === "%") continue;
    for (const base of bases) {
      if (base === f) continue;
      for (const b of readings(base)) {
        if (!b.value || Math.sign(b.value) !== Math.sign(mine.value)) continue;
        if (mine.unit !== null && b.unit !== null && mine.unit !== b.unit) continue;
        for (const rate of rates) {
          const factor = 1 + rate.rate;
          if (factor <= 0) continue;
          let grown = b.value;
          for (let n = 1; n <= MAX_PERIODS; n++) {
            grown *= factor;
            const tol =
              mine.tolerance * n + b.tolerance * factor ** n + Math.abs(mine.value) * 1e-9;
            if (Math.abs(grown - mine.value) <= tol) return { base, rate, periods: n };
            // Past it, growing; or below it, shrinking: no later period comes back.
            if (
              (factor > 1 && grown > mine.value + tol) ||
              (factor < 1 && grown < mine.value - tol)
            )
              break;
          }
        }
      }
    }
  }
  return null;
}

/** How a figure is worked out from two others beside it. */
export type ArithmeticOp = "share" | "change" | "ratio" | "difference" | "sum";

/**
 * The two figures of the same sentence or table row (`beside`) that `f` is worked out from, and how: a share of one in
 * the other ("51,886 … is 8.65% of the 600,000 target"), the change from one to the other in per cent ("up 7% on
 * 48,677"), a ratio ("2.1×"), a difference or a sum. Staging 12 Nov, thread b2d44779: the same sentence was kept when
 * the answer had run calculate and left out when Moe wrote it again as content.
 *
 * Code recomputes, never trusts: the result must match `f` within the rounding `f` shows plus what the operands' own
 * rounding carries through. Only figures worth a source (no year, no bare small count) in the same sentence or row are
 * operands (a pair taken from anywhere in a part
 * would match a rounded per cent by chance), and only those `backed` says have a source or a calculation behind them.
 * Amounts must be in one unit (or one side bare); a per cent is never an operand of a share.
 */
export function arithmeticFrom(
  f: Figure | ReadFigure,
  beside: readonly Figure[],
  backed: (op: Figure) => boolean
): { op: ArithmeticOp; a: Figure; b: Figure } | null {
  const ops = beside.filter(
    (o) => o !== f && o.value !== 0 && !o.range && sourceable(o) && backed(o)
  );
  if (ops.length < 2 || f.range) return null;
  const fit = (got: number, slack: number) =>
    Math.abs(got - f.value) <= f.tolerance + slack + Math.abs(f.value) * 1e-9;
  const sameUnit = (a: Figure, b: Figure) =>
    a.unit === b.unit || a.unit === null || b.unit === null;
  for (const a of ops)
    for (const b of ops) {
      if (a === b || !sameUnit(a, b)) continue;
      const amounts = a.unit !== "%" && b.unit !== "%";
      // The rounding the operands show, carried into a quotient: d(a/b) = da/|b| + |a|·db/b².
      const q = a.value / b.value;
      const dq = a.tolerance / Math.abs(b.value) + (Math.abs(a.value) * b.tolerance) / b.value ** 2;
      if (f.unit === "%") {
        if (!amounts) continue;
        if (fit(q * 100, dq * 100)) return { op: "share", a, b };
        // A change written without its sign ("up 7%", "a 6% fall") is the same figure.
        const change = (q - 1) * 100;
        if (fit(change, dq * 100) || fit(-change, dq * 100)) return { op: "change", a, b };
        continue;
      }
      if (f.unit === "x") {
        if (amounts && fit(q, dq)) return { op: "ratio", a, b };
        continue;
      }
      // A difference or a sum is an amount in its operands' unit (one side may be bare); two per cents differ in
      // points ("25.2% against 21.1%, 4.1 pp").
      const points = f.unit === "pp" && a.unit === "%" && b.unit === "%";
      if (!points && f.unit !== null && a.unit !== null && f.unit !== a.unit) continue;
      const slack = a.tolerance + b.tolerance;
      if (points) {
        if (fit(a.value - b.value, slack)) return { op: "difference", a, b };
        continue;
      }
      if (a.value > b.value && fit(a.value - b.value, slack)) return { op: "difference", a, b };
      if (fit(a.value + b.value, slack)) return { op: "sum", a, b };
    }
  return null;
}

/** Why a figure needs no page of its own: what {@link workedOut} found. */
export type WorkedOut =
  | { kind: "calc"; id: string }
  | { kind: "rate"; rate: AnalystRate }
  | { kind: "forecast"; base: Figure; rate: AnalystRate; periods: number }
  | { kind: "arithmetic"; op: ArithmeticOp; a: Figure; b: Figure };

/**
 * The one rule every check that leaves figures out reads (the filing and the simpledoc edits through figure-check.ts
 * checkFigures, Moe's content through put-in-report.ts prepareContent, the slides' material through
 * document-agents/deck-material.ts): a figure needs no page of its own when it is a calculation Moe ran (`calc`), the
 * analyst's own rate where its sentence or row says it is theirs (`context`), a forecast grown from a backed base at
 * that rate, or worked out from two backed figures beside it. Null: it needs a source.
 */
export function workedOut(
  f: Figure,
  input: {
    /** The calculation the figure is (a result or its working), when there is one. */
    calc?: Figure | undefined;
    /** The words that say a figure is the analyst's or a forecast: its paragraph; a row with its header and caption. */
    context: string;
    rates: readonly AnalystRate[];
    /** Figures of the text a source or a calculation backs: what a forecast is grown from. */
    bases: () => readonly Figure[];
    /** The figures of the same sentence or row. */
    beside: readonly Figure[];
    /** Whether a figure of the text has a source or a calculation behind it. */
    backed: (op: Figure) => boolean;
  }
): WorkedOut | null {
  if (input.calc) return { kind: "calc", id: input.calc.id };
  const rate = analystRateOf(f, input.context, input.rates);
  if (rate) return { kind: "rate", rate };
  if (input.rates.length) {
    const grown = derivedFrom(f, input.bases(), input.rates);
    if (grown) return { kind: "forecast", ...grown };
  }
  const worked = arithmeticFrom(f, input.beside, input.backed);
  return worked ? { kind: "arithmetic", ...worked } : null;
}

/**
 * The rate figure itself ("your **6% annual growth assumption**"): a per cent the analyst wrote as a rate, in a
 * sentence or row that says it is an assumption or a forecast. Its source is the analyst's message.
 */
export function analystRateOf(
  f: Figure | ReadFigure,
  unitText: string,
  rates: readonly AnalystRate[]
): AnalystRate | null {
  if (f.unit !== "%" || !(FORECAST_WORDS.test(unitText) || /\b(?:your|you)\b/i.test(unitText)))
    return null;
  return (
    rates.find((r) => Math.abs(Math.abs(r.rate) * 100 - Math.abs(f.value)) <= f.tolerance) ?? null
  );
}
