// P4 numbers (PROBE-0-BRIEF-2026-09-24.md §7 "P4. Cut, mark, bind", §12 step 5).
//
// Every number becomes a candidate with offsets, except years (1990-2035, no unit), quarter/
// half tokens (Q3, 3Q26, H1), and footnote superscripts (which \d never matches, so they simply
// fall outside every match here -- nothing to strip). Follows moe-next/cite.ts:110-111's
// year/quarter skip rule in spirit (a fresh implementation: that function is not exported, and
// probe-0's own range is the brief's 1990-2035, not cite.ts's broader 1900-2099).
//
// Binding (unit, currency, scale word, period, region, ...) is bind.ts's job (step 6, §8); this
// file only produces the raw value, its sign, its qualifier and whether it is ambiguousNumber.
//
// Scope note on `raw` (§6's Candidate.raw comment example is "more than 42.1 million tonnes"):
// this file's raw is the qualifier phrase plus the signed number ("more than 42.1"), not the
// trailing unit words. Grabbing "million tonnes" here would mean guessing at unit text with no
// registry lookup, duplicating (and likely disagreeing with) bind.ts's own unit binding, which
// already scans the surrounding text against the registry's known unit words. check.ts (step 6,
// P6) builds the full "as the source states it" citation text from this raw plus the unit token
// bind.ts actually bound -- one source of truth for what the unit is, not two.

import { EN_ONLY, type LangPack } from "./lang.js";

export type Qualifier = "none" | "approx" | "lower" | "upper" | "estimate";

// A scanned table prints zeros as the letter O ("2O19", "8 4OO", "3O O91": Leem's
// CHIFFRE D'AFFAIRES table, 2026-09-25 section B run). A run of digits and O's with no letter
// either side is a number when it has two digits, or is three characters long ("4OO", "2OOO"), or
// sits one space from another such run ("3O O91"); every O in it is a 0. Letters beside it keep
// it a word ("CO2", "OECD"); a lone "O", or an "O2" with no number one space away, stays as written.
const OCR_RUN = /(?<![\p{L}\d])[\dO]*\d[\dO]*(?![\p{L}\d])/gu;
/** The text with OCR's letter-O zeros read as 0 -- same length, so every offset still holds. */
export function fixOcrZeros(text: string): string {
  if (!/\dO|O\d/.test(text)) return text;
  return text.replace(OCR_RUN, (run, at: number) => {
    if (!run.includes("O")) return run;
    const digits = run.replace(/O/g, "").length;
    const neighbour =
      /[\dO]*\d[\dO]*[ \u00a0]$/.test(text.slice(Math.max(0, at - 12), at)) ||
      /^[ \u00a0][\dO]*\d/.test(text.slice(at + run.length, at + run.length + 12));
    return digits >= 2 || run.length >= 3 || neighbour ? run.replace(/O/g, "0") : run;
  });
}
export type DecimalConvention = "dot-decimal" | "comma-decimal" | "unknown";

export type NumberCandidateDraft = {
  raw: string; // the qualifier phrase (if any) plus the signed number, e.g. "more than 42.1", "(12.3)"
  value: number;
  start: number;
  end: number;
  qualifier: Qualifier;
  ambiguousNumber: boolean;
};

const YEAR_RE = /^(19[9]\d|20[0-2]\d|203[0-5])$/;
// Whole-token quarter/half markers: "Q3", "3Q26", "H1" (§7 P4's own three examples), plus the
// short-year quarter forms "Q2-25" and "Q3'25" -- otherwise "-25"/"25" became candidates.
const QUARTER_HALF_RE = /\b(?:[1-4]Q\d{2}|Q[1-4](?:\s?[-‐-–'’]\s?\d{2}(?!\d))?|H[12])\b/gi;

// A "core" numeric span: either a grouped form (an initial 1-3 digit group followed by one or
// more separator+3-digit groups, each separator one of , . or a space/nbsp) or a plain number
// (digits with at most one decimal separator). Tried in this order so "1,234.567" is not cut
// short at "1,234".
// Thousands may also be grouped with a thin space (U+2009) or a narrow no-break space (U+202F),
// French typography's "1 234,5" (2026-09-25, shared language layer).
// Indian digit grouping (2026-09-25, section C): "10,00,000" and "9,48,561" -- one or two digits,
// then two-digit groups, then the last three digits, all by commas -- is tried first. No other
// convention writes a two-digit group, so it never shadows a Western or French number; before, it
// read as "10,00" and "000".
const SPACE_SEPS = [" ", "\u00A0", "\u2009", "\u202F"];
const CORE_RE =
  /\d{1,2}(?:,\d{2})+,\d{3}(?!\d)(?:\.\d+)?|\d{1,3}(?:[,. \u00A0\u2009\u202F]\d{3}(?!\d))+(?:[,.]\d+)?|\d+(?:[,.]\d+)?/g;

const QUALIFIER_WINDOW = 24; // characters looked back from the candidate's start

/** The qualifier immediately before `start` (within a short lookback window), and how many
 *  characters of that window it consumed -- so the caller can fold "more than " into `raw`
 *  (§6 Candidate.raw's own example: "more than 42.1 million tonnes"). */
function qualifierBefore(
  text: string,
  start: number,
  packs: readonly LangPack[]
): { qualifier: Qualifier; consumedChars: number } {
  const windowStart = Math.max(0, start - QUALIFIER_WINDOW);
  const window = text.slice(windowStart, start);
  for (const pack of packs) {
    for (const [re, q] of pack.qualifiers) {
      const m = re.exec(window);
      if (m) return { qualifier: q, consumedChars: window.length - m.index };
    }
  }
  return { qualifier: "none", consumedChars: 0 };
}

/** Splits a numeric span like "1,234.567" or "1.234" into {parts, seps}: parts=["1","234","567"],
 *  seps=[",","."] (one fewer separator than parts). A plain "42.1" gives parts=["42","1"],
 *  seps=["."]. */
function splitNumeric(core: string): { parts: string[]; seps: string[] } {
  const parts: string[] = [];
  const seps: string[] = [];
  let cur = "";
  for (const ch of core) {
    if (ch === "," || ch === "." || SPACE_SEPS.includes(ch)) {
      parts.push(cur);
      seps.push(ch);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return { parts, seps };
}

/** Resolves a split numeric span to a value, given the page's decimal convention. The only
 *  genuinely ambiguous shape is exactly one separator with a 3-digit final part and that
 *  separator being a comma or dot (§7: "a form like '1.234' or '1,234' ... is ambiguousNumber");
 *  a space/nbsp separator is always a thousands grouping (no convention writes decimals with a
 *  space), and 2+ separators, or a final part that is not 3 digits, are never ambiguous. */
function resolveNumeric(
  parts: string[],
  seps: string[],
  convention: DecimalConvention
): { value: number; ambiguousNumber: boolean } {
  if (seps.length === 0) return { value: Number(parts[0]), ambiguousNumber: false };

  const lastSep = seps[seps.length - 1]!;
  const lastPart = parts[parts.length - 1]!;
  const isSpace = (s: string) => SPACE_SEPS.includes(s);
  const asThousands = () => ({ value: Number(parts.join("")), ambiguousNumber: false });
  const asDecimal = () => ({
    value: Number(`${parts.slice(0, -1).join("")}.${lastPart}`),
    ambiguousNumber: false,
  });

  // A space/nbsp separator is always a thousands grouping -- no convention writes a decimal
  // with a space ("1 234" has no fractional part at all).
  if (isSpace(lastSep)) return asThousands();
  // A final part that is not exactly 3 digits unambiguously ends the number as a decimal (a
  // real thousands group is always exactly 3 digits): "1.5", "12.34".
  if (lastPart.length !== 3) return asDecimal();

  const priorSeps = seps.slice(0, -1);
  if (seps.length >= 2) {
    // A repeated separator, all the same character as the last one (space counts as "the
    // same" here too, e.g. "1 234 567"), is unambiguously all thousands grouping: a decimal
    // separator never repeats ("12,345,678"). A DIFFERENT earlier separator means the group
    // and the decimal use different symbols, as real formatted numbers do -- the last one is
    // the decimal ("1,234.567": groups by ",", decimal is the distinct ".").
    if (priorSeps.every((s) => s === lastSep)) return asThousands();
    return asDecimal();
  }

  // Exactly one separator, exactly 3 digits after it: genuinely ambiguous without a known page
  // convention (§7 P4: "a form like '1.234' or '1,234' ... is ambiguousNumber").
  if (convention === "unknown") {
    // Best-guess default (thousands), flagged ambiguous so bind.ts/check.ts (§8:
    // "ambiguousNumber -> not accepted") can refuse it rather than silently trusting a guess.
    return { value: Number(parts.join("")), ambiguousNumber: true };
  }
  const sepMeansThousands = convention === "dot-decimal" ? lastSep === "," : lastSep === ".";
  return sepMeansThousands ? asThousands() : asDecimal();
}

/** Spans of the page text that are quarter/half tokens or bare years-with-no-unit: a numeric
 *  match overlapping one of these is not a candidate at all. */
function excludedSpans(text: string, packs: readonly LangPack[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const m of text.matchAll(QUARTER_HALF_RE)) spans.push([m.index!, m.index! + m[0].length]);
  for (const pack of packs)
    if (pack.skipTokens)
      for (const m of text.matchAll(pack.skipTokens))
        spans.push([m.index!, m.index! + m[0].length]);
  return spans;
}

function overlaps(a: [number, number], start: number, end: number): boolean {
  return start < a[1] && end > a[0];
}

/** A unit/currency word or symbol immediately after a bare integer means it is not "a year with
 *  no unit". Matches a short, specific allowlist (a % sign, a currency symbol/code, or a known
 *  short unit abbreviation) rather than "any following word that is not a stopword" -- ordinary
 *  prose after a year ("in 2024 across the region") is full of words no fixed stopword list
 *  could ever fully enumerate, and would otherwise be misread as a unit. */
function hasUnitAfter(text: string, end: number): boolean {
  const after = text.slice(end, end + 6);
  return /^\s?(?:%|€|\$|£|kt|Mt|bn|pp|USD|EUR|GBP)\b/.test(after);
}

/** Fix 2 (CTPO 2026-09-25): the minus glued to a number's digits. A plain "-" always, as before. The
 *  typographic minus U+2212 ("(−8% year-on-year)", "North America −2 percent") too -- unless a
 *  number other than a year stands right before it, which makes it a range dash ("10−12%"). An en
 *  dash only as a table cell's own sign ("| –1,8 |"): in prose it is a range or a separator
 *  ("2020–2024", "10–12%", "25–30 percent", "Q2 2026 – their highest"). */
export const MINUS_SIGNS = "-\u2212\u2013";
const NUMBER_BEFORE = /(\d(?:[\d.,]*\d)?)\s*(?:%\s*)?$/;
function minusBefore(text: string, coreStart: number): boolean {
  const sign = text[coreStart - 1];
  const before = text.slice(Math.max(0, coreStart - 31), coreStart - 1);
  if (sign === "-") return true;
  if (sign === "\u2212") {
    const prev = NUMBER_BEFORE.exec(before);
    return prev === null || YEAR_RE.test(prev[1]!);
  }
  return sign === "\u2013" && /\|\s*$/.test(before);
}

/** `packs`: the registry's languages (vocab.ts packsFor) -- qualifiers and quarter/half codes are
 *  language words; English only when a caller has no registry (unit tests of the English traps). */
export function extractCandidates(
  text: string,
  convention: DecimalConvention,
  packs: readonly LangPack[] = EN_ONLY
): NumberCandidateDraft[] {
  const excluded = excludedSpans(text, packs);
  const out: NumberCandidateDraft[] = [];

  for (const m of text.matchAll(CORE_RE)) {
    const coreStart = m.index!;
    const coreEnd = coreStart + m[0].length;
    if (excluded.some((sp) => overlaps(sp, coreStart, coreEnd))) continue;

    const { parts, seps } = splitNumeric(m[0]);
    if (seps.length === 0 && YEAR_RE.test(parts[0]!) && !hasUnitAfter(text, coreEnd)) continue; // a bare year, no unit

    const { value: magnitude, ambiguousNumber } = resolveNumeric(parts, seps, convention);

    // Sign: an explicit minus right before the core (minusBefore), or accounting parens around it.
    const before1 = text.slice(Math.max(0, coreStart - 1), coreStart);
    const isParenNegative = before1 === "(" && text[coreEnd] === ")";
    const isMinusNegative = minusBefore(text, coreStart);
    const negative = isParenNegative || isMinusNegative;
    const value = negative ? -magnitude : magnitude;

    let rawStart = coreStart;
    let rawEnd = coreEnd;
    if (isParenNegative) {
      rawStart -= 1;
      rawEnd += 1;
    } else if (isMinusNegative) {
      rawStart -= 1;
    }

    const { qualifier, consumedChars } = qualifierBefore(text, rawStart, packs);
    if (consumedChars > 0) rawStart -= consumedChars;

    out.push({
      raw: text.slice(rawStart, rawEnd),
      value,
      start: rawStart,
      end: rawEnd,
      qualifier,
      ambiguousNumber,
    });
  }
  return out;
}

/** Majority vote across every number on the page that is itself unambiguous (a decisive
 *  dot-decimal or comma-decimal signal): a final part that is not 3 digits, using a dot or
 *  comma, is decisive for that convention. Ties, or no decisive numbers at all, are "unknown". */
export function detectConvention(text: string): DecimalConvention {
  let dotVotes = 0;
  let commaVotes = 0;
  for (const m of text.matchAll(CORE_RE)) {
    const { parts, seps } = splitNumeric(m[0]);
    if (seps.length === 0) continue;
    const lastSep = seps[seps.length - 1]!;
    const lastPart = parts[parts.length - 1]!;
    if (SPACE_SEPS.includes(lastSep)) continue; // never decisive (always thousands)
    if (seps.length >= 2) {
      // The same reading as resolveNumeric: a repeated separator ("12,345,678") is thousands,
      // so the decimal is the other symbol; a different earlier separator ("12,345.6", French
      // "23 412,6") makes the last one the decimal. (Before 2026-09-25 both counted as
      // "thousands", so "23 412,6" voted dot-decimal.)
      const lastIsDecimal = !seps.slice(0, -1).every((s) => s === lastSep);
      if ((lastSep === ".") === lastIsDecimal) dotVotes++;
      else commaVotes++;
      continue;
    }
    if (lastPart.length !== 3) {
      if (lastSep === ".") dotVotes++;
      else commaVotes++;
    }
  }
  if (dotVotes > commaVotes) return "dot-decimal";
  if (commaVotes > dotVotes) return "comma-decimal";
  return "unknown";
}
