/**
 * The one number reader (moved from moe-next/numbers.ts, which now re-exports this file). Numbers are read the way
 * people write them, in Indian and Western grouping alike: "11,49,307" and "1,149,307" are the same number, a thin
 * space or a no-break space may group digits, and the scale words run from
 * thousand through lakh, million, crore and billion to trillion ("Rs 2 lakh crore", "726 cr", "$2.5m"). A sign is
 * part of the number ("−5%"), percentage points are a unit ("2 pp"), a multiple is a unit ("3.5x"), and every
 * currency of the report reader's table is a currency (JPY, CNY …). The answer's claim check, the filing check, the
 * voice's figure rule and the settled-quote check all read numbers here; calculate converts between scales with the
 * same table.
 */

import { CURRENCY_ISO, CURRENCY_MARKS } from "../report-numbers/read.js";
import type { Qualifier, ReadFigure } from "./types.js";
import { joinSpacedGroups } from "./spaced.js";
import { continentalAsEnglish, numberStyleOf } from "./continental.js";
import {
  NUMBER_STYLES_DEFAULT,
  numberStyles,
  type NumberStyle,
  type NumberStyles,
} from "./styles.js";

export type { Qualifier, ReadFigure } from "./types.js";
export { joinSpacedGroups } from "./spaced.js";
export { continentalAsEnglish, isContinental, numberStyleOf, NUMBERS_ONLY } from "./continental.js";

/** The English scale words (code: the reader's own language). Other languages' are Bench content (./styles.ts). */
const ENGLISH_SCALES: Record<string, number> = {
  "lakh crore": 1e12,
  "thousand crore": 1e10,
  thousand: 1e3,
  k: 1e3,
  lakh: 1e5,
  lac: 1e5,
  million: 1e6,
  mn: 1e6,
  m: 1e6,
  crore: 1e7,
  cr: 1e7,
  billion: 1e9,
  bn: 1e9,
  b: 1e9,
  trillion: 1e12,
  tn: 1e12,
  t: 1e12,
};

/**
 * What a scale word multiplies by, by default: the English words and the words read in every text (the German "1,2
 * Mio.", "3 Milliarden", "500 Tsd.": `rule:numbers.STYLES` `anywhere`). One table for reading figures and for
 * calculate's conversions; the reader itself reads the Bench's table in force ({@link scaleOf}).
 */
export const SCALES: Record<string, number> = {
  ...ENGLISH_SCALES,
  ...NUMBER_STYLES_DEFAULT.anywhere,
};

/** A scale word as written, reduced to its key in {@link SCALES}: "Lakhs  Crores" → "lakh crore", "lacs" → "lac". */
export const scaleKey = (word: string): string =>
  word
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\.$/, "")
    .replace(/lakhs/g, "lakh")
    .replace(/lacs/g, "lac")
    .replace(/crores/g, "crore");

/**
 * What a scale word multiplies by, or null when it is not one: in a text of `style`, its own words first (a false friend
 * means what its language means: "Billion" in German is a million million), then the words read in every text, then
 * the English ones.
 */
export const scaleOf = (word: string, style?: NumberStyle | null): number | null => {
  const k = scaleKey(word);
  return style?.scales[k] ?? numberStyles().anywhere[k] ?? ENGLISH_SCALES[k] ?? null;
};

/** Characters that may group digits: a comma, a no-break space, a narrow no-break space, a thin space. */
const GROUP = "[,\\u00a0\\u202f\\u2009]";
const GROUP_RE = /[,\u00a0\u202f\u2009]/g;
/** A number written with a group mark ("78,259", "78 259" once joined). */
const GROUPED = /\d[,\u00a0\u202f\u2009]\d/;

/**
 * A number as written: Indian grouping ("11,49,307", "1,00,000"), Western grouping ("1,149,307"), or plain digits,
 * each with optional decimals. A grouping that is neither ("10,20,30") is not one number.
 */
export const NUMBER = `\\d{1,2}(?:${GROUP}\\d{2})+${GROUP}\\d{3}(?:\\.\\d+)?|\\d{1,3}(?:${GROUP}\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?`;

/** What each vulgar fraction is worth: "3¾" is 3.75, "½" is 0.5 (the Fed writes its range "3¾–4%"). */
const FRACTIONS: Record<string, number> = {
  "¼": 1 / 4,
  "½": 1 / 2,
  "¾": 3 / 4,
  "⅐": 1 / 7,
  "⅑": 1 / 9,
  "⅒": 1 / 10,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "⅕": 1 / 5,
  "⅖": 2 / 5,
  "⅗": 3 / 5,
  "⅘": 4 / 5,
  "⅙": 1 / 6,
  "⅚": 5 / 6,
  "⅛": 1 / 8,
  "⅜": 3 / 8,
  "⅝": 5 / 8,
  "⅞": 7 / 8,
};
const FRACTION = `[${Object.keys(FRACTIONS).join("")}]`;

/**
 * A number as a figure writes it: {@link NUMBER}, a whole number with a vulgar fraction ("3¾", "22 ½"), or a fraction alone
 * ("½"). A year is never the whole part ("In 2024 ½ of sales" is a year, then a half). Kept apart from {@link NUMBER},
 * which calculate's expressions read.
 */
const FIGURE_NUMBER = `(?:(?!(?:19|20)\\d{2}[ \\u00a0]?${FRACTION})\\d+[ \\u00a0]?${FRACTION}|${FRACTION}|${NUMBER})`;

/** The value of digits matched by {@link NUMBER}, or a number with a vulgar fraction ("3¾" is 3.75). */
export const parseNumber = (digits: string): number => {
  const frac = FRACTIONS[digits.slice(-1)];
  if (frac === undefined) return Number(digits.replace(GROUP_RE, ""));
  const whole = digits.slice(0, -1).replace(/\s/g, "").replace(GROUP_RE, "");
  return (whole ? Number(whole) : 0) + frac;
};

/* ───────────────────────── currencies ───────────────────────── */

/** What a currency word says, by ISO code: the words people write instead of a symbol. */
const CURRENCY_WORDS: Record<string, string> = {
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  rupee: "INR",
  rupees: "INR",
  pound: "GBP",
  pounds: "GBP",
  yen: "JPY",
};
/** The symbol a figure's unit carries for the four currencies Moe has always written with one. */
const SYMBOL_OF: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };

/**
 * The unit a currency written as `marker` gives a figure: "₹", "$", "€", "£" for those four however written ("Rs",
 * "INR", "rupees"), the ISO code for any other ("JPY"), else null. One table: the report reader's CURRENCY_ISO.
 */
export function currencyUnit(marker: string): string | null {
  const k = marker.trim().toLowerCase();
  const iso = CURRENCY_ISO[k] ?? CURRENCY_ISO[k.replace(/\.$/, "")] ?? CURRENCY_WORDS[k];
  return iso ? (SYMBOL_OF[iso] ?? iso) : null;
}

/** The three-letter codes of CURRENCY_ISO, as a regex alternation. */
const CODES = Object.keys(CURRENCY_ISO)
  .filter((k) => /^[a-z]{3}$/.test(k))
  .join("|");
/** A currency written before the number. */
const CURRENCY = `${CURRENCY_MARKS}|¥`;
/** A currency code, as calculate's units write it after the number ("7,258.4 INR million"). */
export const CURRENCY_CODE = "USD|EUR|GBP|INR";
/** A currency written after the number or its scale word ("7,258.4 INR million", "726 crore rupees"). */
const CURRENCY_AFTER = `${CODES}|rupees?|dollars?|euros?|yen`;
/** The English scale words as an alternation, a longer spelling before its part. */
const ENGLISH_SCALE_WORD =
  "lakhs?\\s+crores?|thousand\\s+crores?|trillion|billion|million|thousand|lakhs?|lacs?|crores?|(?:tn|bn|mn|cr|[kmbt])(?![a-z])";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The scale words a text of `style` is read with, as an alternation: the style's own and the words read in every text
 * first, longest first ("mil millones" before "mil", "millionen" before the English "million"), each a whole word; an
 * abbreviation (four letters or fewer) may take a dot ("Mio.", "mln."). Then the English words.
 */
function scaleWordFor(style: NumberStyle | null, table: NumberStyles): string {
  const words = [...new Set([...Object.keys(style?.scales ?? {}), ...Object.keys(table.anywhere)])]
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
    .map((w) => {
      const dot = !w.includes(" ") && w.length <= 4 ? "\\.?" : "";
      return `${escapeRe(w).replace(/ /g, "\\s+")}${dot}(?![a-z\\u00c0-\\u024f])`;
    });
  return [...words, ENGLISH_SCALE_WORD].join("|");
}

/**
 * Every scale word of the default table as an alternation: the words read in every text, then the English ones. For
 * code that matches a scale after a number outside the reader (the filing's figure check).
 */
export const SCALE_WORD = scaleWordFor(null, NUMBER_STYLES_DEFAULT);
/** A scale word that may follow a "+" ("1,000+ crore"): the words and bn/mn/tn/cr, never a lone letter ("10+ m"). */
const SCALE_AFTER_PLUS =
  "(?:lakhs?\\s+crores?|thousand\\s+crores?|trillion|billion|million|thousand|lakhs?|lacs?|crores?)\\b|(?:tn|bn|mn|cr)(?![a-z])";

/* ───────────────────────── figures in text ───────────────────────── */

const QUALIFIER_WORDS: [RegExp, Qualifier][] = [
  [/^(?:over|more than|above|in excess of|upwards of|at least|>|≥)$/i, "over"],
  [/^(?:about|around|approximately|approx\.?|roughly|some|nearly|almost|close to|~|≈)$/i, "about"],
  [/^(?:under|less than|below|up to|at most|<|≤)$/i, "under"],
];
const QUALIFIER =
  "over|more than|above|in excess of|upwards of|at least|about|around|approximately|approx\\.?|roughly|some|nearly|almost|close to|under|less than|below|up to|at most|[~≈><≥≤]";
const PERCENT = "%|per\\s?cent\\b|percent\\b|prozent\\b";
const POINTS = "pp\\b|percentage\\s+points?\\b";
/** A sign glued to the number or its currency: a hyphen, a minus, an en dash, a plus. */
const SIGN = "[-−–+]";
/** What may stand right before a sign: a space or an opening bracket or mark; never a digit, a letter or a per cent. */
const SIGN_AFTER = "[\\s(\\[{:;,=|“\"'>]";
/**
 * What a rate is per, after its currency (wave 1.2 A4): "95.15 INR/USD", "95.15 rupees per dollar". Part of the
 * figure, so a note after it never splits the rate; the figure's unit stays the currency it is counted in.
 */
const PER_CURRENCY = `(?:\\s?\\/\\s?|\\s+per\\s+)(?<per>US\\$|${CURRENCY_CODE}|dollars?|euros?|rupees?|pounds?|[$€£₹¥])(?![a-z])`;
/** A figure, with `SCALE_WORD` the scale words its text is read with ({@link figureFor}). */
const figureOf = (SCALE_WORD: string) =>
  new RegExp(
    `(?<![\\w.])(?:(?<qual>${QUALIFIER})\\s*)?(?<sg1>(?<=^|${SIGN_AFTER})${SIGN}(?=\\S))?(?<cur1>${CURRENCY})?\\s?(?<sg2>(?<=^|${SIGN_AFTER}|[$€£₹¥])${SIGN})?(?<n1>${FIGURE_NUMBER})` +
      // A dash with a space before it and none after ("42 812 –6%") is the next figure's sign, never a range's.
      `(?:(?:(?<!\\s)(?:–|—|-)\\s*|\\s+(?:–|—|-)\\s+|\\s*to\\s*)(?<cur2>${CURRENCY})?\\s?(?<n2>${FIGURE_NUMBER}))?` +
      // A "+" between the number and its scale word ("₹1,000+ crore", "₹1,000 + crore", "1,000-plus crore"): only when a
      // scale word follows (a word or bn/mn/tn/cr, never a lone letter), so the scale is never lost (staging 10 Nov:
      // "₹1,000+ crore" read as ₹1,000).
      `(?:\\s?(?<plusA>\\+|-plus)(?=\\s?(?:${SCALE_AFTER_PLUS})))?` +
      `(?:\\s?(?<curA>${CURRENCY_AFTER})\\b)?(?:\\s?(?<scale>${SCALE_WORD}))?(?:\\s(?<curB>${CURRENCY_AFTER})\\b)?` +
      `(?:${PER_CURRENCY})?(?:\\s?(?:(?<pct>${PERCENT})|(?<pts>${POINTS}))|(?<mult>[x×])(?![a-z\\d]))?(?<plus>\\+)?`,
    "gid"
  );

/** The figure pattern for a text of `style` under `table`: built once per table and style. */
const figurePatterns = new WeakMap<NumberStyles, Map<NumberStyle | null, RegExp>>();
function figureFor(style: NumberStyle | null, table: NumberStyles): RegExp {
  let byStyle = figurePatterns.get(table);
  if (!byStyle) figurePatterns.set(table, (byStyle = new Map()));
  let re = byStyle.get(style);
  if (!re) byStyle.set(style, (re = figureOf(scaleWordFor(style, table))));
  return re;
}

const currencyOf = (c: string | undefined): string | null => (c ? (currencyUnit(c) ?? c) : null);

const qualifierOf = (word: string | undefined): Qualifier | null => {
  if (!word) return null;
  for (const [re, q] of QUALIFIER_WORDS) if (re.test(word.trim())) return q;
  return null;
};

/** What may stand before an outline number at the start of a line or list item: a marker, a bullet, bold. */
const OUTLINE_LEAD = /(?:^|\n)[ \t]*(?:[-*+•][ \t]+)?(?:\*\*|__)?[ \t]*$/;

/** An all-capitals name right before a number ("IEEE ", "ISO/IEC ", "GPT-"): the number is part of the name. */
const NAMED_BY = /(?:^|[^\p{L}])\p{Lu}{2,}(?:\/\p{Lu}{2,})*[ -]?$/u;

/**
 * A one-letter code and a hyphen right before a number ("H-1B", "R-404", "F-35"): the number is part of the name. A
 * word before a dash is not a code ("300-of-404", "Net Loss-450", "Phase-300" count); an all-capitals code ("COVID-19")
 * is {@link NAMED_BY}'s.
 */
const HYPHEN_NAMED = /(?:^|[^\p{L}\p{N}])\p{Lu}[-‑]$/u;

/**
 * A name with a number in it, as a table's labels write it: one or more words led by a capital, a space, a whole number
 * ("S&P 500", "Nifty 50", "Boeing 737"), with no unit, decimals or letters after the number.
 */
const NAME_NUMBER =
  /(?<![\p{L}\p{N}&])((?:\p{Lu}[\p{L}\p{N}&'.]*\s+)+)(\d+)(?!\d|[.,]\d|\s?%|\p{L})/gu;

/** A table's rule line ("|---|:--|"). */
const RULE_LINE = /^\|[\s:|-]+$/;

/** A qualifier opening a label ("Over 1000 staff", "Approx. 500"): the number after it is a figure, not a name. */
const QUALIFIER_LEAD = new RegExp(`^(?:${QUALIFIER})(?![\\p{L}])`, "iu");

/**
 * The names with a number in them that a text's own tables use as labels: in a header row (a row a rule line "|---|"
 * follows), or as a row's label (its first cell, under that rule). "| S&P 500 | +1.6% |" under a header and
 * "| Outcome | Avg. one-year S&P 500 gain |" over a rule (round 2 c-dd10, job 6653fbfc) name "S&P 500". A row read
 * alone, with no rule (the chat's claim check reads rows one at a time), names nothing: "| Headcount | Approx. 500 |" is
 * a figure. A label that opens with a qualifier ("Over 1000 staff", "Approx. 500") is a figure, never a name. The
 * material decides what is a name, never a list of words.
 */
export function labelNames(markdown: string): string[] {
  if (!markdown.includes("|")) return [];
  const out = new Set<string>();
  const lines = markdown.split("\n").map((l) => l.trim());
  let ruled = false;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!;
    if (!t.startsWith("|")) {
      ruled = false;
      continue;
    }
    if (RULE_LINE.test(t)) {
      ruled = true;
      continue;
    }
    const header = !ruled && RULE_LINE.test(lines[i + 1] ?? "");
    if (!header && !ruled) continue;
    const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|");
    for (const c of header ? cells : cells.slice(0, 1))
      for (const m of c.matchAll(NAME_NUMBER)) {
        const name = m[1]!.trim().replace(/\s+/g, " ");
        if (!QUALIFIER_LEAD.test(name)) out.add(`${name} ${m[2]}`);
      }
  }
  return [...out];
}

/** Whether the whole number `digits` at `start` ends one of `names` in `text` ("the S&P 500 rose": "S&P 500"). */
export function namedAt(
  text: string,
  start: number,
  digits: string,
  names: readonly string[]
): boolean {
  for (const n of names) {
    if (!n.endsWith(` ${digits}`)) continue;
    const words = n.slice(0, -digits.length - 1);
    const before = text.slice(Math.max(0, start - words.length - 20), start).replace(/\s+/g, " ");
    if (!before.endsWith(`${words} `)) continue;
    const prev = before.slice(0, before.length - words.length - 1);
    if (!/[\p{L}\p{N}&]$/u.test(prev)) return true;
  }
  return false;
}

/**
 * A change verb, at most one word, then "from" right before a figure: "rose from", "went only from", "has grown from".
 * The figures after it are where a change started and ended, not a range.
 */
const CHANGE_VERB =
  "ros[ea]|rise[sn]?|rising|f[ae]ll|falls|fallen|falling|gr[eo]w|grows|grown|growing|increase[sd]?|increasing|decrease[sd]?|decreasing|declined?|declines|declining|move[sd]?|moving|went|go|goes|gone|going|climb(?:ed|s|ing)?|drop(?:ped|s|ping)?|jump(?:ed|s|ing)?|surge[sd]?|surging|slip(?:ped|s|ping)?|expand(?:ed|s|ing)?|shr[aiu]nk|shrinks|shrinking";
const CHANGE_FROM = new RegExp(`\\b(?:${CHANGE_VERB})\\s+(?:\\p{L}+\\s+)?from\\s+$`, "iu");

/**
 * What makes an "up to" the level a change reached, not a bound: a change verb in the past right before it ("went up
 * to 980,000", "has risen up to"), or any change verb and "to" ("rose to up to 980,000"). 18 Nov curation: "This went
 * up to 980,000 in the first half of 2025" was read as "at most 980,000". "Pays up to", "by up to", "could rise up to"
 * stay bounds.
 */
const LEVEL_UP_TO = new RegExp(
  `\\b(?:(?:went|gone|rose|risen|grew|grown|increased|climbed|jumped|surged|soared|rebounded|recovered|moved|shot)(?:\\s+back)?|(?:${CHANGE_VERB})\\s+to)\\s+$`,
  "iu"
);

/**
 * What makes a year before a figure a date: "in", "by", "during", "since", "until", "through", "FY", "year"; or a
 * month, quarter or half right before it ("in January 2021 to $89,500", 17 Nov deck A slide 10: read as the range
 * "2021 to $89,500", so the slide printed "January 2021 to 2021 to $89,500").
 */
/**
 * What makes a year a date before a figure that is not money ("in 2022 to 2.6 million", "the start of 2023 to 4%"):
 * {@link YEAR_LEAD} without "for" ("sells for 2000 to 2500 euros" is a price range), or the start, end, half or middle
 * of it.
 */
const DATE_LEAD =
  /(?:\b(?:in|by|during|since|until|through|year|calendar|fiscal|FY|CY)|\b(?:start|end|beginning|middle|half)\s+of|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Q[1-4]|H[12])\.?)\s*'?$/i;

const YEAR_LEAD =
  /(?:\b(?:in|by|during|since|until|through|for|year|calendar|fiscal|FY|CY)|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Q[1-4]|H[12])\.?)\s*'?$/i;

/** How far back the checks on what stands before a number look: a line lead or a name is short. */
const LOOK_BACK = 40;

/**
 * The text just before `at`, at most {@link LOOK_BACK} characters of it, led by a line break when it is cut out of the
 * middle of the text, so a check anchored at a line start cannot take the cut for one. Never copies the whole prefix:
 * a dense text of a hundred thousand candidates would otherwise cost a hundred thousand copies of it.
 */
const lead = (text: string, at: number): string =>
  at <= LOOK_BACK ? text.slice(0, at) : `\n${text.slice(at - LOOK_BACK, at)}`;

/** The most a figure marked approximate ("~58,000") may be off, as a share of it. */
const ABOUT_AT_MOST = 0.05;

/**
 * The rounding a number shows, before its scale: half its last decimal ("2.5" is ±0.05, "726" ±0.5). A figure marked
 * approximate (wave 1.2 A2: "~", about, around …) is rounded to its trailing zeros, at most 5% of it: "~58,000" is
 * ±500, "~600,000" ±30,000, "~10%" stays ±0.5.
 */
function roundingShown(digits: string, qualifier: Qualifier | null): number {
  // A vulgar fraction is exact ("3¾" is 3.75, never 4): as tight as two decimals.
  if (FRACTIONS[digits.slice(-1)] !== undefined) return 0.005;
  const decimals = (digits.split(".")[1] ?? "").length;
  const written = 0.5 * 10 ** -decimals;
  if (qualifier !== "about" || decimals) return written;
  const plain = digits.replace(GROUP_RE, "");
  const zeros = /0*$/.exec(plain)![0].length;
  return Math.max(written, Math.min(0.5 * 10 ** zeros, ABOUT_AT_MOST * Number(plain)));
}

const isYear = (digits: string, unit: string | null, scale: number) =>
  unit === null && scale === 1 && /^(?:19|20)\d{2}$/.test(digits);

/**
 * Figures in a text. A range gives two (its unit and scale shared). Years, small whole counts, outline numbers and
 * numbers in a name are left out, unless `every` asks for every number written (the voice's rule: a line adds no
 * number at all). `limit` stops reading once that many figures are found (a range's two ends may overshoot by one).
 * `style` is the number style the text is written in ("139.500", "46,5", "1,2 Mio."; ./continental.ts), null for
 * English; when it is not given, the text itself decides. A caller reading a source in parts decides it once for the
 * whole source and passes it to every part.
 */
export function readFigures(
  written: string,
  opts: { every?: boolean; limit?: number; style?: NumberStyle | null } = {}
): ReadFigure[] {
  // Digits grouped with plain spaces ("78 259") read as one number (./spaced.ts), and a continental text's numbers are
  // read the English way (./continental.ts). The length is kept, so every offset still points into the text as given,
  // and a figure's raw text is taken from it as written.
  const given = joinSpacedGroups(written);
  const style = opts.style !== undefined ? opts.style : numberStyleOf(given);
  const text = style ? continentalAsEnglish(given, style) : given;
  const out: ReadFigure[] = [];
  let labels: string[] | null = null;
  const names = () => (labels ??= labelNames(text));
  for (const m of text.matchAll(figureFor(style, numberStyles()))) {
    if (opts.limit !== undefined && out.length >= opts.limit) break;
    const g = m.groups!;
    const ix = m.indices!.groups!;
    const whole = m[0];
    const at = m.index;
    const {
      qual,
      cur1,
      n1,
      cur2,
      n2,
      curA,
      scale: scaleWord,
      curB,
      per: perCur,
      pct,
      pts,
      mult,
      plus: plusAfter,
      plusA,
    } = g;
    const plus = plusAfter ?? plusA;
    const scale = scaleWord ? (scaleOf(scaleWord, style) ?? 1) : 1;
    const unit = pct
      ? "%"
      : pts
        ? "pp"
        : mult
          ? "x"
          : (currencyOf(cur1) ?? currencyOf(cur2) ?? currencyOf(curA) ?? currencyOf(curB));
    // A bare small whole count or a bare year is never a figure (unless every number is asked for): leave early, before
    // the costlier checks, so a text of nothing but such numbers is read at the speed of the match.
    if (
      !opts.every &&
      !n2 &&
      !unit &&
      scale === 1 &&
      (/^\d{1,2}$/.test(n1!) || isYear(n1!, unit, scale))
    )
      continue;
    const sign = g.sg1 ?? g.sg2;
    const negative = sign !== undefined && sign !== "+";
    // "went up to 980,000" is the level reached, not a bound: no qualifier, and the figure is written without it.
    const level = !plus && !!qual && /^up\s+to$/i.test(qual) && LEVEL_UP_TO.test(lead(text, at));
    const qualifier = plus ? "over" : level ? null : qualifierOf(qual);
    const qualifierText = plus ? "+" : level ? null : (qual ?? null);
    // The figure starts at its sign, else its currency, else its digits (never at its qualifier).
    const numStart = Math.min(
      ...(["sg1", "cur1", "sg2", "n1"] as const).flatMap((k) => (ix[k] ? [ix[k]![0]] : []))
    );
    if (!opts.every) {
      // An outline number opening a line or item ("2.1 Defining …", "- **3.2** …") numbers it; it is not a figure.
      if (
        !n2 &&
        !unit &&
        scale === 1 &&
        /^\d+(?:\.\d+)+$/.test(n1!) &&
        OUTLINE_LEAD.test(lead(text, numStart))
      )
        continue;
      // A number naming a standard or model ("IEEE 3119-2025", "ISO/IEC 42001", "GPT 4") is a name, not a figure.
      // Written with grouping ("MSEK 78 259", "MSEK 78,259") it is an amount, not a name's number.
      if (!unit && scale === 1 && !GROUPED.test(n1!) && NAMED_BY.test(lead(text, numStart)))
        continue;
      // A number of three or more dotted parts ("Figure 4.2.8", "v1.2.3") is a section or version, not 4.2.
      if (!n2 && !unit && scale === 1 && /^\.\d/.test(text.slice(ix.n1![1]))) continue;
      // A number joined by a hyphen to the letter before it is part of a name: "H-1B" (a visa, not 1 billion),
      // "COVID-19", "F-35". A per cent, a currency or a multiple still makes it a figure.
      // Only a short whole number: "Sales-1,200 units" is a quantity after a dash.
      if (!unit && /^\d{1,3}$/.test(n1!) && HYPHEN_NAMED.test(lead(text, numStart))) continue;
      // A whole number in a name the text's own tables use as a label ("S&P 500") is part of the name, not 500 of
      // anything. Written with grouping or decimals ("S&P 5,000"), or with a unit, it is a figure.
      if (!unit && scale === 1 && !n2 && /^\d+$/.test(n1!) && namedAt(text, numStart, n1!, names()))
        continue;
    }
    const ends: { digits: string; start: number; end: number; negative: boolean }[] = [];
    // A range joins two values of one kind. A change ("moved from 94.8 to 130.4", round 2 c-dd06/4) is two figures:
    // a change verb comes before "from"; without one ("savings range from 15 to 30 per cent") it stays a range. A year
    // written as a date ("in 2024", "FY2024") before "to" and an amount of money ("$0 in 2024 to $1,509M", c-dd05/6) is
    // a date, then a figure; a bare number before it ("costs 1999 to $2,100") is the range's low end. So is a dated year
    // before any figure with a unit or scale (18 Nov curation: "from 2.8 million units in 2022 to 2.6 million" read as
    // the range "2022 to 2.6 million", "at the start of 2023 to 4%" as "2023–4%"); "in 2022 to 2024" stays years.
    const yearThenMoney =
      !!n2 &&
      !cur1 &&
      /^(?:19|20)\d{2}$/.test(n1!) &&
      (cur2
        ? YEAR_LEAD.test(lead(text, numStart))
        : (!!unit || scale !== 1) &&
          !/^(?:19|20)\d{2}$/.test(n2) &&
          DATE_LEAD.test(lead(text, numStart)));
    const change =
      !!n2 &&
      /^\s*to\s*$/i.test(text.slice(ix.n1![1], ix.n2![0]).replace(cur2 ?? "", "")) &&
      CHANGE_FROM.test(lead(text, at));
    const range = !!n2 && !yearThenMoney && !change;
    if (yearThenMoney) {
      ends.push({
        digits: n2!,
        start: (ix.cur2 ?? ix.n2)![0],
        end: at + whole.length,
        negative: false,
      });
    } else if (n2) {
      ends.push({ digits: n1!, start: numStart, end: ix.n1![1], negative });
      ends.push({ digits: n2, start: ix.n2![0], end: at + whole.length, negative: false });
    } else {
      ends.push({ digits: n1!, start: numStart, end: at + whole.length, negative });
    }
    for (const e of ends) {
      const shown = (e.negative ? -1 : 1) * parseNumber(e.digits);
      if (!opts.every) {
        if (isYear(e.digits, unit, scale)) continue;
        // A small whole count ("12 suppliers", "3. Pricing") is not a figure to source.
        if (unit === null && scale === 1 && /^\d{1,2}$/.test(e.digits)) continue;
      }
      out.push({
        value: shown * scale,
        shown,
        scale,
        unit,
        qualifier,
        qualifierText,
        raw: given.slice(qual && !level && e.start === numStart ? at : e.start, e.end).trim(),
        start: e.start,
        end: e.end,
        tolerance: roundingShown(e.digits, qualifier) * scale,
        ...(range ? { range: true as const } : {}),
        ...(perCur ? { per: currencyOf(perCur)! } : {}),
      });
    }
  }
  return out;
}

/* ───────────────────────── units (calculate) ───────────────────────── */

/** The scale word in a unit, whole words only: a lone "m" or "b" in a unit may be metres or bytes. */
const UNIT_SCALE =
  /\b(lakhs?\s+crores?|thousand\s+crores?|thousand|lakhs?|lacs?|million|mn|crores?|cr|billion|bn|trillion|tn)\b/i;

/** A unit as calculate is given it: "INR million" is INR at a scale of a million. */
export type Unit = { name: string; scale: number; scaleWord: string | null };

/** "INR million" → { name: "INR", scale: 1e6, scaleWord: "million" }; "tonnes" → { name: "tonnes", scale: 1 }. */
export function readUnit(text: string): Unit {
  const t = text.replace(/\s+/g, " ").trim();
  const m = UNIT_SCALE.exec(t);
  if (!m) return { name: t, scale: 1, scaleWord: null };
  const name = `${t.slice(0, m.index)} ${t.slice(m.index + m[0].length)}`
    .replace(/\s+/g, " ")
    .trim();
  return { name, scale: scaleOf(m[1]!) ?? 1, scaleWord: scaleKey(m[1]!) };
}

/**
 * A unit as code writes it after a number: "INR million", "%", "tonnes", "million units". A currency comes before its
 * scale, as calculate's units have always been written; anything else comes after it, so the reader takes the scale
 * with the number (18 Nov curation: "3.19 units million" was read as 3.19, and the filing lost every forecast row).
 */
export const unitText = (u: Unit): string =>
  (u.name && currencyUnit(u.name) ? [u.name, u.scaleWord] : [u.scaleWord, u.name])
    .filter(Boolean)
    .join(" ");

/** A number with its unit: "7,258.4 INR million", "12.5%". */
export const withUnit = (n: string, u: Unit): string => {
  const t = unitText(u);
  return t === "%" ? `${n}%` : t ? `${n} ${t}` : n;
};

/** One name for a currency however it is written ("Rs", "₹", "INR", "rupees"); any other unit as lower case. */
export const nameKey = (name: string): string => currencyUnit(name) ?? name.toLowerCase();

/**
 * A result in `from` restated in `to`: only the scale may change ("INR million" to "INR crore"). `to` with no name
 * keeps `from`'s. A change of currency or of what is counted is refused, because a rate belongs in the expression.
 */
export function convertUnit(
  value: number,
  from: Unit,
  to: Unit
): { value: number; unit: Unit } | { refused: string } {
  const unit = to.name ? to : { ...to, name: from.name };
  if (nameKey(unit.name) !== nameKey(from.name))
    return {
      refused: `"as" changes ${from.name || "a plain number"} into ${unit.name}; only the scale may change. Put the rate in the expression and give its result's unit.`,
    };
  return { value: (value * from.scale) / unit.scale, unit };
}
