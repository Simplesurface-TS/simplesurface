// Free-form grader: what the words around a number say about it -- its scale word (million, lakh,
// crore), per cent sign, currency, unit word -- and which period sits nearest it. Shared by
// extract.ts (the section's own sentence) and reread.ts (the cited page's sentence), so both sides
// read a figure the same way. Scale factors come from the en-in language pack (probe0/lang.ts);
// fiscal-year and quarter spellings from the same pack (lang.ts fiscalYearLabel, bind.ts
// normalizeQuarter) -- nothing here re-invents them.
import { normalizeQuarter } from "../probe0/bind.js";
import { EN, EN_IN, fiscalYearLabel } from "../probe0/lang.js";

export type Quantity = {
  /** The scale word as written ("lakh", "million", "bn", "cr"), when there is one. */
  scaleWord?: string;
  /** Its factor (lakh 1e5, crore 1e7, million 1e6); 1 with no scale word. */
  factor: number;
  /** "%" for a per cent, "pp" for percentage points, "bps" for basis points. */
  percent?: "%" | "pp" | "bps";
  /** ISO code: INR, USD, EUR, GBP. */
  currency?: string;
  /** A unit word right after the figure ("units", "kWh", "stations"), for display. */
  unitWord?: string;
  /** Where the figure as written starts and ends (currency sign to scale word or % sign). */
  start: number;
  end: number;
};

// Longest spelling first so "lakh crore" wins over "lakh", "million" over "m".
const SCALE_WORDS: [string, number][] = Object.entries({
  ...EN_IN.scale,
  mln: 1e6,
  trillion: 1e12,
  tn: 1e12,
  thousands: 1e3,
  millions: 1e6,
  billions: 1e9,
})
  .filter(([w]) => w.length > 1)
  .sort((a, b) => b[0].length - a[0].length);
// Glued single-letter scales ("12m", "3.5bn", "40k", "12L") -- never after a space ("12 m" is metres).
const GLUED_SCALE: Record<string, number> = {
  k: 1e3,
  K: 1e3,
  m: 1e6,
  M: 1e6,
  b: 1e9,
  B: 1e9,
  L: 1e5,
};

const CURRENCY_BEFORE = /(₹|\bRs\.?|\bINR|\bUS\$|\bUSD|\$|€|\bEUR|£|\bGBP)[\s\u00a0]?(?:[-+])?$/i;
const CURRENCY_AFTER = /^[\s\u00a0]+(rupees|INR|US dollars|USD|dollars|euros?|EUR|pounds|GBP)\b/i;
const CURRENCY_CODE: Record<string, string> = {
  "₹": "INR",
  rs: "INR",
  "rs.": "INR",
  inr: "INR",
  rupees: "INR",
  us$: "USD",
  usd: "USD",
  $: "USD",
  dollars: "USD",
  "us dollars": "USD",
  "€": "EUR",
  eur: "EUR",
  euro: "EUR",
  euros: "EUR",
  "£": "GBP",
  gbp: "GBP",
  pounds: "GBP",
};
const PERCENT_AFTER =
  /^[\s\u00a0]?(%|per[\s-]?cent\b|percent\b|pc\b)|^[\s\u00a0]?(percentage points?\b|pp\b|ppts?\b)|^[\s\u00a0]?(basis points?\b|bps\b)/i;
const UNIT_AFTER =
  /^[\s\u00a0]+(units?|vehicles?|e-?2Ws?|E2Ws?|EVs?|electric two-wheelers|two-wheelers|scooters?|motorcycles?|kWh|kW|MWh|MW|GWh|GW|km|kms|kg|tonnes?|stations|charging stations|chargers|charging points|outlets|dealerships?|showrooms?|models|OEMs|companies|players|jobs|registrations)\b/;

/** Reads the figure whose numeral is `text[coreStart, coreEnd)`: scale, per cent, currency, unit. */
export function readQuantity(text: string, coreStart: number, coreEnd: number): Quantity {
  const q: Quantity = { factor: 1, start: coreStart, end: coreEnd };
  let at = coreEnd;
  const glued = /^([kKmMbBL])(?![A-Za-z])/.exec(text.slice(at));
  if (glued) {
    q.scaleWord = glued[1]!;
    q.factor = GLUED_SCALE[glued[1]!]!;
    at += 1;
  } else {
    const after = text.slice(at, at + 20);
    // "Rs 11,500-crore" writes the scale word hyphenated.
    const lead = /^[\s\u00a0-]?/.exec(after)![0].length;
    for (const [word, factor] of SCALE_WORDS) {
      const piece = after.slice(lead, lead + word.length);
      const next = after[lead + word.length] ?? "";
      if (piece.toLowerCase() === word.toLowerCase() && !/[A-Za-z]/.test(next)) {
        q.scaleWord = piece;
        q.factor = factor;
        at += lead + word.length;
        break;
      }
    }
  }
  const pct = PERCENT_AFTER.exec(text.slice(at));
  if (pct) {
    q.percent = pct[1] ? "%" : pct[2] ? "pp" : "bps";
    at += pct[0].length;
  }
  const curAfter = CURRENCY_AFTER.exec(text.slice(at));
  if (curAfter) {
    q.currency = CURRENCY_CODE[curAfter[1]!.toLowerCase()];
    at += curAfter[0].length;
  }
  q.end = at;
  const curBefore = CURRENCY_BEFORE.exec(text.slice(Math.max(0, coreStart - 8), coreStart));
  if (curBefore) {
    q.currency = CURRENCY_CODE[curBefore[1]!.toLowerCase()] ?? q.currency;
    q.start = coreStart - curBefore[0].length;
  }
  const unit = UNIT_AFTER.exec(text.slice(at));
  if (unit) q.unitWord = unit[1]!;
  return q;
}

/** Scale, per cent or currency named in a table header, caption or row label ("Sales (lakh
 *  units)", "Share (%)", "Outlay (₹ crore)") -- for a table cell that states none of its own. */
function quantityFromLabel(label: string | undefined): Partial<Quantity> {
  if (!label) return {};
  const out: Partial<Quantity> = {};
  if (/%|\bper[\s-]?cent\b|\bpercent\b|\bshare\b/i.test(label)) out.percent = "%";
  for (const [word, factor] of SCALE_WORDS) {
    if (new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`, "i").test(label)) {
      out.scaleWord = word;
      out.factor = factor;
      break;
    }
  }
  const cur =
    /(₹|\bRs\.?|\bINR\b|\bUS\$|\bUSD\b|\$|€|\bEUR\b|£|\bGBP\b|\brupees\b|\bdollars\b)/i.exec(label);
  if (cur) out.currency = CURRENCY_CODE[cur[1]!.toLowerCase()];
  return out;
}

/** A table cell with no scale, per cent or currency of its own takes the nearest label's that
 *  names one, in the order given (column header, row label, caption). Mutates `q`. */
export function applyLabelHints(q: Quantity, labels: (string | undefined)[]): void {
  let decided = q.factor !== 1 || !!q.percent;
  for (const label of labels) {
    const hint = quantityFromLabel(label);
    if (!q.currency && hint.currency) q.currency = hint.currency;
    if (decided) continue;
    // "Sales (units)", "Number of stations": a label that names plain units decides it too.
    if (
      !hint.percent &&
      !hint.factor &&
      label &&
      /\b(?:units|number|count|nos?\.?)\b/i.test(label)
    ) {
      decided = true;
      continue;
    }
    decided = !!(hint.percent || hint.factor);
    if (hint.percent) q.percent = hint.percent;
    else if (hint.factor) {
      q.factor = hint.factor;
      q.scaleWord = hint.scaleWord;
    }
  }
}

/** "comparable": a calendar year, an Indian fiscal year or a quarter -- what the grader compares.
 *  "other": a date, a month, a part of a fiscal year, a span of years -- claimed (so the year inside
 *  "31 March 2026" is not read as the calendar year 2026) but never compared. */
type PeriodMark = { label: string; start: number; end: number; comparable: boolean };

const MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";
const ORD = String.raw`(?:\s?(?:st|nd|rd|th))?`;
const DATE = new RegExp(
  String.raw`\b\d{1,2}${ORD}\s+(?:of\s+)?(?:${MONTHS})\.?,?\s+(?:19|20)\d{2}\b|\b(?:${MONTHS})\.?\s+\d{1,2}${ORD},?\s+(?:19|20)\d{2}\b`,
  "g"
);
const MONTH_YEAR = new RegExp(String.raw`\b(?:${MONTHS})\.?,?\s+(?:19|20)\d{2}\b`, "g");
const PART_FY = /(?:Q[1-4]|H[12]|[1-9]M)\s?FY\s?\d{2,4}\b|\bFYTD\b/gi;

/** Every period in `text`, one spelling each: an Indian fiscal year ("FY25", "2024-25", "fiscal
 *  2025") -> "FY2025"; a quarter -> "Q3 2025"; a calendar year ("2024", "CY2024") -> "2024". */
function periodsIn(text: string): PeriodMark[] {
  const out: PeriodMark[] = [];
  const taken = (s: number, e: number) => out.some((p) => s < p.end && e > p.start);
  const add = (label: string, start: number, end: number, comparable: boolean) => {
    if (!taken(start, end)) out.push({ label, start, end, comparable });
  };
  const each = (re: RegExp, f: (m: RegExpMatchArray) => void) => {
    for (const m of text.matchAll(re)) f(m);
  };
  each(DATE, (m) => add(m[0], m.index!, m.index! + m[0].length, false));
  each(MONTH_YEAR, (m) => add(m[0], m.index!, m.index! + m[0].length, false));
  each(PART_FY, (m) => add(m[0], m.index!, m.index! + m[0].length, false));
  each(new RegExp(EN.quarter.source, "gi"), (m) =>
    add(normalizeQuarter(m[0]), m.index!, m.index! + m[0].length, true)
  );
  each(new RegExp(EN_IN.fiscalYear!.pattern.source, "gi"), (m) => {
    const label = fiscalYearLabel(m[0]);
    add(label ?? m[0], m.index!, m.index! + m[0].length, !!label);
  });
  each(/(?<![\d.,])(?:CY\s?)?((?:19|20)\d{2})(?![\d%])/g, (m) => {
    const year = Number(m[1]);
    if (year >= 1990 && year <= 2040) add(m[1]!, m.index!, m.index! + m[0].length, true);
  });
  return out.sort((a, b) => a.start - b.start);
}

/** The comparable period nearest a figure in `text` (by character distance). A period right after
 *  the figure and joined to it by "in", "for" or "during" ("6.5% in FY2026") counts as nearer than
 *  one the same distance before it ("... 6.1% in FY2025 to 6.5% in FY2026"). */
export function periodNear(text: string, start: number, end: number): string | undefined {
  let best: { label: string; d: number } | undefined;
  for (const p of periodsIn(text)) {
    if (!p.comparable || (p.start < end && p.end > start)) continue; // the number itself
    let d = p.end <= start ? start - p.end : p.start - end;
    if (
      p.start >= end &&
      /^[^,.;]{0,24}\b(?:in|for|during)\s+(?:the\s+)?$/i.test(text.slice(end, p.start))
    )
      d /= 4;
    if (!best || d < best.d) best = { label: p.label, d };
  }
  return best?.label;
}

/** A month's own day ("31 March", "March 31") -- a date, not a figure. */
export function isDayOfMonth(text: string, start: number, end: number): boolean {
  if (!/^\d{1,2}$/.test(text.slice(start, end)) || Number(text.slice(start, end)) > 31)
    return false;
  return (
    new RegExp(`^\\s?(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\b`).test(text.slice(end)) ||
    new RegExp(`\\b(?:${MONTHS})\\.?\\s+$`).test(text.slice(Math.max(0, start - 12), start))
  );
}
