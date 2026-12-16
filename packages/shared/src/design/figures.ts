/**
 * Figures typed as text (check V3). Pure.
 *
 * With the number tokens blanked out, any figure left in a storyboard's words was typed by the
 * model, and code refuses it. Years and period codes are words, not figures: the same skips the
 * API's extractor makes (apps/api/src/probe0/numbers.ts — bare years 1990–2035, quarter and half
 * codes; lang.ts — fiscal-year codes and "2024-25" spans), ported here because that extractor
 * lives in the API. A digit inside a name is part of the name, not a figure: "E2W", "5G",
 * "B2B", "COVID-19" (a letter glued to it, other than a scale or unit such as "3.5bn"). Every
 * other standalone number is a figure ("12%", "3.5bn"), and so is a proportion written as a count
 * in words ("six of eleven"). Two more are words, because they name what is measured and are not
 * a finding's figure: a rank ("Top 10 suppliers") and the base of a rate ("EUR per 1000 boxes").
 */

import { namedAt } from "../figures/read.js";
import { maskTokens } from "./numbers.js";

/** A month as a date writes it, with a capital: "Nov", "November", "Sept" ("may" the verb is not one). */
const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
/** A day of a month: 1 to 31, with an optional "st", "nd", "rd" or "th"; never a decimal or a longer number. */
const DAY = "(?:3[01]|[12]\\d|0?[1-9])(?:st|nd|rd|th)?(?![\\d]|[.,]\\d)";
/** What may not follow a date: a unit or a scale ("Apr 2 million" is a figure). */
const NO_UNIT =
  "(?!\\s?(?:%|per\\s?cent|pp\\b|bps?\\b|bn\\b|mn\\b|m\\b|k\\b|x\\b|million|billion|trillion|crore|lakh|thousand))";

/** Spans that are words: quarter/half codes, FY/CY codes, years (with an F/E forecast mark), year spans, decades. */
const WORD_SPANS: RegExp[] = [
  // Q3, Q3 2025, Q3'25, Q2-25, 3Q26, H1
  /\b(?:[1-4]Q\d{2}|Q[1-4](?:\s?['’-]\s?\d{2}(?!\d))?|H[12])\b/gi,
  // FY25, FY2025, FY 2024-25, FY24-25, CY2024, FY25E
  /\b(?:FY|CY)\s?'?(?:\d{4}|\d{2})(?:\s?[-–/]\s?(?:\d{4}|\d{2}))?[EF]?\b/gi,
  // 2024-25, 2021–2027, 2026–31 (a year, a dash, a year or its last two digits)
  /\b(?:19[9]\d|20[0-3]\d)\s?[-–/]\s?(?:(?:19|20)\d{2}|\d{2})(?![\d%])[EF]?\b/g,
  // the 2020s
  /\b(?:19|20)\d0s\b/g,
  // a bare year, with an optional forecast mark (2030F)
  /\b(?:199\d|20[0-2]\d|203[0-5])[EF]?\b/g,
  // a day of a month: Nov 4, Apr 9-13, December 11th, 4 Nov, 30th October (never a figure with a unit: "Nov 4%")
  new RegExp(
    `\\b(?:${MONTH}\\.?\\s+${DAY}(?:\\s?[-–]\\s?${DAY})?|${DAY}(?:\\s?[-–]\\s?${DAY})?\\s+${MONTH}\\b)${NO_UNIT}`,
    "g"
  ),
  // a rank: Top 10, top 3
  /\btop\s+\d{1,3}\b/gi,
  // the base of a rate: per 1000 boxes, per 100,000 people
  /\bper\s+\d[\d,]*\b/gi,
];

const FIGURE = /\d(?:[\d,.]*\d)?/g;
/** Letters glued after a number that make it a figure, not a name ("3.5bn", "40k", "2x", "12pp"). */
const SCALE_SUFFIX = /^(?:k|m|mn|bn|b|tn|x|pp|bps|cr)$/i;
/** A currency code glued before a number ("USD12"). */
const CURRENCY_BEFORE = /(?:^|[^A-Za-z])(?:USD|US|EUR|GBP|INR|Rs)\s?$/i;

/** A number glued to letters is part of a name: "E2W", "5G", "B2B", "COVID-19". */
function inName(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 8), start);
  if (/[A-Za-z]-?$/.test(before) && !CURRENCY_BEFORE.test(before)) return true;
  const suffix = /^[A-Za-z]+/.exec(text.slice(end))?.[0];
  return !!suffix && !SCALE_SUFFIX.test(suffix);
}
/** A year followed by a unit is a figure after all ("2030 units", "2024%"). */
const UNIT_AFTER = /^\s?(?:%|€|\$|£|kt|mt|bn|pp|usd|eur|gbp|units?\b)/i;

const WORD_NUMBER =
  "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred";
/** A proportion written as a count in words: "six of eleven", "one in five". A count that names a
 *  measure ("the top five firms") is a label, not one of these. Fractions ("two thirds") are left
 *  to the skills: the design lab's own library sample writes one. */
const WORD_FIGURES: RegExp[] = [
  new RegExp(`\\b(?:${WORD_NUMBER})\\s+(?:of|in|out of)\\s+(?:${WORD_NUMBER})\\b`, "gi"),
];

/** A unit or scale right after a number: then it is a figure, whatever name it follows ("S&P 500 million"). */
const UNIT_NEXT =
  /^\s?(?:%|per\s?cent|(?:pp|bps?|bn|mn|m|k|x|million|billion|trillion|crore|lakh|thousand)\b)/i;

/**
 * The figures typed into `text` outside its number tokens, as written. `names` are the names with a number in them that
 * the slide's own material uses as labels (figures/read.ts labelNames: "S&P 500"): such a number is part of the name.
 */
export function strayFigures(text: string, names: readonly string[] = []): string[] {
  const masked = maskTokens(text);
  const worded = WORD_FIGURES.flatMap((re) => [...masked.matchAll(re)].map((m) => m[0]));
  const words: [number, number][] = [];
  for (const re of WORD_SPANS)
    for (const m of masked.matchAll(re)) {
      const end = m.index! + m[0].length;
      if (UNIT_AFTER.test(masked.slice(end, end + 6))) continue;
      words.push([m.index!, end]);
    }
  const out: string[] = [];
  for (const m of masked.matchAll(FIGURE)) {
    const s = m.index!;
    const e = s + m[0].length;
    if (words.some(([a, b]) => s >= a && e <= b)) continue;
    if (inName(masked, s, e)) continue;
    if (
      names.length &&
      /^\d+$/.test(m[0]) &&
      !UNIT_NEXT.test(masked.slice(e)) &&
      namedAt(masked, s, m[0], names)
    )
      continue;
    // Take in a sign, currency or per cent beside it, so the reason quotes the figure as typed.
    const before = /[-−+$£€₹]?$/.exec(masked.slice(Math.max(0, s - 1), s))?.[0] ?? "";
    const after = /^(?:\s?%|\s?(?:bn|m|k|pp|x)\b)?/.exec(masked.slice(e))?.[0] ?? "";
    out.push(`${before}${m[0]}${after}`.trim());
  }
  return [...worded, ...out];
}
