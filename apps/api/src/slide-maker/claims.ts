/**
 * What a slide says about a figure must be what its source says (proof run 13 Oct, C): "17 million" labelled 2020
 * when the source gives it for 2024, 22.8 labelled 2023, a vehicle count called a "share", "tripled" for ×9, a wrong
 * "largest gain".
 *
 * The principle, as in the Excel maker: the MODEL infers meaning; CODE verifies mechanically against the source.
 *
 *   verifyFacts     every figure a slide shows is a record of the facts (a ref is a record found in a cited source), and
 *                   comes with the fact the model read it as: {ref, label, period, unit, quote}. Code looks the record
 *                   up: its period agrees with the fact's, a unit that changes a value (%, a currency, a scale)
 *                   stands in the record or right beside it. The quote is kept as evidence (the record's own sentence
 *                   stands in when it differs); its one test is that it gives the figure itself (quoteGives). A fact
 *                   that fails goes back to the model, or the
 *                   figure is dropped, not the slide. A fact verified once holds for the whole set.
 *   labelFailures   the label and period shown next to a figure are its fact's own: a tile, bar or point shows the
 *                   fact's label (with or without its period), a period in a label or right after a ref in a
 *                   sentence is the fact's period. No guessing at what words mean.
 *   fixRatioWords   doubled, tripled, quadrupled, halved and the largest, smallest, fastest … are checked by code
 *                   against the fact values; a word the values don't bear out, or that no values beside it can
 *                   check, is replaced by a plain one ("rose", "a large"), never left standing.
 */
import {
  ratioWordDoubts,
  readFigures,
  unitSpellings,
  VALUE_KINDS,
} from "@simplesurface/shared/figures";
import type { Facts, FactFigure } from "./facts.js";
import { defineWordsRule } from "../moe-content/rules.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A fact as the model read it, for one figure a slide shows. */
export type DeclaredFact = {
  ref: string;
  label: string;
  period?: string;
  unit?: string;
  /** The exact words of the source the figure is in. */
  quote: string;
};

/**
 * A period as written: a year, a code ("FY25"), or a span written as one ("2013-14", "2015–2023", "FY2024-25"), which
 * is one period, never its first year (job cbc7c18e: "2013-14" was read as 2013). Not a date ("2025-03-14").
 */
const YEARS = String.raw`(?:19|20)\d{2}(?:\s?[–—-]\s?(?:(?:19|20)\d{2}|\d{2})(?![\d/–—-]))?`;
const PERIOD_AT = String.raw`\b(?:FY|CY)\s?'?(?:${YEARS}|\d{2}(?:[–-]\d{2}(?!\d))?)[EF]?\b|\b${YEARS}[EF]?\b`;
const PERIOD = new RegExp(PERIOD_AT, "gi");
/** A period written right after a figure's ref in a sentence: "{ref} in 2024", "{ref} for 2013-14". */
const PERIOD_AFTER = new RegExp(String.raw`^\s*(?:in|for|of|during)\s+(${PERIOD_AT})`, "i");
/** The period written right after a figure ("$24.9bn for 2025–26" → "2025–26"), or null (repair.ts, a rounded title figure). */
export const periodAfter = (after: string): string | null => PERIOD_AFTER.exec(after)?.[1] ?? null;
const normPeriod = (p: string) =>
  p.replace(/\s|'/g, "").replace(/[–—]/g, "-").replace(/[EF]$/i, "").toUpperCase();
/**
 * A two-digit end after a year ("2013-14", "1999-00", "2015-23"): the span's last year, or null when the pair is a
 * year and a month ("2025-03" is March 2025, never 2025 to 2003 or 2103).
 */
const spanEnd = (a: number, end: string): number | null => {
  if (end.length === 4) return Number(end) > a ? Number(end) : null;
  let b = Math.floor(a / 100) * 100 + Number(end);
  if (b <= a) b += 100;
  return b - a <= 20 ? b : null;
};
/** A year and a month written as one ("2025-03"): its year. */
const yearMonth = (p: string) => {
  const m = /^\s*((?:19|20)\d{2})\s?[–—/-]\s?(\d{2})\s*$/.exec(p);
  return m && spanEnd(Number(m[1]), m[2]!) === null ? Number(m[1]) : null;
};
const yearOf = (p: string) => {
  const ym = yearMonth(p);
  if (ym !== null) return ym;
  const m = /(\d{2,4})$/.exec(normPeriod(p));
  if (!m) return null;
  const n = Number(m[1]);
  return n < 100 ? 2000 + n : n;
};
/**
 * The year a period names when it names one only ("2018: November-end to May-end" → 2018, job 1cd99503). None for a
 * part of a year ("2024 H2", "Q1 2025"): a half or a quarter is not its year, nor another half.
 */
const onlyYear = (p: string) => {
  if (/(?:^|[^a-z])(?:H[12]|Q[1-4])(?![0-9])/i.test(p)) return null;
  const ys = p.match(/\b(?:19|20)\d{2}\b/g) ?? [];
  return ys.length === 1 ? Number(ys[0]) : null;
};
/** A span's first and last year: "2013-14", "1999-00", "2015–2023", "late 2022 to September 2025". */
const spanOf = (p: string): [number, number] | null => {
  const m =
    /((?:19|20)\d{2})\s?[–—/-]\s?((?:19|20)\d{2}|\d{2})(?!\d)/.exec(p) ??
    /((?:19|20)\d{2})\b.*?\b(?:to|until|till|through)\b.*?\b((?:19|20)\d{2})\b/i.exec(p);
  if (!m) return null;
  const a = Number(m[1]);
  const b = spanEnd(a, m[2]!);
  return b === null ? null : [a, b];
};
/** A comparison's two years, the later first ("2024 vs 2023" and "2023 vs 2024" → [2024, 2023]). */
const comparisonOf = (p: string): [number, number] | null => {
  const m =
    /((?:19|20)\d{2})\b.*?\b(?:vs\.?|versus|compared (?:with|to)|against|over)\s.*?\b((?:19|20)\d{2})\b/i.exec(
      p
    );
  if (!m) return null;
  const [x, y] = [Number(m[1]), Number(m[2])];
  return [Math.max(x, y), Math.min(x, y)];
};
const yearIn = (p: string) => yearOf(p) ?? onlyYear(p);
/**
 * A period shown (a) is the fact's period (b): the same code or year; a span against a span by both ends ("2015-23" is
 * "2015-2023"); a comparison only by the same comparison (a year of it only through the figure's own record:
 * periodFor). A year and a month only by itself, never by its year or another month. A shown span or comparison never
 * stands for one year, and a shown year meets a span only at its last year, as before.
 */
export const samePeriod = (a: string, b: string) => {
  if (normPeriod(a) === normPeriod(b)) return true;
  if (yearMonth(a) !== null || yearMonth(b) !== null) return false;
  const ca = comparisonOf(a);
  const cb = comparisonOf(b);
  if (ca && cb) return ca[0] === cb[0] && ca[1] === cb[1];
  if (ca) return false;
  if (cb) return false;
  const sa = spanOf(a);
  const sb = spanOf(b);
  if (sa) return !!sb && sa[0] === sb[0] && sa[1] === sb[1];
  const x = yearIn(a);
  const y = yearIn(b);
  return x !== null && y !== null && x === y;
};
/**
 * The period a figure is shown against: its fact's, except that a fact declared for a comparison ("2024 vs 2023") is
 * for the one year its own record gives, if that is one of the two ("25% in 2024 vs 2023", job 572c6d93: 2024;
 * "5.1 in 2023 vs 6.0 in 2024": 2023). A record with no year of its own leaves the comparison, which no one year meets.
 */
const periodFor = (d: DeclaredFact, f: FactFigure): string | undefined => {
  const c = d.period ? comparisonOf(d.period) : null;
  if (!c || !f.period || comparisonOf(f.period)) return d.period;
  const y = yearIn(f.period);
  return y !== null && c.includes(y) ? f.period : d.period;
};
/** A period falls inside a span: its years (a span's both ends, a comparison's both years) are within it. */
const withinSpan = (p: string, span: [number, number]) => {
  const ys = spanOf(p) ?? comparisonOf(p) ?? [yearIn(p)];
  return ys.every((y) => y !== null && y >= span[0] && y <= span[1]);
};

/** A text without its links: "[[9]](https://…)" and a bare address, which may be cut off at the end of a sentence. */
const withoutLinks = (t: string) =>
  t.replace(/\]\(\s*https?:\/\/[^)\s]*\)?/g, "]").replace(/https?:\/\/\S*/g, " ");

const isPercent = (f: FactFigure) => /%|per ?cent/i.test(f.written);

/** Text as compared: markup, citation marks and table pipes out, whitespace collapsed, lower case. */
export const norm = (t: string) =>
  t
    .replace(/\[\d{1,3}\]/g, " ")
    .replace(/[*_`#>|]/g, " ")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The facts a slide declares, by ref (tidy: strings only). */
export function declaredOf(raw: unknown): Map<string, DeclaredFact> {
  const out = new Map<string, DeclaredFact>();
  const list = isObj(raw) && Array.isArray(raw.facts) ? raw.facts : [];
  for (const d of list) {
    if (!isObj(d) || typeof d.ref !== "string") continue;
    const ref = d.ref.replace(/^\{|\}$/g, "").trim();
    out.set(ref, {
      ref,
      label: typeof d.label === "string" ? d.label.trim() : "",
      ...(typeof d.period === "string" && d.period.trim() ? { period: d.period.trim() } : {}),
      ...(typeof d.unit === "string" && d.unit.trim() ? { unit: d.unit.trim() } : {}),
      quote: typeof d.quote === "string" ? d.quote : "",
    });
  }
  return out;
}

const REF_TOKEN = /([A-Za-z]\d+:n\d+)/g;
/** Every ref a slide shows (its declared facts aside). */
function shownRefs(raw: unknown): string[] {
  if (!isObj(raw)) return [];
  const { facts: _facts, from: _from, ...rest } = raw;
  return [...new Set(JSON.stringify(rest).match(REF_TOKEN) ?? [])];
}

/** What became of one declared fact: kept as declared, made by code (none declared), or rejected. */
export type FactVerdict = {
  ref: string;
  written: string;
  declared: Omit<DeclaredFact, "ref"> | null;
  verdict: "ok" | "made by code" | "rejected";
  reason?: string;
  /** The source sentence or row the fact stands on: the record's own words. */
  quote?: string;
};

/** A text's comparable tokens: case, markup, citation marks and dashes out; numbers as plain numerals. */
export function tokens(text: string): string[] {
  const t = text
    .toLowerCase()
    .replace(/\[\d{1,3}\]/g, " ")
    .replace(/[*_`#>|]/g, " ")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[‐‑‒–—―−]/g, "-")
    // Thousands grouped with commas: one numeral. (Spaces are not read as grouping: "June 12 2025" is not 12 202.)
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  return t.match(/\d+(?:\.\d+)?|[\p{L}\p{M}]+|[%$€£₹¥]/gu) ?? [];
}

/** Units that change a value: a per cent, a currency, a scale. Nouns ("cars", "vehicles") are never checked. */
const VALUE_UNITS = new Set([
  "%",
  "percent",
  "pp",
  "$",
  "usd",
  "€",
  "eur",
  "£",
  "gbp",
  "₹",
  "inr",
  "rs",
  "¥",
  "yuan",
  "rmb",
  "cny",
  "jpy",
  "thousand",
  "million",
  "billion",
  "trillion",
  "bn",
  "mn",
  "tn",
  "crore",
  "lakh",
  "x",
]);
/** The same list as a rule (one unit a line): which units a fact's unit is checked for. */
const valueUnits = defineWordsRule("rule:slides.VALUE_UNITS", [...VALUE_UNITS]);
const SAME_UNIT: Record<string, string[]> = {
  "%": ["%", "percent"],
  percent: ["%", "percent"],
  $: ["$", "usd"],
  usd: ["$", "usd"],
  "€": ["€", "eur"],
  eur: ["€", "eur"],
  "£": ["£", "gbp"],
  gbp: ["£", "gbp"],
  "₹": ["₹", "inr", "rs"],
  inr: ["₹", "inr", "rs"],
  billion: ["billion", "bn"],
  bn: ["billion", "bn"],
  million: ["million", "mn", "m"],
  mn: ["million", "mn", "m"],
  trillion: ["trillion", "tn"],
};
const SCALE_WORDS: Record<number, string[]> = {
  1e3: ["thousand"],
  1e5: ["lakh"],
  1e6: ["million", "mn", "m"],
  1e7: ["crore"],
  1e9: ["billion", "bn"],
  1e12: ["trillion", "tn"],
};

/** A scale word as one form: "US$ billions" is checked for "billion", as "US$ billion" is (a plural is never skipped). */
const PLURAL_SCALE = /^(thousand|million|billion|trillion|crore|lakh)s$/;
const unitTokens = (t: string) => tokens(t).map((w) => w.replace(PLURAL_SCALE, "$1"));

/**
 * A declared quote gives its figure (c-dd10/3, round 2: 1,569 declared with "its best post-midterm day in 44 years"):
 * each number the figure is written with stands in the quote, as the figure reader reads both (grouping, minus signs
 * and a trailing % are formatting). A table cell's quote may be its own row and column ("China · 2023"), the address
 * the facts give it. No quote: nothing to hold.
 */
function quoteGives(quote: string, f: FactFigure): boolean {
  if (!quote.trim()) return true;
  if (f.context.includes("·") && norm(quote) === norm(f.context)) return true;
  // As written ("16.43" in "16.43 million") or as its value at another scale ("16,430,000"), as the reader reads both.
  const same = (a: number, b: number) => a === b || Math.abs(a - b) <= Math.abs(b) * 1e-9;
  const want = readFigures(f.written).map((r) => [Math.abs(r.shown), Math.abs(r.value)] as const);
  const have = readFigures(quote, { every: true });
  return want.every(([shown, value]) =>
    have.some((h) => same(Math.abs(h.shown), shown) || same(Math.abs(h.value), value))
  );
}

/** The years or period codes a period names ("end 2023" → 2023; "FY25" → fy25; "Q2 2025" → q2, 2025). */
const periodTokens = (p: string) => tokens(p).filter((t) => /^\d{2}(?:\d{2})?$/.test(t));

/** The unit words a record itself carries: its currency or per cent, and its scale. */
function recordUnits(f: FactFigure): string[] {
  const u = f.unit;
  const unit =
    u === "%"
      ? ["%", "percent"]
      : u
        ? [u.toLowerCase(), ...(SAME_UNIT[u.toLowerCase()] ?? [])]
        : [];
  return [...unit, ...(SCALE_WORDS[f.scale] ?? [])];
}

/**
 * Each figure the slide shows stands on a fact the sources bear out (the model reads the meaning; code looks it up):
 *   - the ref is a record of a cited source (the figure ledger of the facts), so the figure is in the source by
 *     construction; the quote is kept as evidence, and the record's own sentence stands in when it differs;
 *   - a period, when given, agrees with the record's period, or stands in its sentence or its table row and header;
 *   - a unit that changes the value (%, a currency, million, bn, pp, x) is the record's own or stands right beside it.
 * A figure the slide shows with no fact gets one made by code from the record's sentence.
 * Returns the failures, the facts that passed (the caller keeps them for the whole set), and every verdict.
 */
export function verifyFacts(
  raw: unknown,
  facts: Facts,
  /** A slide changed in place: a figure it already showed, read as it was, is not judged again (labelFailures). */
  kept?: KeptWords
): { failures: string[]; verified: DeclaredFact[]; log: FactVerdict[] } {
  const declared = declaredOf(raw);
  const shownLabel = new Map(pairs(raw).map((p) => [p.ref, p.label]));
  const failures: string[] = [];
  const verified: DeclaredFact[] = [];
  const log: FactVerdict[] = [];
  // Tokens are lower case: so is each entry, as the rule test reads it.
  // The shared unit table's value units (rule:units: per cent, points, currency, scale, multiple; F2/G2), with any the
  // Bench adds on rule:slides.VALUE_UNITS.
  const units = new Set(
    [...unitSpellings(VALUE_KINDS), ...valueUnits()].map((u) => u.toLowerCase())
  );
  for (const ref of shownRefs(raw)) {
    const f = facts.figures.get(ref);
    if (!f) continue; // the trace check names a ref the facts don't hold
    const d = declared.get(ref);
    if (!d) {
      if (facts.declared.has(ref)) continue; // verified on another slide
      const made: DeclaredFact = { ref, label: shownLabel.get(ref) ?? "", quote: f.sentence };
      verified.push(made);
      log.push({
        ref,
        written: f.written,
        declared: null,
        verdict: "made by code",
        quote: f.sentence,
      });
      continue;
    }
    const { ref: _r, ...asDeclared } = d;
    const why: string[] = [];
    // A link's address is no evidence of a period ("…installs-by-2028-aira…", "…/files/2023-07/…").
    const near = tokens(`${withoutLinks(f.sentence)} ${withoutLinks(f.context)} ${f.written}`);
    if (d.period) {
      const want = periodTokens(d.period);
      const has = want.length ? want.every((t) => near.includes(t)) : true;
      // A record with no period of its own takes the year its paragraph's lead sentence states (facts.ts leadYears).
      const lead = !f.period && f.leadYears.some((y) => samePeriod(d.period!, y));
      if (!has && !lead && !(f.period && samePeriod(d.period, f.period)))
        why.push(`the sources give it next to no ${d.period}`);
    }
    if (d.unit) {
      // The record's own unit, or right beside the figure: two words either side of it in its sentence, or (a table
      // cell) its column header. Not anywhere in the sentence: "60% … almost 600,000" does not make 600,000 a per cent.
      const hay = unitTokens(f.sentence);
      const fig = unitTokens(f.written);
      let at = -1;
      for (let i = 0; i + fig.length <= hay.length && at < 0; i++)
        if (fig.every((t, k) => hay[i + k] === t)) at = i;
      const beside = [
        ...fig,
        ...recordUnits(f),
        ...(at >= 0 ? hay.slice(Math.max(0, at - 2), at + fig.length + 2) : []),
        ...(f.context.includes("·") ? unitTokens(f.context) : []),
      ];
      for (const u of unitTokens(d.unit).filter((t) => units.has(t))) {
        const forms = SAME_UNIT[u] ?? [u];
        if (!forms.some((x) => beside.includes(x))) {
          why.push(`the sources don't give it in ${d.unit}`);
          break;
        }
      }
    }
    if (!quoteGives(d.quote, f)) why.push(`its quote does not give ${f.written}`);
    if (!d.label) why.push("it has no label");
    if (why.length) {
      // A figure the slide already showed, read as the slide already gave it (its period, label and unit all in its words
      // before the change): the fill's reading of it is not kept, and does not decide the change. A new reading of an old
      // figure ("8,500" called a share in %) is the change's own words, and is judged in full.
      const asWas = keptAs(kept, ref, d.period ? [d.period] : [], [d.label, d.unit ?? ""]);
      if (asWas) kept!.held?.(ref, { of: "rejected", why: why.join("; ") });
      else failures.push(`The fact for ${ref} (${f.written}) is rejected: ${why.join("; ")}`);
      log.push({
        ref,
        written: f.written,
        declared: asDeclared,
        verdict: "rejected",
        reason: why.join("; "),
      });
    } else {
      verified.push({ ...d, quote: f.sentence });
      log.push({ ref, written: f.written, declared: asDeclared, verdict: "ok", quote: f.sentence });
    }
  }
  return { failures, verified, log };
}

/** Every (label, ref) a slide shows: tiles, bars, points, parts, rows. */
function pairs(raw: unknown): { label: string; ref: string }[] {
  const out: { label: string; ref: string }[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    const value = v.value as { ref?: unknown } | undefined;
    if (typeof v.label === "string" && isObj(value) && typeof value.ref === "string")
      out.push({ label: v.label, ref: value.ref });
    Object.values(v).forEach(walk);
  };
  walk((raw as Obj | null)?.blocks);
  return out;
}

/** Every sentence a slide writes. */
function sentencesOf(raw: unknown): string[] {
  if (!isObj(raw)) return [];
  const out: string[] = [];
  const add = (v: unknown) => typeof v === "string" && out.push(v);
  add(raw.headline);
  add(raw.sowhat);
  for (const t of Array.isArray(raw.takeaways) ? raw.takeaways : []) if (isObj(t)) add(t.text);
  for (const t of Array.isArray(raw.findings) ? raw.findings : []) if (isObj(t)) add(t.text);
  return out;
}

const withoutPeriods = (t: string) => norm(t.replace(PERIOD, " ").replace(/[(),·–-]/g, " "));

/**
 * Two different figures in one list (a chart's bars or points, a block's tiles) under the same label: the reader
 * cannot tell them apart (the tester's chart, job 1cd99503: "Nifty 50 total return over following six months" twice).
 */
function sameLabels(raw: unknown, kept?: KeptWords): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (isObj(v)) return Object.values(v).forEach(walk);
    if (!Array.isArray(v)) return;
    const seen = new Map<string, string>();
    for (const x of v) {
      const ref = isObj(x) && isObj(x.value) ? x.value.ref : undefined;
      if (!isObj(x) || typeof x.label !== "string" || typeof ref !== "string") continue;
      const key = norm(x.label);
      const other = seen.get(key);
      // A slide changed in place that already showed both under this label is as it was.
      const asWas = (r: string) => keptAs(kept, r, [], [x.label as string]);
      if (other !== undefined && other !== ref && !(asWas(ref) && asWas(other)))
        out.push(
          `Two figures in one block show the same label ("${x.label}"): give each the words that tell its own fact apart`
        );
      seen.set(key, ref);
    }
    v.forEach(walk);
  };
  walk((raw as Obj | null)?.blocks);
  return out;
}

/** Why a figure a slide already showed would fail its check now (said on the card once the change lands). */
export type KeptNote =
  /** The period the slide gives the figure, which no reading of its source matched. */
  | { of: "period"; shown: string }
  | { of: "label" }
  | { of: "rejected"; why: string }
  | { of: "source" };

/**
 * What a slide already said before a change to it (walk 5 Nov, Check B), figure by figure: for a ref whose figure the
 * slide's words already show, each clause that figure sat in there (its words from the figure before it to the figure
 * after it, in its own sentence). A check judges only the words the change writes: a figure the slide already showed,
 * with the period and label its own clause gave it, never fails the change. A period or label found elsewhere on the
 * slide never counts (re-dating "US$26.60 billion in 2024" to the 2033 of another figure on it is judged). What its
 * check would say of a kept figure goes to `held`, so the card can name it.
 */
export type KeptWords = {
  clausesOf: (ref: string) => readonly string[];
  held?: (ref: string, note: KeptNote) => void;
};

/** The slide already showed this figure (the trace check reads no more than that). */
export const keptRef = (kept: KeptWords | undefined, ref: string) => !!kept?.clausesOf(ref).length;

/**
 * The slide already gave this figure, in one clause of its own, every one of these periods and these words (a label, a
 * unit): it is as it was.
 */
const keptAs = (
  kept: KeptWords | undefined,
  ref: string,
  periods: readonly string[],
  words: readonly string[] = []
) =>
  !!kept?.clausesOf(ref).some((clause) => {
    const had = [...clause.matchAll(PERIOD)].map((m) => m[0]);
    return (
      periods.every((p) => had.some((h) => samePeriod(h, p))) &&
      words.every((w) => !w.trim() || norm(clause).includes(norm(w)))
    );
  });

/** The label and period shown next to each figure are its fact's own (declared here, or verified on another slide). */
export function labelFailures(raw: unknown, facts: Facts, kept?: KeptWords): string[] {
  const own = declaredOf(raw);
  const factOf = (ref: string) => own.get(ref) ?? facts.declared.get(ref);
  const out: string[] = [];
  for (const p of pairs(raw)) {
    const d = factOf(p.ref);
    const f = facts.figures.get(p.ref);
    if (!d || !f) continue;
    const shown = withoutPeriods(p.label);
    const label = withoutPeriods(d.label);
    const periods = [...p.label.matchAll(PERIOD)].map((m) => m[0]);
    // A figure the slide already showed under this very label, its periods with it, is as it was.
    const asWas = keptAs(kept, p.ref, periods, [p.label]);
    const period = periodFor(d, f);
    // The label is checked against the fact this slide declares; another slide may name the same figure its own way.
    if (own.has(p.ref) && shown && label && !shown.includes(label) && !label.includes(shown)) {
      if (asWas) kept!.held?.(p.ref, { of: "label" });
      else
        out.push(
          `"${p.label}" is not the label of ${f.written}'s fact ("${d.label}"): show the fact's own label`
        );
    }
    // A label's periods are read as one ("2024 vs 2022", "Late 2022 to Sep 2025"): every one of them is the fact's.
    const all = [...p.label.matchAll(PERIOD)];
    const shownPeriod = all.length
      ? p.label.slice(all[0]!.index, all.at(-1)!.index + all.at(-1)![0].length)
      : "";
    if (periods.length && !(period && samePeriod(shownPeriod, period))) {
      if (asWas) kept!.held?.(p.ref, { of: "period", shown: periods.join(", ") });
      else
        out.push(
          `"${p.label}" shows ${f.written} for ${periods.join(", ")}, but its fact is for ${d.period ?? "no period"}`
        );
    }
  }
  // A chart or table titled with a period shows that period's figures (re-proof s8: titled 2024, 2025 values).
  for (const b of isObj(raw) && Array.isArray(raw.blocks) ? raw.blocks : []) {
    if (!isObj(b) || typeof b.title !== "string") continue;
    const titled = [...b.title.matchAll(PERIOD)].map((m) => m[0]);
    if (titled.length !== 1) continue; // two periods ("2024 vs 2025") name no one period
    // A span ("2019-2025", "FY2024-25") covers many: each figure's period falls inside it.
    const span = spanOf(titled[0]!);
    const fits = (p: string) => (span ? withinSpan(p, span) : samePeriod(p, titled[0]!));
    const { title: _t, ...data } = b;
    for (const r of new Set(JSON.stringify(data).match(/[A-Za-z]\d+:n\d+/g) ?? [])) {
      const d = factOf(r);
      const f = facts.figures.get(r);
      const period = d && f ? periodFor(d, f) : undefined;
      if (period && f && !fits(period) && keptAs(kept, r, titled))
        kept!.held?.(r, { of: "period", shown: titled[0]! });
      else if (period && f && !fits(period))
        out.push(
          `"${b.title}" is titled ${titled[0]}, but it shows ${f.written}, which is for ${d?.period ?? period}: title it with its figures' period`
        );
    }
  }
  for (const text of sentencesOf(raw))
    for (const m of text.matchAll(/\{([A-Za-z]\d+:n\d+)\}/g)) {
      const d = factOf(m[1]!);
      const f = facts.figures.get(m[1]!);
      if (!d || !f) continue;
      const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 24);
      const p = PERIOD_AFTER.exec(after)?.[1];
      const period = periodFor(d, f);
      if (p && !(period && samePeriod(p, period)) && keptAs(kept, m[1]!, [p]))
        kept!.held?.(m[1]!, { of: "period", shown: p });
      else if (p && !(period && samePeriod(p, period)))
        out.push(
          `The words give ${f.written} for ${p}; its fact is for ${d.period ?? "no period"}`
        );
    }
  out.push(...sameLabels(raw, kept));
  return [...new Set(out)];
}

/* ── Ratio and comparison words ────────────────────────────────────── */

/** The ratio words a slide may carry, and the plain word a failing one is made (the check itself is shared). */
const RATIO_WORDS: { re: RegExp; plain: string }[] = [
  { re: /\b(?:more than doubled|doubled|two-?fold)\b/i, plain: "rose" },
  { re: /\b(?:tripled|trebled|three-?fold)\b/i, plain: "rose" },
  { re: /\b(?:quadrupled|four-?fold)\b/i, plain: "rose" },
  { re: /\bhalved\b/i, plain: "fell" },
];
const SUPER: { re: RegExp; plain: string; max: boolean }[] = [
  { re: /\bthe (largest|biggest|highest|fastest|greatest)\b/i, plain: "a $1", max: true },
  { re: /\bthe (smallest|lowest|slowest)\b/i, plain: "a $1", max: false },
];
const POSITIVE: Record<string, string> = {
  largest: "large",
  biggest: "big",
  highest: "high",
  fastest: "fast",
  greatest: "great",
  smallest: "small",
  lowest: "low",
  slowest: "slow",
};

/** A sentence with its ratio and comparison words checked against the figures; what fails is made plain. */
function fixSentence(text: string, raw: unknown, facts: Facts, did: string[]): string {
  let out = text;
  // The sentence as it reads with its figures in place of their refs: the shared check (figures/ratio.ts) reads it.
  const spoken = text.replace(
    /\{([A-Za-z]\d+:n\d+)\}/g,
    (whole, ref: string) => facts.figures.get(ref)?.written ?? whole
  );
  for (const d of ratioWordDoubts(spoken)) {
    const r = RATIO_WORDS.find((x) => x.re.test(d.word));
    if (!r) continue;
    out = out.replace(r.re, r.plain);
    did.push(
      d.ratio === null
        ? `"${d.word}" had no two figures beside it to check: made "${r.plain}"`
        : `"${d.word}" for ×${d.ratio.toFixed(1)}: made "${r.plain}"`
    );
  }
  for (const s of SUPER) {
    const m = s.re.exec(out);
    if (!m) continue;
    // Checkable when the sentence names one of the slide's labelled figures and the others share its unit.
    const ps = pairs(raw)
      .map((p) => ({ ...p, f: facts.figures.get(p.ref) }))
      .filter((p): p is { label: string; ref: string; f: FactFigure } => !!p.f);
    const named = ps.find(
      (p) =>
        p.label &&
        new RegExp(`\\b${p.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(out)
    );
    const peers = named ? ps.filter((p) => isPercent(p.f) === isPercent(named.f)) : [];
    const ok =
      named &&
      peers.length >= 2 &&
      (s.max
        ? peers.every((p) => p.f.value <= named.f.value)
        : peers.every((p) => p.f.value >= named.f.value));
    if (ok) continue;
    const word = m[1]!.toLowerCase();
    out = out.replace(s.re, `a ${POSITIVE[word] ?? word}`);
    did.push(
      named
        ? `"${m[0]}" is not borne out by the figures: made plain`
        : `"${m[0]}" had no figures to check it against: made plain`
    );
  }
  return out;
}

/** The slide with its ratio and comparison words checked; `did` says what code changed. */
export function fixRatioWords(raw: unknown, facts: Facts): { slide: unknown; did: string[] } {
  if (!isObj(raw)) return { slide: raw, did: [] };
  const s = JSON.parse(JSON.stringify(raw)) as Obj;
  const did: string[] = [];
  const fix = (o: Obj, k: string) => {
    if (typeof o[k] === "string") o[k] = fixSentence(o[k] as string, s, facts, did);
  };
  fix(s, "headline");
  fix(s, "sowhat");
  for (const list of ["takeaways", "findings"])
    for (const t of Array.isArray(s[list]) ? (s[list] as unknown[]) : [])
      if (isObj(t)) fix(t, "text");
  return { slide: s, did };
}

/* ── Comparison words against the figures (a doubt, never a failure) ── */

/** A comparison the figures do not bear out, for the job's trace: said in plain words, never on a slide. */
export type Doubt = { text: string; why: string };

const MORE_THAN =
  /\b(?:more|greater|higher|larger|bigger|faster|stronger|wider) than\b|\b(?:outpaced|outpaces|outpacing|outgrew|outgrows|exceeded|exceeds)\b/i;
const LESS_THAN =
  /\b(?:less|fewer|lower|smaller|slower|weaker|narrower) than\b|\b(?:trailed|trails|lagged|lags)\b/i;
/** "more than 60,000" is a quantity; a comparison names another figure ("than the 27% rise") or has two beside it. */
const QUANTITY_WORD = /\b(?:more|less|fewer|greater|higher|lower|larger|smaller|bigger) than\b/i;
const GENERIC = new Set(
  "the a an of in on for to by and or with at as its from total share size value growth rate rise annual year years number".split(
    " "
  )
);
const generic = defineWordsRule("rule:slides.GENERIC", [...GENERIC]);
const contentWords = (t: string, common: ReadonlySet<string>) =>
  tokens(t.replace(/\{[^}]*\}/g, " "))
    .filter((w) => /^\p{L}{3,}$/u.test(w) && !common.has(w))
    .map((w) => w.replace(/s$/, ""));

/** Every text a reader sees in the slide's words, and in its points. */
function wordsOf(raw: unknown): string[] {
  const out = sentencesOf(raw);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!isObj(v)) return;
    if (typeof v.text === "string" && typeof v.heading === "string") out.push(v.text);
    Object.values(v).forEach(walk);
  };
  walk(isObj(raw) ? raw.blocks : null);
  return out;
}

/**
 * A comparison word ("less than", "more than the", "faster than", "outpaced") between two figures that the values do not
 * bear out: "Applications grew less than the 27% rise" when applications grew 36%. The figure on the left is the last
 * one before the word, else the one the slide declares for the subject's words (exactly one by label). Only figures of
 * one kind (both per cents, or both the same unit) are compared. Log-only: a doubt for the job's trace, no failure.
 */
export function comparisonDoubts(raw: unknown, facts: Facts): Doubt[] {
  const own = declaredOf(raw);
  const out: Doubt[] = [];
  const common = new Set(generic().map((w) => w.toLowerCase()));
  const spoken = (t: string) =>
    t.replace(/\{([A-Za-z]\d+:n\d+)\}/g, (w, r: string) => facts.figures.get(r)?.written ?? w);
  for (const text of wordsOf(raw))
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      const m = MORE_THAN.exec(sentence) ?? LESS_THAN.exec(sentence);
      if (!m) continue;
      const more = MORE_THAN.test(m[0]);
      const before = sentence.slice(0, m.index);
      const after = sentence.slice(m.index + m[0].length);
      const right = /\{([A-Za-z]\d+:n\d+)\}/.exec(after)?.[1];
      if (!right) continue;
      const lefts = [...before.matchAll(/\{([A-Za-z]\d+:n\d+)\}/g)].map((x) => x[1]!);
      let left = lefts.at(-1);
      if (!left) {
        // One figure in the sentence: a quantity word ("more than 60,000") is not a comparison unless "than the …".
        if (QUANTITY_WORD.test(m[0]) && !/^\s*(?:the|that|its|their)\b/i.test(after)) continue;
        const subject = new Set(contentWords(before, common));
        const named = (list: readonly DeclaredFact[]) =>
          new Set(
            list
              .filter(
                (d) => d.ref !== right && contentWords(d.label, common).some((w) => subject.has(w))
              )
              .map((d) => d.ref)
          );
        // The slide's own figures first; another slide's only when this slide's name none.
        let found = named([...own.values()]);
        if (!found.size) found = named([...facts.declared.values()]);
        if (found.size !== 1) continue;
        left = [...found][0];
      }
      const a = left ? facts.figures.get(left) : undefined;
      const b = facts.figures.get(right);
      if (!a || !b || a.key === b.key) continue;
      if (isPercent(a) !== isPercent(b) || (a.unit ?? "") !== (b.unit ?? "") || a.scale !== b.scale)
        continue;
      if (more ? a.value > b.value : a.value < b.value) continue;
      out.push({
        text: spoken(sentence).trim(),
        why: `${a.written} is not ${more ? "more" : "less"} than ${b.written}`,
      });
    }
  return out;
}

/**
 * A line for the analyst in plain words: a fact's rejection said in source terms ("the sources give 11 million next to
 * no 2025"), figure refs as the figures, item ids out. Never "R3:n1".
 */
export function plainLine(text: string, facts: Facts): string {
  const written = (r: string) => facts.figures.get(r)?.written ?? "a figure";
  return text
    .replace(
      /The fact for ([A-Za-z]\d+:n\d+) \(([^)]*)\) is rejected: (.*)$/,
      (_m, _r: string, w: string, why: string) =>
        why.replace(/\bit\b/, w).replace(/^the sources/, "the sources")
    )
    .replace(/\s*\(\s*\{?[A-Za-z]\d+:n\d+\}?\s*\)/g, "")
    .replace(/\{?([A-Za-z]\d+:n\d+)\}?\s*\(([^)]*)\)/g, (_m, _r: string, w: string) => w)
    .replace(/\{([A-Za-z]\d+:n\d+)\}/g, (_m, r: string) => written(r))
    .replace(/\b([A-Z]\d+:n\d+)\b/g, (_m, r: string) => written(r))
    .replace(/\s*\(?\b(?:in|per|see)?\s*\b[A-Z]\d+\.[pt]\d+\b\)?/g, "")
    .replace(/\s+([.,;:)])/g, "$1")
    .replace(/[,;:]+(?=[.!?]|$)/g, "")
    .trim();
}
