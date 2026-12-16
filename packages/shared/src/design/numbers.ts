/**
 * Numbers on designed slides (DESIGN-LIBRARY §2.6). Pure.
 *
 * A storyboard never types a figure. Text holds `{n12}` (number n12 as the section wrote it) or a
 * figure code works out, `{cagr n3 n9}`; a data slot holds `{"ref":"n12"}` or
 * `{"calc":"cagr","of":["n3","n9"]}`. Refs are the engine's ids: section-local in a section's
 * storyboard ("n12" is the engine number "<sectionId>:n12"), full in the executive summary
 * ("market-size:n12"). Worked-out figures go through report-numbers' derive.ts, which refuses
 * different units, currencies, period bases and rates, with the reason.
 */

import {
  CURRENCY_ISO,
  CURRENCY_MARKS,
  cagr as deriveCagr,
  changePoints,
  growth as deriveGrowth,
  readCell,
  readHeader,
  readPeriodLabel,
  sameMeasure,
  SCALE_FACTOR,
  ratio as deriveRatio,
  share as deriveShare,
  total as deriveTotal,
  type Derivation,
  type Measure,
  type Operand,
  type Period,
  type Scale,
} from "../report-numbers/index.js";
import { isoOfUnit } from "../figures/extract.js";
import { currencySymbols } from "../figures/units.js";
import { readFigures } from "../figures/read.js";
import type { Figure } from "../figures/types.js";

/* ── The numbers a section holds ───────────────────────────────────── */

/** An engine number as the saved report holds it (GET /admin/reports/:id `result.numbers[]`). */
export interface EngineNumberIn {
  id?: string;
  fieldId: string;
  value: number;
  unit?: string;
  currency?: string;
  period?: string;
  written: string;
  /** "confirmed", or "amber" (Check this). */
  verdict?: string;
  sentence?: string;
  /**
   * The measure its record reads from its table (a bare "109.1" under "2024 (US$ bn)": USD, billion). Taken only when
   * the written figure states none of its own: words always win.
   */
  stated?: Measure;
}

export interface DesignNumber {
  /** The engine's full id, "market-size:n12": the field it is shown as. */
  key: string;
  written: string;
  /** Unscaled: 106080000000 for "USD 106.08 billion", 5.72 for "5.72%". */
  value: number;
  measure: Measure;
  period: Period | null;
  /** A rate of change (a CAGR, a growth rate): never summed, shared or grown again. */
  rate: boolean;
  /** Check this: never in a headline or so-what. */
  check: boolean;
  /** Decimals as written ("106.08" → 2). */
  decimals: number;
  /** Written as a range ("3¾–4%", "10–15%"): its value is the low end, so it is shown only as written. */
  range?: true;
  /** Written with Indian grouping or lakh/crore. */
  indian: boolean;
  /** "USD " and " billion" around the numeral, as `shown` has them (written the same way). */
  prefix: string;
  suffix: string;
  /**
   * How a slide prints it: `written` with one currency marker (the ISO code: "US$780 million" →
   * "USD 780 million") and the scale word in lower case ("589.1 Million" → "589.1 million"). The
   * numeral is the section's own, never converted (CTO walk 2026-09-29: a slide read "USD US$780
   * million" beside "USD 589.1 Million"). `written` stays as the section wrote it: a typed figure is
   * matched against it.
   */
  shown: string;
  /** A bare table cell standing alone (a tile), in its column's measure: "USD 285.9 billion" (EngineNumberIn.stated). */
  alone?: string;
  /**
   * The currency symbol its source wrote before the numeral ("£" in "£7,500", "$" in "US$780 million"), when it wrote
   * one. The book draws the figure with it again when the unit table says it is this currency's symbol and no other
   * currency of the book shares it (numberBook); `shown` here is always the code's spelling.
   */
  symbol?: string;
}

/** A currency marker as a whole prefix ("US$", "$", "Rs.", "USD ", "PKR "), for one spelling per
 *  report. The markers are the cell reader's (report-numbers/read.ts): one table. */
const MONEY_PREFIX = new RegExp(`^\\s*(${CURRENCY_MARKS})\\s*$`, "i");
const MONEY_TRAILING = new RegExp(`(?<![\\p{L}\\p{N}])(${CURRENCY_MARKS})\\s*$`, "iu");
const SCALE_WORD = /^(\s*)(thousand|lakhs?|million|crores?|billion|trillion)\b/i;

/** The words around a numeral, as a slide prints them: the ISO code for a currency marker, the
 *  scale word in lower case. Anything else stays as written. */
export function tidyMoneyWords(
  prefix: string,
  suffix: string
): { prefix: string; suffix: string; symbol?: string } {
  const cur = MONEY_PREFIX.exec(prefix);
  const iso = cur ? CURRENCY_ISO[cur[1]!.toLowerCase()] : undefined;
  // The symbol in the marker as written ("£", the "$" of "US$"): never a letter, a digit or a full stop ("Rs.").
  const symbol = iso ? /[^\p{L}\p{N}\s.]/u.exec(cur![1]!)?.[0] : undefined;
  return {
    ...(symbol ? { symbol } : {}),
    prefix: iso ? `${iso} ` : prefix,
    suffix: suffix.replace(SCALE_WORD, (_, sp: string, w: string) => `${sp}${w.toLowerCase()}`),
  };
}

/** The ISO code a text ends with as a currency marker ("… to US$" → "USD"), else null. */
export function trailingMoneyMarker(text: string): { iso: string; at: number } | null {
  const m = MONEY_TRAILING.exec(text);
  const iso = m ? CURRENCY_ISO[m[1]!.toLowerCase()] : undefined;
  return m && iso ? { iso, at: m.index } : null;
}

/** Words next to a per cent that make it a rate of change, not a level or a share. */
const RATE_AFTER =
  /^\s*(?:cagr|compound|a year|per year|per annum|annual(?:ly)? growth|growth|y\/y|yoy|year[- ]on[- ]year)/i;
const RATE_BEFORE =
  /(?:cagr|growth rate|growth|growing|grow|grew|rose|risen|fell|fallen|declined?|increased?|decreased?)(?:\s+(?:of|at|by|to|a|an))*\s*$/i;

function rateOf(n: EngineNumberIn, percent: boolean): boolean {
  if (!percent || !n.sentence) return false;
  const at = n.sentence.indexOf(n.written);
  if (at < 0) return false;
  const before = n.sentence.slice(Math.max(0, at - 32), at);
  const after = n.sentence.slice(at + n.written.length, at + n.written.length + 24);
  // "rose to 31%" names a level; "rose 5%" and "a CAGR of 3.59%" name a rate.
  if (/\bto\s*$/i.test(before)) return false;
  return RATE_AFTER.test(after) || RATE_BEFORE.test(before);
}

const NUMERAL = /[-−+]?\d[\d,]*(?:\.\d+)?/;

export function designNumber(n: EngineNumberIn): DesignNumber {
  const cell = readCell(n.written, readHeader(""));
  const percent = n.unit === "%" || /%|per ?cent/i.test(n.written);
  const measure: Measure =
    cell.kind === "number"
      ? { ...cell.measure, percent: cell.measure.percent || percent }
      : { unit: null, currency: null, percent, scale: null };
  // A bare cell is drawn in its column's measure, as a figure whose own words carry it (job 5b46ad24: "109.1" under
  // "2024 (US$ bn)" printed 109,100,000,000.0 with no unit).
  const own = measure.currency || measure.percent || measure.scale || measure.unit;
  const stated = !own && cell.kind === "number" ? (n.stated ?? null) : null;
  if (stated) Object.assign(measure, stated);
  // A cell that writes its own money but not its scale ("£120" under "(GBP m)") is drawn at its column's scale when its
  // value is the figure at that scale (the table reader scaled it): a chart's unit line read a bare "GBP" (PRD 3.5.17,
  // walk 21 Nov), its labels the full number. Its own words still win: a scale, a per cent or a unit of its own stays.
  const col = !stated && cell.kind === "number" ? n.stated : undefined;
  if (
    col?.scale &&
    cell.kind === "number" &&
    measure.currency &&
    !measure.scale &&
    !measure.percent &&
    !measure.unit &&
    (!col.currency || col.currency === measure.currency) &&
    cell.value !== 0 &&
    Math.abs(n.value / (cell.value * SCALE_FACTOR[col.scale]) - 1) < 1e-9
  )
    measure.scale = col.scale;
  if (!measure.currency && n.currency) measure.currency = n.currency;
  if (!measure.unit && n.unit && n.unit !== "%") measure.unit = n.unit;
  // A currency code written after the figure ("5,026 USD") reads as its unit word: it is the
  // currency, stated once (a chart's unit line read "USD USD").
  const code = measure.unit ? CURRENCY_ISO[measure.unit.toLowerCase()] : undefined;
  if (code && (!measure.currency || measure.currency === code)) {
    measure.currency = code;
    measure.unit = null;
  }
  const m = NUMERAL.exec(n.written);
  const numeral = m?.[0] ?? "";
  const read = readFigures(n.written, { every: true });
  const range = read.some((f) => f.range);
  // A vulgar fraction ("3¾%") prints at the decimals its value needs (3.75, ⅛ as .125), never as the whole number;
  // a third or a sixth is cut at three.
  const fraction = !range && read.length === 1 && /[¼½¾⅐-⅞]/.test(n.written);
  const decimals = fraction
    ? Math.min(3, (String(Math.abs(read[0]!.shown)).split(".")[1] ?? "").length)
    : numeral.includes(".")
      ? numeral.length - numeral.indexOf(".") - 1
      : 0;
  const words = m
    ? tidyMoneyWords(n.written.slice(0, m.index), n.written.slice(m.index + numeral.length))
    : { prefix: "", suffix: "", symbol: undefined };
  // Standing alone (a tile), the figure says its column's measure; in a sentence it prints as written, and the words
  // around it say the unit ("US${ref} billion"), as before.
  const alone =
    stated && m
      ? `${stated.currency ? `${stated.currency} ` : ""}${numeral}${
          stated.percent ? "%" : [stated.scale, stated.unit].map((w) => (w ? ` ${w}` : "")).join("")
        }`
      : null;
  return {
    key: n.fieldId,
    written: n.written,
    value: n.value,
    measure,
    period: n.period ? readPeriodLabel(n.period) : null,
    rate: rateOf(n, measure.percent),
    check: n.verdict !== undefined && n.verdict !== "confirmed",
    decimals,
    ...(range ? { range: true as const } : {}),
    indian: cell.kind === "number" ? cell.indian : false,
    prefix: words.prefix,
    suffix: words.suffix,
    shown: m ? `${words.prefix}${numeral}${words.suffix}` : n.written,
    ...(alone ? { alone } : {}),
    ...(words.symbol ? { symbol: words.symbol } : {}),
  };
}

/**
 * A figure record as the number a slide shows: its id is the field, its sentence the sentence, its currency and
 * per cent the measure. For a figure of the ledger that a slide or a chart is built from (batch 1 consumers).
 */
export function designNumberOf(f: Figure): DesignNumber {
  const percent = f.unit === "%";
  return designNumber({
    fieldId: f.id,
    value: f.value,
    written: f.raw,
    ...(percent ? { unit: "%" } : {}),
    ...(isoOfUnit(f.unit) ? { currency: isoOfUnit(f.unit)! } : {}),
    ...(f.period ? { period: f.period.label } : {}),
    sentence: f.sentence,
  });
}

/** Every number of a report, by full id. */
export type NumberBook = ReadonlyMap<string, DesignNumber>;

export function numberBook(
  sections: readonly { sectionId: string; numbers: readonly EngineNumberIn[] }[]
): NumberBook {
  const out = new Map<string, DesignNumber>();
  for (const s of sections) for (const n of s.numbers) out.set(n.fieldId, designNumber(n));
  return withCurrencySymbols(out);
}

/**
 * The book with a major currency drawn with its symbol where its source wrote it so ("£7,500", "$4.2 billion"; 20 Nov:
 * slides read "GBP 7,500" and "GBP 205m" where the sources wrote "£"). Which currencies have a symbol is the unit
 * table's (`rule:units`), and whether one can be used is decided once for the whole book: a currency whose symbol
 * another currency of the book shares (USD beside CAD or AUD; JPY beside CNY or a bare "¥") keeps its code, since "$"
 * would not say which. A figure its source wrote with the code ("USD 106.08 billion") keeps the code: code never
 * swaps a source's spelling for another. Only the marker before the numeral changes; every measure stays as it is.
 */
function withCurrencySymbols(book: Map<string, DesignNumber>): Map<string, DesignNumber> {
  // The code a figure's marker was tidied to ("INR " for "₹"): its measure's, or the marker's own where the cell reader
  // took no measure ("₹1,000+ crore").
  const codeOf = (n: DesignNumber) =>
    n.symbol ? (/^([A-Z]{3}) $/.exec(n.prefix)?.[1] ?? null) : null;
  const present = new Set<string>();
  for (const n of book.values()) {
    const code = n.measure.currency ?? codeOf(n);
    if (code) present.add(code);
    // A symbol a source wrote that the reader gives no one currency ("¥"): it is in the book as written.
    else if (n.prefix.trim()) present.add(n.prefix.trim());
  }
  const symbols = currencySymbols(present);
  if (!symbols.size) return book;
  for (const [key, n] of book) {
    const code = codeOf(n);
    if (!code || symbols.get(code) !== n.symbol) continue;
    book.set(key, { ...n, prefix: n.symbol!, shown: n.symbol + n.shown.slice(n.prefix.length) });
  }
  return book;
}

/** Where a storyboard's refs point: one section ("n12"), or the whole report ("market-size:n12"). */
export interface NumberScope {
  /** The section id, or "summary". */
  section: string;
  get(ref: string): DesignNumber | undefined;
}

export function scopeOf(book: NumberBook, section: string): NumberScope {
  return {
    section,
    get: (ref) => (ref.includes(":") ? book.get(ref) : book.get(`${section}:${ref}`)),
  };
}

/* ── Refs and worked-out figures ───────────────────────────────────── */

export type CalcOp = "growth" | "cagr" | "pp" | "share" | "ratio" | "sum";
export const CALC_OPS: readonly CalcOp[] = ["growth", "cagr", "pp", "share", "ratio", "sum"];

export type Num = { ref: string } | { calc: CalcOp; of: string[] };

/** A number resolved for drawing: its text, its value and measure, and the fields behind it. */
export interface Resolved {
  kind: "ref" | "calc" | "literal";
  /** As the slide prints it in text: the section's own spelling for a ref. */
  text: string;
  /** Unscaled value (a per cent as 5.72; percentage points as 1.2). */
  value: number;
  measure: Measure | "pp";
  period: Period | null;
  /** A number to check is behind it. */
  check: boolean;
  rate: boolean;
  decimals: number;
  /** Written as a range ("3¾–4%"): `value` is its low end, so it prints only as `text` and is never one bar. */
  range?: true;
  /** The field that shows it: the engine id for a ref, a calc key for a worked-out figure. */
  key: string | null;
  /** Every engine id behind it. */
  refs: string[];
  /** A worked-out figure: what it is and how, with its inputs, for the value's card. */
  calc?: {
    op: CalcOp;
    what: string;
    formula: string;
    inputs: { key: string; written: string; label: string }[];
  };
  /** Its numeral and the words around it, to rewrite at another scale. */
  prefix: string;
  suffix: string;
  /** As it prints standing alone (a tile) when that differs from `text`: a bare cell in its column's measure. */
  alone?: string;
}

/** A figure as it prints on its own (a tile's value): with its column's measure where its text has none. */
export const aloneText = (r: Resolved) => r.alone ?? r.text;

export type Resolution = { ok: true; value: Resolved } | { ok: false; reason: string };

function operandOf(n: DesignNumber): Operand {
  return {
    row: 0,
    col: 0,
    label: n.period ? `${n.period.label} · ${n.written}` : n.written,
    written: n.written,
    value: n.value,
    decimals: n.decimals,
    measure: n.measure,
    rate: n.rate,
    period: n.period,
    cites: [],
    fieldIds: [n.key],
    indian: n.indian,
    note: null,
  };
}

export function fromNumber(n: DesignNumber): Resolved {
  return {
    kind: "ref",
    text: n.shown,
    value: n.value,
    measure: n.measure,
    period: n.period,
    check: n.check,
    rate: n.rate,
    decimals: n.decimals,
    ...(n.range ? { range: true as const } : {}),
    key: n.key,
    refs: [n.key],
    prefix: n.prefix,
    suffix: n.suffix,
    ...(n.alone ? { alone: n.alone } : {}),
  };
}

const WHAT: Record<CalcOp, (d: { years: number }) => string> = {
  growth: () => "growth on the year before",
  cagr: ({ years }) => `growth a year, compounded over ${years} years`,
  pp: () => "the change in percentage points",
  share: () => "the part's share of the whole",
  ratio: () => "how many times the first is the second",
  sum: () => "the parts added",
};

export const formatNumber = (v: number, decimals: number, indian = false) =>
  v.toLocaleString(indian ? "en-IN" : "en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

/** A figure code worked out, as a slide writes it. */
function calcText(
  op: CalcOp,
  value: number,
  ins: DesignNumber[]
): { text: string; decimals: number } {
  if (op === "growth" || op === "cagr" || op === "share") {
    // One decimal under 10% (tiles side by side read "4.0%" and "6.1%"), whole per cent from 10 up.
    const a = Math.abs(value);
    return a >= 10
      ? { text: `${Math.round(a)}%`, decimals: 0 }
      : { text: `${a.toFixed(1)}%`, decimals: 1 };
  }
  if (op === "ratio") {
    // One decimal under 10 ("2.4×"), whole from 10 up ("67×").
    const a = Math.abs(value);
    return Math.round(a * 10) / 10 >= 10
      ? { text: `${Math.round(a)}×`, decimals: 0 }
      : { text: `${a.toFixed(1)}×`, decimals: 1 };
  }
  if (op === "pp") {
    const a = Math.abs(value);
    const decimals = a >= 10 ? 0 : 1;
    return { text: `${formatNumber(a, decimals).replace(/\.0$/, "")} pp`, decimals };
  }
  // A sum, written like its first input ("USD 254.60 billion", "68.3%").
  const first = ins[0]!;
  const decimals = Math.max(...ins.map((n) => n.decimals));
  const scale = first.measure.scale ? SCALE_OF[first.measure.scale] : 1;
  if (first.measure.percent) return { text: `${formatNumber(value, decimals)}%`, decimals };
  return {
    text: `${first.prefix}${formatNumber(value / scale, decimals, first.indian)}${first.suffix}`,
    decimals,
  };
}

const SCALE_OF: Record<Scale, number> = {
  thousand: 1e3,
  lakh: 1e5,
  million: 1e6,
  crore: 1e7,
  billion: 1e9,
  trillion: 1e12,
  "lakh crore": 1e12,
};

export function calcKey(op: CalcOp, keys: readonly string[]): string {
  return `calc:${op}(${keys.join(",")})`;
}

export function resolveNum(num: Num, scope: NumberScope): Resolution {
  if ("ref" in num) {
    const n = scope.get(num.ref);
    return n
      ? { ok: true, value: fromNumber(n) }
      : { ok: false, reason: `${num.ref} is not a number in this section` };
  }
  const ins: DesignNumber[] = [];
  for (const r of num.of) {
    const n = scope.get(r);
    if (!n) return { ok: false, reason: `${r} is not a number in this section` };
    ins.push(n);
  }
  const ops = ins.map(operandOf);
  const need = (k: number) =>
    ins.length === k ? null : `${num.calc} takes ${k} numbers, not ${ins.length}`;
  let d: Derivation;
  switch (num.calc) {
    case "growth":
      if (need(2)) return { ok: false, reason: need(2)! };
      d = deriveGrowth(ops[0]!, ops[1]!);
      break;
    case "cagr":
      if (need(2)) return { ok: false, reason: need(2)! };
      d = deriveCagr(ops[0]!, ops[1]!);
      break;
    case "pp":
      if (need(2)) return { ok: false, reason: need(2)! };
      d = changePoints(ops[0]!, ops[1]!);
      break;
    case "share":
      if (need(2)) return { ok: false, reason: need(2)! };
      d = deriveShare(ops[0]!, ops[1]!);
      break;
    case "ratio":
      if (need(2)) return { ok: false, reason: need(2)! };
      d = deriveRatio(ops[0]!, ops[1]!);
      break;
    case "sum":
      if (ins.length < 2) return { ok: false, reason: "sum takes two or more numbers" };
      d = deriveTotal(ops);
      break;
  }
  if (!d.ok)
    return { ok: false, reason: `${num.calc} of ${num.of.join(", ")}: ${d.refused.reason}` };
  const v = d.derived;
  const years = v.period && v.from ? v.period.year - v.from.year : 0;
  const { text, decimals } = calcText(num.calc, v.value, ins);
  const keys = ins.map((n) => n.key);
  const measure: Resolved["measure"] =
    v.unit === "pp"
      ? "pp"
      : v.unit === "%"
        ? { unit: null, currency: null, percent: true, scale: null }
        : v.unit;
  return {
    ok: true,
    value: {
      kind: "calc",
      text,
      value: v.value,
      measure,
      period: v.period,
      check: ins.some((n) => n.check),
      // A growth, CAGR or change is itself a rate.
      rate: num.calc !== "sum" && num.calc !== "share",
      decimals,
      key: calcKey(num.calc, keys),
      refs: keys,
      calc: {
        op: num.calc,
        what: WHAT[num.calc]({ years }),
        formula: v.formula,
        inputs: ins.map((n) => ({
          key: n.key,
          written: n.written,
          label: n.period ? `${n.period.label} · ${n.written}` : n.written,
        })),
      },
      prefix: "",
      suffix: "",
    },
  };
}

/** Two resolved numbers count the same thing (unit, currency, per cent; rate vs level). */
export function sameKind(a: Resolved, b: Resolved): boolean {
  if (a.measure === "pp" || b.measure === "pp") return a.measure === b.measure;
  return a.rate === b.rate && sameMeasure(a.measure, b.measure);
}

/* ── Text with numbers in it ───────────────────────────────────────── */

export type Segment = { kind: "text"; text: string } | { kind: "num"; token: string; num: Num };

const TOKEN = /\{([^{}]*)\}/g;
const REF = /^(?:[a-z0-9][a-z0-9-]*:)?n\d+$/i;

/** "{n12}" → a ref; "{cagr n3 n9}" → a worked-out figure; anything else in braces is an error. */
export function parseText(text: string): { segments: Segment[]; errors: string[] } {
  const segments: Segment[] = [];
  const errors: string[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > at) segments.push({ kind: "text", text: text.slice(at, m.index) });
    at = m.index! + m[0].length;
    const parts = m[1]!.trim().split(/\s+/).filter(Boolean);
    const op = parts[0]?.toLowerCase();
    if (parts.length === 1 && REF.test(parts[0]!)) {
      segments.push({ kind: "num", token: m[0], num: { ref: parts[0]! } });
    } else if (
      parts.length >= 2 &&
      CALC_OPS.includes(op as CalcOp) &&
      parts.slice(1).every((p) => REF.test(p))
    ) {
      segments.push({ kind: "num", token: m[0], num: { calc: op as CalcOp, of: parts.slice(1) } });
    } else {
      errors.push(`${m[0]} is not a number reference`);
      segments.push({ kind: "text", text: m[0] });
    }
  }
  if (at < text.length) segments.push({ kind: "text", text: text.slice(at) });
  return { segments, errors };
}

/** Text with its tokens blanked out (for the stray-figure check). */
export function maskTokens(text: string): string {
  return text.replace(TOKEN, (t) => " ".repeat(t.length));
}
