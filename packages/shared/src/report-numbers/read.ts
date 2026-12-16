/**
 * Reading one table cell, one column header or one row label of a written
 * section: its number, scale (thousand … lakh crore), currency, per cent,
 * unit word and period (FY2025, CY2024, 2024). Pure.
 *
 * Strict on purpose: a cell is a number only when the whole cell reads as
 * one figure (with an optional unit word and a note in brackets). Anything
 * else — a range, "about 5", "12*", two figures that disagree, a currency
 * that contradicts its column — stays text, with the reason.
 */

import { joinSpacedGroups } from "../figures/spaced.js";
import { sameUnitIn, unitOf, VALUE_KINDS } from "../figures/units.js";

/* ── Periods ───────────────────────────────────────────────────────── */

/** FY: a fiscal year named by the year it ends in. CY: a calendar year said so. year: a bare year. */
export type PeriodBasis = "FY" | "CY" | "year";

export interface Period {
  basis: PeriodBasis;
  /** The year it ends in (FY 2024-25 → 2025). */
  year: number;
  /** "FY2025", "CY2024", "2024". */
  label: string;
}

function period(basis: PeriodBasis, year: number): Period {
  return { basis, year, label: basis === "year" ? String(year) : `${basis}${year}` };
}

const fullYear = (yy: string) => (yy.length === 2 ? 2000 + Number(yy) : Number(yy));

// Longest spellings first: "FY 2024-25" before "FY2024", "2024-25" before "2024".
const PERIOD_PATTERNS: { re: RegExp; make: (m: RegExpExecArray) => Period | null }[] = [
  {
    // FY 2024-25, FY2024-2025, FY 24-25
    re: /\bFY\s?'?(\d{2}|\d{4})\s?[-–/]\s?(\d{2}|\d{4})\b/i,
    make: (m) => fiscalSpan(m[1]!, m[2]!),
  },
  { re: /\bFY\s?'?(\d{4}|\d{2})\b/i, make: (m) => period("FY", fullYear(m[1]!)) },
  { re: /\bCY\s?'?(\d{4}|\d{2})\b/i, make: (m) => period("CY", fullYear(m[1]!)) },
  // 2024-25 with no FY: the Indian fiscal year it spells.
  { re: /\b((?:19|20)\d{2})\s?[-–/]\s?(\d{2})\b/, make: (m) => fiscalSpan(m[1]!, m[2]!) },
  { re: /\b((?:19|20)\d{2})\b/, make: (m) => period("year", Number(m[1]!)) },
];

function fiscalSpan(a: string, b: string): Period | null {
  const start = fullYear(a);
  const end = b.length === 2 ? Math.floor(start / 100) * 100 + Number(b) : Number(b);
  return end === start + 1 ? period("FY", end) : null;
}

function findPeriod(text: string): { period: Period; start: number; end: number } | null {
  for (const { re, make } of PERIOD_PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const p = make(m);
    return p ? { period: p, start: m.index, end: m.index + m[0].length } : null;
  }
  return null;
}

/**
 * Every period written in `text`, in reading order, each with its span. A longer spelling wins over a part of it
 * ("FY 2024-25" is one period, not "2024"); spans never overlap.
 */
export function periodsIn(text: string): { period: Period; start: number; end: number }[] {
  const taken: { period: Period; start: number; end: number }[] = [];
  for (const { re, make } of PERIOD_PATTERNS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    for (const m of text.matchAll(g)) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some((t) => start < t.end && end > t.start)) continue;
      const p = make(m as RegExpExecArray);
      if (p) taken.push({ period: p, start, end });
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/** The first period written in `text` ("sales rose in FY2025" → FY2025), else null. */
export function periodIn(text: string): Period | null {
  return periodsIn(text)[0]?.period ?? null;
}

/** A row label that is a period and nothing else ("FY2022", "2024", "FY 2024-25"), else null. */
export function readPeriodLabel(text: string): Period | null {
  const t = text.trim();
  const found = findPeriod(t);
  if (!found) return null;
  return found.start === 0 && found.end === t.length ? found.period : null;
}

/** The one period a header names ("FY2025 share (%)", "UK sales (GBP m), 2024"); null for none or two. */
export function readHeaderPeriod(text: string): Period | null {
  const found = findPeriod(text);
  if (!found) return null;
  // A year that is the money's price base ("(2024$/kWh)", "2024 dollars", "real 2023 prices") says what the money is worth,
  // not when the figure is for: read as the period, a cost for 2030 was charted as "2024" (17 Nov r3 deck A slide 3).
  if (
    PRICE_BASE_AFTER.test(text.slice(found.end)) ||
    PRICE_BASE_BEFORE.test(text.slice(0, found.start))
  )
    return null;
  const rest = text.slice(0, found.start) + " " + text.slice(found.end);
  return findPeriod(rest) ? null : found.period;
}

export const samePeriod = (a: Period | null, b: Period | null) =>
  a === null || b === null ? a === b : a.basis === b.basis && a.year === b.year;

/* ── Measures: what a number counts ────────────────────────────────── */

export type Scale =
  | "thousand"
  | "lakh"
  | "million"
  | "crore"
  | "billion"
  | "trillion"
  | "lakh crore";

export const SCALE_FACTOR: Record<Scale, number> = {
  thousand: 1e3,
  lakh: 1e5,
  million: 1e6,
  crore: 1e7,
  billion: 1e9,
  trillion: 1e12,
  "lakh crore": 1e12,
};

/** Scale words, longest first. `glued`: may follow the digits with no space ("3.5bn", "40k"). */
const SCALE_WORDS: { word: string; scale: Scale; glued: boolean }[] = [
  { word: "lakh crore", scale: "lakh crore", glued: false },
  { word: "thousand", scale: "thousand", glued: false },
  { word: "million", scale: "million", glued: false },
  { word: "billion", scale: "billion", glued: false },
  { word: "trillion", scale: "trillion", glued: false },
  { word: "crores", scale: "crore", glued: false },
  { word: "crore", scale: "crore", glued: false },
  { word: "lakhs", scale: "lakh", glued: false },
  { word: "lakh", scale: "lakh", glued: false },
  { word: "mln", scale: "million", glued: true },
  { word: "bn", scale: "billion", glued: true },
  { word: "mn", scale: "million", glued: true },
  { word: "tn", scale: "trillion", glued: true },
  { word: "cr", scale: "crore", glued: true },
  { word: "k", scale: "thousand", glued: true },
  { word: "m", scale: "million", glued: true },
  { word: "b", scale: "billion", glued: true },
];

/**
 * Currency markers and the ISO code each stands for. The one table: the cell reader here and the
 * designed slides (design/numbers.ts, design/units.ts) read it, so a currency one of them knows
 * the others know too ("PKR 119.20 billion" lost its currency on a chart's unit line, 2026-09-29).
 */
export const CURRENCY_ISO: Record<string, string> = {
  "₹": "INR",
  rs: "INR",
  "rs.": "INR",
  inr: "INR",
  $: "USD",
  us$: "USD",
  usd: "USD",
  "£": "GBP",
  gbp: "GBP",
  "€": "EUR",
  eur: "EUR",
  rmb: "CNY",
  ...Object.fromEntries(
    // ISO 4217 codes beyond the four above that report topics have used.
    "PKR VND BDT LKR NPR IDR CNY JPY KRW AED SAR BRL MXN ZAR CHF SEK CAD AUD"
      .split(" ")
      .map((c) => [c.toLowerCase(), c])
  ),
};
/** The markers as a regex alternation (case-insensitive use), a longer spelling before its part. */
export const CURRENCY_MARKS = [
  "₹",
  "rs\\.?",
  "us\\$",
  "\\$",
  "£",
  "€",
  ...Object.keys(CURRENCY_ISO).filter((k) => /^[a-z]{3}$/.test(k)),
].join("|");
/**
 * After a year: a currency sign written onto it ("2024$/kWh", "2023€") or a word that makes it a price base ("2024
 * prices", "2024 dollars"). "2024 (USD m)" and "2024 USD bn" stay a period: there the year is the figure's.
 */
const PRICE_BASE_AFTER = /^(?:us\$|\$|€|£|₹)|^\s(?:prices|dollars|euros|pounds|money)\b/i;
/** Before a year: "real" or "constant" make it a price base ("real 2023 prices", "constant 2020 USD"). */
const PRICE_BASE_BEFORE = /\b(?:real|constant)\s*$/i;
const CURRENCY_PREFIX = new RegExp(`^(${CURRENCY_MARKS})\\s?`, "i");
const CURRENCY_IN_BRACKETS = new RegExp(`(?<![a-z])(${CURRENCY_MARKS})(?![a-z])`, "i");

export interface Measure {
  /** The thing counted, as the table names it ("units", "outlets"); null when it says none. */
  unit: string | null;
  /** ISO code (INR, USD, GBP, EUR, PKR …) for money. */
  currency: string | null;
  /** A per cent (the number is 29.76 for 29.76%). */
  percent: boolean;
  /** The scale the figures are written in, for display; values are always stored unscaled. */
  scale: Scale | null;
}

const NO_MEASURE: Measure = { unit: null, currency: null, percent: false, scale: null };

/**
 * A unit the one unit table knows (`rule:units`, ../figures/units.ts) that names what is counted ("GW", "m²",
 * "MtCO2e"), never one that changes a value (a currency, a scale, a per cent): those the reader takes itself.
 */
const measureUnit = (word: string): boolean => {
  const u = unitOf(word);
  return !!u && !VALUE_KINDS.includes(u.kind);
};

/**
 * Two unit words for one thing: the same unit by the one unit table ("GW" and "gigawatts", "tonnes" and "t"), else the
 * same word without case or a plural "s" ("units" and "Unit").
 */
export function sameUnitWord(a: string | null, b: string | null): boolean {
  if (a && b) {
    const same = sameUnitIn(a, b);
    if (same !== null) return same;
  }
  const unit = (u: string | null) => (u ? u.toLowerCase().replace(/s$/, "") : null);
  return unit(a) === unit(b);
}

/** Same thing counted: unit, currency and per cent agree (scale does not matter: values are unscaled). */
export function sameMeasure(a: Measure, b: Measure): boolean {
  return a.percent === b.percent && a.currency === b.currency && sameUnitWord(a.unit, b.unit);
}

/** A header's measure and what it names: "UK QSR sales (GBP bn)" → GBP, billion; name "UK QSR sales". */
export interface HeaderRead {
  measure: Measure;
  /** A rate of change ("Growth (% y/y)", "CAGR"): never summed, shared or grown again. */
  rate: boolean;
  period: Period | null;
  /** The header without its brackets and period: "E2W sales", "share", "UK sales". */
  name: string;
}

const RATE = /\b(growth|change|y\/y|yoy|y-o-y|cagr|increase|decrease|decline)\b/i;

/**
 * A per cent that declares a unit ("(%)", "(% y/y)", "(2024–30, %)", "Share, per cent"), never one written onto a number
 * ("LCP Delta (+10%/yr)", "(4.8% CAGR)", "50 per cent uptake"): that is a figure in the label. A "%" after a space is
 * declared ("Share (FY25 %)", "2025 %"), and the cells under it are not per cents
 * (18 Nov curation: "3.19m" under "(+10%/yr)" was read as 3.19 million per cent).
 */
export const PERCENT_DECLARED = /(?<![\d.])%|(?<![\d.]\s?)(?:\bper ?cent\b|\bprozent\b)/i;
const PERCENT_DECLARED_ALL = new RegExp(PERCENT_DECLARED.source, "gi");

export function readHeader(header: string): HeaderRead {
  const measure: Measure = { ...NO_MEASURE };
  const brackets = [...header.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.trim());
  for (const inner of brackets) {
    let rest = inner;
    if (PERCENT_DECLARED.test(rest)) {
      measure.percent = true;
      rest = rest.replace(PERCENT_DECLARED_ALL, " ");
    }
    const cur = CURRENCY_IN_BRACKETS.exec(rest);
    if (cur) {
      measure.currency = CURRENCY_ISO[cur[1]!.toLowerCase()] ?? null;
      rest = rest.replace(cur[0], " ");
    }
    for (const s of SCALE_WORDS) {
      // A scale word may be plural ("(millions)", "(thousands of units)"); a letter or abbreviation may not ("(ms)").
      const re = new RegExp(`(^|\\s)${s.word}${s.glued ? "" : "s?"}(?=\\s|$)`, "i");
      if (re.test(rest)) {
        measure.scale = s.scale;
        rest = rest.replace(re, " ");
        break;
      }
    }
    // "(in millions)", "(thousands of units)": the linking word is not what is counted.
    rest = rest
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^(?:in|of)(?:\s+|$)/i, "")
      .trim();
    // What is left names the unit ("units", "lakh units" → "units"), unless it qualifies a per cent
    // ("% of two-wheeler sales") or a rate ("% y/y").
    // A unit the table knows names it too, digits and marks and all ("(m²)", "(MtCO2e)", "(°C)").
    if (!measure.percent && (/^[a-z][a-z-]*(?: [a-z][a-z-]*)?$/i.test(rest) || measureUnit(rest)))
      measure.unit = rest;
  }
  const period = readHeaderPeriod(header);
  let name = header.replace(/\([^)]*\)/g, " ");
  const found = period ? findPeriod(name) : null;
  if (found) name = name.slice(0, found.start) + " " + name.slice(found.end);
  name = name
    .replace(/\s*,\s*$/, "")
    .replace(/^\s*,\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  return { measure, rate: RATE.test(header), period, name };
}

/* ── Cells ─────────────────────────────────────────────────────────── */

export type CellRead =
  | {
      kind: "number";
      /** The figure as written, without a note or second spelling: "£23.7bn", "11,49,307". */
      written: string;
      /** Unscaled: 1453953 for "14,53,953"; 23.7e9 for "£23.7bn"; 29.76 for "29.76%". */
      value: number;
      /** Decimals as written ("29.76%" → 2). */
      decimals: number;
      measure: Measure;
      /** Written with Indian digit grouping ("14,53,953") or a lakh/crore scale. */
      indian: boolean;
      /** Words in brackets after the figure ("takeaway & fast-food restaurants"), or a second
       *  spelling of the same figure ("also 1.149 million"). */
      note: string | null;
    }
  | { kind: "empty" }
  | { kind: "text"; reason: string };

/** Cells that say there is no value: "", "—", "n/a", "Not given (in GBP)" … */
const EMPTY =
  /^(?:|[—–-]+|n\/?a|nil data|\.\.|not (?:given|available|stated|disclosed|found|reported)\b.*)$/i;

// A figure: Indian grouping (12,03,223), international (1,203,223, or 1 203 223 with a no-break, narrow or thin space)
// or plain (1203223.5).
const NUMERAL = /^(\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:[,\u00a0\u202f\u2009]\d{3})+|\d+)(\.\d+)?/;

interface Figure {
  written: string;
  value: number;
  decimals: number;
  measure: Measure;
  indian: boolean;
  unitWord: string | null;
  note: string | null;
}

/** One figure filling the whole of `text`, or the reason it is not one. */
function readFigure(text: string): Figure | string {
  let t = text.trim();
  let note: string | null = null;
  let written = t;
  const bracket = /\s*\(([^()]*)\)$/.exec(t);
  if (bracket && bracket.index > 0) {
    if (/\d/.test(bracket[1]!)) return "a note in brackets holds a figure";
    note = bracket[1]!.trim();
    t = t.slice(0, bracket.index).trim();
    written = t;
  }
  if (/^(~|≈|c\.|ca\.|about|around|approx|over|under|nearly|almost|up to|>|<|≥|≤)/i.test(t))
    return "an approximate figure";
  let sign = 1;
  const signOf = () => {
    const m = /^([-−+])\s?/.exec(t);
    if (m) {
      if (m[1] !== "+") sign = -1;
      t = t.slice(m[0].length);
    }
  };
  signOf();
  const measure: Measure = { ...NO_MEASURE };
  const cur = CURRENCY_PREFIX.exec(t);
  if (cur) {
    measure.currency = CURRENCY_ISO[cur[1]!.toLowerCase()] ?? null;
    t = t.slice(cur[0].length);
    if (sign === 1) signOf();
  }
  const num = NUMERAL.exec(t);
  if (!num) return "no figure";
  const indian = /^\d{1,2}(?:,\d{2})+,\d{3}$/.test(num[1]!);
  const digits = num[1]!.replace(/[,\u00a0\u202f\u2009]/g, "");
  const decimals = num[2] ? num[2].length - 1 : 0;
  let value = Number(digits + (num[2] ?? ""));
  t = t.slice(num[0].length);
  for (const s of SCALE_WORDS) {
    const re = new RegExp(`^${s.glued ? "\\s?" : "\\s"}${s.word}(?![a-z])`, "i");
    const m = re.exec(t);
    if (!m) continue;
    // A single letter only when glued to the digits ("12m", not "12 m", which is metres).
    if (s.word.length === 1 && /^\s/.test(m[0])) continue;
    measure.scale = s.scale;
    value *= SCALE_FACTOR[s.scale];
    t = t.slice(m[0].length);
    break;
  }
  const pct = /^\s?(%|per ?cent\b|prozent\b)/i.exec(t);
  if (pct) {
    measure.percent = true;
    t = t.slice(pct[0].length);
  }
  let unitWord: string | null = null;
  const unit = /^\s+([a-z][a-z-]*(?: [a-z][a-z-]*)?)$/i.exec(t);
  if (unit) {
    unitWord = unit[1]!;
    t = "";
  } else if (t.trim() && measureUnit(t.trim())) {
    // A unit the table knows, digits and marks and all, spaced or glued ("12 m²", "4.1 MtCO2e", "21 °C", "890GW").
    unitWord = t.trim();
    t = "";
  }
  if (t.trim()) return `words after the figure ("${t.trim()}")`;
  if (measure.percent && (measure.currency || measure.scale))
    return "a per cent with a currency or scale";
  return {
    written,
    value: sign * value,
    decimals,
    measure,
    indian:
      indian ||
      measure.scale === "lakh" ||
      measure.scale === "crore" ||
      measure.scale === "lakh crore",
    unitWord,
    note,
  };
}

/**
 * The cell's number with its column's measure applied. A cell's own currency, per cent or scale
 * wins over none in the header, never over a different one (that cell stays text).
 */
export function readCell(text: string, column: HeaderRead): CellRead {
  // "78 259" is one number (figures/spaced.ts), as in prose.
  const t = joinSpacedGroups(text.replace(/\*\*|__/g, "")).trim();
  if (EMPTY.test(t)) return { kind: "empty" };
  // Two spellings of one figure ("11,49,307 / 1.149 million"): a number only when they agree.
  const parts = t.split(/\s+\/\s+/);
  if (parts.length > 2) return { kind: "text", reason: "more than two figures" };
  const figs = parts.map(readFigure);
  const bad = figs.find((f): f is string => typeof f === "string");
  if (bad) return { kind: "text", reason: bad };
  const [a, b] = figs as Figure[];
  if (b) {
    const agree =
      a!.measure.percent === b.measure.percent &&
      Math.abs(a!.value - b.value) <= 0.005 * Math.max(Math.abs(a!.value), Math.abs(b.value));
    if (!agree) return { kind: "text", reason: "two figures that disagree" };
  }
  const f = a!;
  const col = column.measure;
  if (f.measure.currency && col.currency && f.measure.currency !== col.currency)
    return { kind: "text", reason: `${f.measure.currency} in a ${col.currency} column` };
  if (f.measure.percent !== col.percent && (col.percent ? f.measure.currency : col.currency))
    return { kind: "text", reason: "a per cent and money in one place" };
  if (f.measure.currency && !col.currency && col.unit)
    return { kind: "text", reason: `money in a "${col.unit}" column` };
  if (f.measure.scale && col.scale && f.measure.scale !== col.scale)
    return { kind: "text", reason: `${f.measure.scale} in a ${col.scale} column` };
  if (f.unitWord && col.unit && !sameUnitWord(f.unitWord, col.unit))
    return { kind: "text", reason: `"${f.unitWord}" in a "${col.unit}" column` };
  // No scale of its own: the column's ("(lakh units)" with "12.0" is 12 lakh).
  const colScale = !f.measure.scale && col.scale && !f.measure.percent ? col.scale : null;
  const measure: Measure = {
    unit: f.unitWord ?? col.unit,
    currency: f.measure.currency ?? col.currency,
    percent: f.measure.percent || col.percent,
    scale: f.measure.scale ?? colScale,
  };
  return {
    kind: "number",
    written: f.written,
    value: colScale ? f.value * SCALE_FACTOR[colScale] : f.value,
    decimals: f.decimals,
    measure,
    indian: f.indian || colScale === "lakh" || colScale === "crore" || colScale === "lakh crore",
    note: b ? `also written as ${parts[1]!.trim()}` : f.note,
  };
}
