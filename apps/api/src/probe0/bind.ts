// P4 bind (PROBE-0-BRIEF-2026-09-24.md §8 "The identity check for probe-0", §12 step 6).
//
// Binds each candidate to a period, region, entity (trade lanes), measure (+ sub-type), sign
// (+ direction), unit, currency and forecast marker, purely from the candidate's own text
// context (its clause, sentence, and table row/header/caption when it is a table_row) and the
// registry -- never from a specific field. check.ts compares these bound tokens against one
// field's identity to get each dimension's state (ok/mismatch/absent/ambiguous).
//
// Scope: §8.2's "Patterns first" lists about a dozen phrasings. This implements the ones the
// §8 trap list actually exercises (from/to with periods, "in/for/during P", "P: A", "A (P)",
// "by A", the level/share/growth cue phrases, and the sign-word-to-nearest-number rule) rather
// than a fully general pattern grammar with no test behind the untested cases.
import type { Passage, Bound, Dim, Candidate } from "./types.js";
import type { NumberCandidateDraft, DecimalConvention } from "./numbers.js";
import { extractCandidates, MINUS_SIGNS } from "./numbers.js";
import type { Registry } from "./plan.js";
import { splitCells, sentenceSpanAt, headingsIn } from "./cut.js";
import {
  EN_ONLY,
  PACKS,
  fiscalYearLabel,
  isFiscalYearToken,
  isOtherPeriod,
  isQuarterToken,
  type LangPack,
} from "./lang.js";
import { vocabOf, caseUnclearToken, type Vocab } from "./vocab.js";
// 2026-09-25 (topic-independent check layer): every language word (clause cuts, period, sign,
// forecast and measure phrases) comes from lang.ts's packs for the registry's languages, and every
// topic word (units, currencies, scale, sign words, share clauses) from the registry via vocab.ts.
// Nothing in this file names a topic.

export type CandidateBind = {
  period: Bound;
  region: Bound;
  entityFrom: Bound;
  entityTo: Bound;
  measure: Bound & { subType?: string };
  sign: Bound & { dir?: 1 | -1 };
  unit: Bound;
  currency: Bound;
  forecast: "forecast" | "actual" | "none";
  scale?: { word: string; factor: number };
  /** F2: the number is one end of a range ("25–30 percent") -- never a value. */
  range?: boolean;
  /** Fix 4: rolling or part-year wording in the number's concept clause (or table context), as
   *  written ("les douze derniers mois", "year to date") -- never a full year. */
  partYear?: string;
};

/** Page-level context a candidate may fall back on (§8.3 "... or page title"; R3). */
export type PageContext = { title?: string };

export type Span = { text: string; start: number; end: number };
/** Where a candidate is bound (2026-09-25 fix): its OWN sentence inside the passage window, or
 *  for a table row its OWN cell -- never the whole ~600-character window or the whole row. The
 *  table analogue of "the sentence" is the row label plus this cell's column header (§8.4). */
export type BindContext = {
  clauses: Span[];
  clause: Span;
  sentenceText: string;
  heading?: string;
  sentenceStart?: number;
};

export function contextFor(
  passage: Passage,
  pos: number,
  packs: readonly LangPack[] = EN_ONLY
): BindContext {
  if (passage.kind === "table_row") {
    const span = cellSpans(passage.text).find((s) => pos >= s.start && pos < s.end) ?? {
      start: 0,
      end: passage.text.length,
    };
    const clause = {
      text: passage.text.slice(span.start, span.end),
      start: span.start,
      end: span.end,
    };
    const sentenceText = [passage.rowLabel ?? "", columnHeaderFor(passage, pos) ?? ""]
      .filter(Boolean)
      .join(" | ");
    return {
      clauses: [clause],
      clause,
      sentenceText,
      ...(passage.heading ? { heading: passage.heading } : {}),
    };
  }
  const span = sentenceSpanAt(passage.text, pos);
  const sentenceText = passage.text.slice(span.start, span.end);
  const clauses = splitClauses(sentenceText, packs).map((c) => ({
    ...c,
    start: c.start + span.start,
    end: c.end + span.start,
  }));
  const inPassage = headingsIn(passage.text).filter((h) => h.at < span.start);
  const heading = inPassage.length ? inPassage[inPassage.length - 1]!.text : passage.heading;
  return {
    clauses,
    clause: clauseAt(clauses, pos),
    sentenceText,
    sentenceStart: span.start,
    ...(heading ? { heading } : {}),
  };
}

/** §8.1: split at ";", ", " (comma+space -- a thousands comma is never followed by a space),
 *  and before each language's conjunctions (lang.ts clauseCut: "while", "whereas", "tandis que"). */
export function splitClauses(
  text: string,
  packs: readonly LangPack[] = EN_ONLY
): { text: string; start: number; end: number }[] {
  const cuts = new Set<number>([0, text.length]);
  for (const m of text.matchAll(/;|, /g)) cuts.add(m.index! + m[0].length);
  for (const pack of packs) for (const m of text.matchAll(pack.clauseCut)) cuts.add(m.index!);
  const points = [...cuts].sort((a, b) => a - b);
  const clauses: { text: string; start: number; end: number }[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    if (end > start) clauses.push({ text: text.slice(start, end), start, end });
  }
  return clauses.length ? clauses : [{ text, start: 0, end: text.length }];
}

export function clauseAt(clauses: { text: string; start: number; end: number }[], pos: number) {
  return clauses.find((c) => pos >= c.start && pos < c.end) ?? clauses[clauses.length - 1]!;
}

/** Fix 3 (CTPO 2026-09-25): a sentence passage's CONCEPT clause around `pos` -- its sentence cut
 *  only where a new subject starts: ";" and each language's subjectCut ("while", "whereas", "but",
 *  ", and" + a word; "tandis que", "alors que", "contre", "mais", ", et" + a word). Wider than
 *  contextFor's clause, which also ends at every ", ". Offsets are the passage's. */
export function conceptClauseAt(
  passage: Passage,
  pos: number,
  packs: readonly LangPack[] = EN_ONLY
): Span {
  const span = sentenceSpanAt(passage.text, pos);
  const sentence = passage.text.slice(span.start, span.end);
  const cuts = new Set<number>([0, sentence.length]);
  for (const m of sentence.matchAll(/;/g)) cuts.add(m.index! + 1);
  for (const pack of packs) for (const m of sentence.matchAll(pack.subjectCut)) cuts.add(m.index!);
  const points = [...cuts].sort((a, b) => a - b);
  const at = pos - span.start;
  for (let i = 0; i < points.length - 1; i++) {
    if (at >= points[i]! && at < points[i + 1]!) {
      return {
        text: sentence.slice(points[i], points[i + 1]),
        start: span.start + points[i]!,
        end: span.start + points[i + 1]!,
      };
    }
  }
  return { text: sentence, start: span.start, end: span.end };
}

export type TokenSpan = { word: string; start: number; end: number; surface: string };

const TOKEN_RE_CACHE = new Map<string, RegExp>(); // compiled once per word and case mode (bind runs per candidate)
function tokenRegex(w: string, exact: boolean): RegExp {
  const key = `${exact ? "g" : "gi"}|${w}`;
  let re = TOKEN_RE_CACHE.get(key);
  if (!re) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // \b only fires at a transition between a word (\w) and non-word character, so it is a
    // no-op (matches nothing) directly next to a symbol-only token like "%" that has no word
    // character on either side ("3,5 % on" -- both neighbours of "%" are spaces). Only add \b
    // on a side that actually starts/ends with a word character.
    const left = /^[\w]/.test(w) ? "\\b" : "";
    // A one-letter exact-case word (a currency amount's scale: "M" in "500 M€", "k") must be
    // followed by a real non-letter: the unit window is clipped at 30 characters, and a clipped
    // "... de m" is the first letter of "médicaments", not "million". Only a registry with a
    // currency-amount unit family has such words (vocab.ts unitExactCase).
    const oneLetter = exact && /^\p{L}$/u.test(w);
    const right = oneLetter ? "(?=[^\\p{L}\\d_])" : /[\w]$/.test(w) ? "\\b" : "";
    re = new RegExp(`${left}${escaped}${right}`, oneLetter ? "gu" : exact ? "g" : "gi");
    TOKEN_RE_CACHE.set(key, re);
  }
  return re; // matchAll() clones a global regex, so sharing one instance is safe
}

/** Every occurrence in `text` of a word from `words` (whole-word, case-insensitive unless
 *  `exactCase(word)` says otherwise), with its position and the text as written; longest match
 *  wins at a given position: "t" alone does not also count when "USD/t" or "Mio. t" already
 *  covers that same span (both end in a boundary-preceded "t", which a naive per-word scan would
 *  double-count as ambiguous). */
export function findTokenSpans(
  text: string,
  words: string[],
  exactCase?: (word: string) => boolean
): TokenSpan[] {
  const matches: TokenSpan[] = [];
  for (const w of words) {
    for (const m of text.matchAll(tokenRegex(w, Boolean(exactCase?.(w)))))
      matches.push({ word: w, start: m.index!, end: m.index! + m[0].length, surface: m[0] });
  }
  return matches.filter(
    (m) =>
      !matches.some(
        (o) => o !== m && o.start <= m.start && o.end >= m.end && o.end - o.start > m.end - m.start
      )
  );
}

/** The distinct words from `words` found in `text` (findTokenSpans without the positions). */
export function findTokens(text: string, words: string[]): string[] {
  return [...new Set(findTokenSpans(text, words).map((m) => m.word))];
}

/** F5c (2026-09-25): a concept word (cue, confusable, cost-share component, other-product) also
 *  matches its simple plural or singular form -- the registry writes one ("gas price"), a source
 *  writes the other ("gas prices"). Generic, no per-word list: only an optional/removable
 *  trailing "s" on the word's own last letter (a later round moves cues into a registry, where a
 *  richer rule can live if this one proves too narrow). Deliberately its own function rather than
 *  a mode on tokenRegex/findTokens: those also match region, unit and currency words, where a
 *  bare trailing-"s" toggle is wrong (an exact-case acronym like region word "US" must never
 *  gain one, or it stops matching "US" at all -- see isAcronym's "g" flag). */
const CONCEPT_TOKEN_RE_CACHE = new Map<string, RegExp>();
function conceptTokenRegex(w: string): RegExp {
  let re = CONCEPT_TOKEN_RE_CACHE.get(w);
  if (!re) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const stem = /s$/i.test(escaped) ? escaped.slice(0, -1) : escaped;
    const left = /^[\w]/.test(w) ? "\\b" : "";
    const right = /[\w]$/.test(w) ? "\\b" : "";
    re = new RegExp(`${left}${stem}s?${right}`, "gi");
    CONCEPT_TOKEN_RE_CACHE.set(w, re);
  }
  return re;
}
/** Concept cue/confusable/component/other-product words: same contract as findTokens, plural-
 *  or singular-tolerant (F5c). */
export function findConceptTokens(text: string, words: string[]): string[] {
  return [...new Set(findConceptSpans(text, words).map((m) => m.word))];
}
/** findConceptTokens with each occurrence's position (fix 3 measures a cue's distance to a number). */
export function findConceptSpans(text: string, words: string[]): TokenSpan[] {
  const matches: TokenSpan[] = [];
  for (const w of words)
    for (const m of text.matchAll(conceptTokenRegex(w)))
      matches.push({ word: w, start: m.index!, end: m.index! + m[0].length, surface: m[0] });
  return matches.filter(
    (m) =>
      !matches.some(
        (o) => o !== m && o.start <= m.start && o.end >= m.end && o.end - o.start > m.end - m.start
      )
  );
}

/** §8.3's "otherwise" fallback for a token dimension: exactly one match in the clause -> bound;
 *  2+ -> ambiguous; none -> the same test on the sentence; none there -> the caption, then (only
 *  when `page` is given: period and region) the heading, then the page title -- each of those
 *  three only if it names exactly one; the first of them that names any decides; else absent. */
export function scanFallback(
  words: string[],
  clauseText: string,
  sentenceText: string,
  caption: string | undefined,
  opts: {
    page?: { heading?: string; title?: string };
    canon?: (word: string) => string;
    find?: (text: string) => string[];
  } = {}
): Bound {
  const { page, canon } = opts;
  const find = opts.find ?? ((t: string) => findTokens(t, words));
  const found = (t: string) => distinctByMeaning(find(t), canon);
  const inClause = found(clauseText);
  if (inClause.length === 1) return { state: "bound", token: inClause[0], via: "clause" };
  if (inClause.length >= 2) return { state: "ambiguous", via: "clause" };
  const inSentence = found(sentenceText);
  if (inSentence.length === 1) return { state: "bound", token: inSentence[0], via: "sentence" };
  if (inSentence.length >= 2) return { state: "ambiguous", via: "sentence" };
  return outerLevels([caption, page?.heading, page?.title], found);
}

/** Ambiguity is counted by MEANING, not by alias word (2026-09-25 fix): "Worldwide" + "Global"
 *  are one region, "TTF" + "natural gas" one measure cue, "€" + "EUR" one currency. The first
 *  word seen stands for its group. Without `canon`, every distinct word counts. */
export function distinctByMeaning(words: string[], canon?: (word: string) => string): string[] {
  if (!canon) return words;
  const byKey = new Map<string, string>();
  for (const w of words) if (!byKey.has(canon(w))) byKey.set(canon(w), w);
  return [...byKey.values()];
}

const OUTER_VIA = ["caption", "heading", "page"] as const;
/** Caption -> heading -> page title (§8.3, R3): the first level that names any token decides --
 *  bound when it names exactly one, absent when it names several (never falls further out past a
 *  level that already disagrees with itself). */
function outerLevels(texts: (string | undefined)[], tokensOf: (text: string) => string[]): Bound {
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i];
    if (!text) continue;
    const found = tokensOf(text);
    if (found.length === 1) return { state: "bound", token: found[0], via: OUTER_VIA[i] };
    if (found.length >= 2) return { state: "absent" };
  }
  return { state: "absent" };
}

const REGION_WORDS = (registry: Registry): { canonical: string; word: string }[] => {
  const out: { canonical: string; word: string }[] = [];
  for (const [canonical, words] of Object.entries(registry.regions)) {
    for (const w of words) out.push({ canonical, word: w });
  }
  for (const w of registry.otherRegions) out.push({ canonical: `other:${w}`, word: w });
  return out;
};

function bindRegionOrEntitySlot(
  clauseText: string,
  sentenceText: string,
  caption: string | undefined,
  registry: Registry,
  page?: { heading?: string; title?: string }
): Bound {
  const all = REGION_WORDS(registry);
  const words = all.map((r) => r.word);
  return scanFallback(words, clauseText, sentenceText, caption, {
    page,
    canon: (w) => regionCanonical(w, registry),
    find: (t) => findRegionTokens(t, words),
  });
}

/** Region words as written (S1, 2026-09-25): an all-caps acronym ("US", "USA", "U.S.", "EU", "UK",
 *  "APAC") matches only in capitals, so the pronoun "us" is never the United States; and "US" in
 *  the currency "US$" is not a region mention. */
const isAcronym = (w: string) => !/[a-z]/.test(w) && (w.match(/[A-Z]/g) ?? []).length >= 2;
export function findRegionTokens(text: string, words: string[]): string[] {
  const spans = findTokenSpans(text, words, isAcronym).filter(
    (m) => !(m.word === "US" && text[m.end] === "$")
  );
  return [...new Set(spans.map((m) => m.word))];
}

/** S4 (CTPO 2026-09-25): the page title may supply the region only when the number's own sentence
 *  or cell names no region-LIKE entity either -- a group of countries or states the registry has no
 *  word for ("OECD countries", "member states", "the region"). The run's "49.5 Mn tonnes (2025,
 *  CEPI countries)" took "Global" from its page title; CEPI countries are now Europe (registry),
 *  and an unlisted group now blocks the title instead of being overruled by it. */
function titleIfNoRegionLike(
  ownContext: string,
  title: string | undefined,
  packs: readonly LangPack[]
): string | undefined {
  return title && !packs.some((p) => p.regionLike.test(ownContext)) ? title : undefined;
}

/** S6 (CTPO 2026-09-25): "the previous year" / "last year" / "a year earlier" (or quarter) in the
 *  number's own clause is that number's period only when it resolves exactly -- against the one
 *  period of that kind stated elsewhere in its sentence (previous year = that year - 1); otherwise
 *  the period is unresolved (ambiguous -> rejected). A comparison base ("up 3% on last year",
 *  "than the previous year") is not the number's period and is ignored. The run's "(-1.0%)" of
 *  "increased by 2.1% in 2025, in contrast with the decline observed during the previous year
 *  (-1.0%)" was bound to 2025; it is 2024's. */
function relativePeriod(
  clauseText: string,
  sentenceText: string,
  packs: readonly LangPack[]
): Bound | null {
  let m: RegExpExecArray | null = null;
  let pack: LangPack | undefined;
  for (const p of packs) {
    m = p.relativePeriod.exec(clauseText);
    if (m) {
      pack = p;
      break;
    }
  }
  if (!m || !pack) return null;
  if (pack.comparisonBefore.test(clauseText.slice(0, m.index))) return null; // a comparison base
  const kind = pack.relativeKind(m);
  const anchors = distinctRaw(
    periodTokensTyped(sentenceText, packs).filter((t) => t.kind === kind)
  );
  if (anchors.length !== 1) return { state: "ambiguous", via: "relative" };
  if (kind === "year")
    return { state: "bound", token: String(Number(anchors[0]) - 1), via: "relative" };
  const qm = /^Q(\d) (\d{4})$/.exec(normalizeQuarter(anchors[0]!));
  if (!qm) return { state: "ambiguous", via: "relative" };
  const q = Number(qm[1]);
  const y = Number(qm[2]);
  return { state: "bound", token: q === 1 ? `Q4 ${y - 1}` : `Q${q - 1} ${y}`, via: "relative" };
}

/* ── Period ──────────────────────────────────────────────────────────
 * Patterns first (§8.2): "from A (in P1) to B (in P2)"; "A in/for/during P"; "P: A"; "A (P)".
 * Recognised on the candidate's own clause, anchored at the candidate's position. */
const YEAR_TOKEN = /\b(19|20)\d{2}\b/;
// Quarter spellings ("Q3 2026", "3Q26", "third quarter of 2026"; "T3 2026" in French) and the
// "other" periods §8 lists as a mismatch for a year or quarter field (H1, YTD, a month, LTM,
// "Jan-Aug") are each language's own (lang.ts quarter / otherPeriod).
const ORDINAL_INDEX: Record<string, string> = {
  first: "1",
  second: "2",
  third: "3",
  fourth: "4",
  "1st": "1",
  "2nd": "2",
  "3rd": "3",
  "4th": "4",
};

/** "Q3-2025", "Q2-25", "3Q26", "Q3 2026", "third quarter of 2026" (or a French spelling, lang.ts
 *  quarterNumber) -> "Q3 2026" (one spelling, so check.ts compares meaning, not text, and two
 *  spellings of one quarter are not "two periods"). */
export function normalizeQuarter(token: string): string {
  const t = token.trim();
  const ordinal = /^(first|second|third|fourth|1st|2nd|3rd|4th)\s+quarter/i.exec(t);
  const english = ordinal
    ? ORDINAL_INDEX[ordinal[1]!.toLowerCase()]
    : (/^([1-4])Q/i.exec(t)?.[1] ?? /Q([1-4])/i.exec(t)?.[1]);
  const q =
    english ??
    Object.values(PACKS)
      .map((p) => p.quarterNumber?.(t))
      .find(Boolean);
  const y = /(\d{2,4})\s*$/.exec(t)?.[1] ?? "";
  return `Q${q} ${y.length === 2 ? `20${y}` : y}`;
}

/** Every period token in `text`, typed and without double counting (the year inside "Q2 2026"
 *  is part of that quarter, not a second period). */
function periodTokensIn(text: string, packs: readonly LangPack[]): string[] {
  return distinctRaw(periodTokensTyped(text, packs));
}

export type PeriodKind = "year" | "quarter" | "fiscal_year" | "other";
/** Classifies an already-bound period token string (never re-scans free text -- use
 *  periodTokensTyped for that). "2026e"/"2026F" (a forecast marker) are still a plain year for
 *  period-granularity purposes; the forecast-ness is handled separately (bindForecast). A token is
 *  classified against every language's spellings: a bound token is one language's own form. */
export function classifyPeriodToken(token: string): PeriodKind {
  if (isOtherPeriod(token)) return "other";
  if (isQuarterToken(token)) return "quarter";
  // A fiscal-year spelling (lang.ts en-in): one fiscal year, or a span of several ("FY21-25").
  if (isFiscalYearToken(token)) return fiscalYearLabel(token) ? "fiscal_year" : "other";
  return "year";
}

type TypedPeriodToken = { raw: string; kind: PeriodKind; start: number; end: number };
function overlapsAny(spans: [number, number][], start: number, end: number): boolean {
  return spans.some(([s, e]) => start < e && end > s);
}
/** Every period-ish token in `text`, "other" phrases first so a bare year embedded in one of
 *  them ("September 2026") is not also counted as a separate, distinct year token. */
function periodTokensTyped(text: string, packs: readonly LangPack[]): TypedPeriodToken[] {
  const out: TypedPeriodToken[] = [];
  const claimed: [number, number][] = [];
  for (const pack of packs) {
    for (const m of text.matchAll(pack.otherPeriod)) {
      if (overlapsAny(claimed, m.index!, m.index! + m[0].length)) continue;
      out.push({ raw: m[0], kind: "other", start: m.index!, end: m.index! + m[0].length });
      claimed.push([m.index!, m.index! + m[0].length]);
    }
  }
  for (const pack of packs) {
    for (const m of text.matchAll(new RegExp(pack.quarter.source, `g${pack.quarter.flags}`))) {
      const start = m.index!;
      const end = start + m[0].length;
      if (!overlapsAny(claimed, start, end)) {
        out.push({ raw: m[0], kind: "quarter", start, end });
        claimed.push([start, end]);
      }
    }
  }
  // Fiscal years ("FY25", "2024-25", "fiscal 2025"), before bare years, so the "2024" of
  // "2024-25" is part of that fiscal year and not also a calendar year. Only a pack that spells
  // fiscal years (en-in) has any.
  for (const pack of packs) {
    if (!pack.fiscalYear) continue;
    for (const m of text.matchAll(pack.fiscalYear.pattern)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (overlapsAny(claimed, start, end)) continue;
      out.push({ raw: m[0], kind: fiscalYearLabel(m[0]) ? "fiscal_year" : "other", start, end });
      claimed.push([start, end]);
    }
  }
  for (const m of text.matchAll(new RegExp(YEAR_TOKEN, "g"))) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!overlapsAny(claimed, start, end)) out.push({ raw: m[0], kind: "year", start, end });
  }
  return out;
}
/** Distinct periods by MEANING: "Q2 2026" and "Q2-26" are one period, not two; so are "FY25"
 *  and "2024-25". */
function distinctRaw(tokens: TypedPeriodToken[]): string[] {
  const byKey = new Map<string, string>();
  for (const t of tokens) {
    const key =
      t.kind === "quarter"
        ? normalizeQuarter(t.raw)
        : t.kind === "fiscal_year"
          ? fiscalYearLabel(t.raw)!
          : t.raw.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, t.raw);
  }
  return [...byKey.values()];
}

function bindPeriodByPattern(
  candidate: NumberCandidateDraft,
  clause: { text: string; start: number },
  packs: readonly LangPack[]
): Bound | null {
  const rel = candidate.start - clause.start; // candidate's position within the clause
  const relEnd = candidate.end - clause.start; // where the candidate's own text ends
  const before = clause.text.slice(0, rel);
  const after = clause.text.slice(relEnd); // text strictly AFTER the number itself

  // "A (P)" -- a period in parentheses right after the number.
  const afterParen = /^\s*\(([^)]+)\)/.exec(after);
  if (afterParen) {
    const p = periodTokensIn(afterParen[1]!, packs);
    if (p.length === 1) return { state: "bound", token: p[0], via: "pattern" };
  }
  // "A in/for/during P" (lang.ts periodAfter: "en/pour/sur P" in French) -- allowing a short unit
  // word between the number and the preposition ("43.0 Mt in 2025"). P is the period token that
  // IMMEDIATELY follows (optionally after "the"): "16/MBtu in Q2 2026 -- their highest Q2 levels
  // since 2022" binds Q2 2026 (the rest of the clause used to make it ambiguous).
  for (const pack of packs) {
    const afterIn = pack.periodAfter.exec(after);
    if (!afterIn) continue;
    const phrase = afterIn[1]!;
    const lead = pack.periodLead.exec(phrase)![0].length;
    const first = periodTokensTyped(phrase, packs).sort((a, b) => a.start - b.start)[0];
    if (first && first.start === lead) return { state: "bound", token: first.raw, via: "pattern" };
  }
  // "P: A" -- a period, colon, then the number close behind.
  const beforeColon = /([^:]{1,20}):\s*$/.exec(before);
  if (beforeColon) {
    const p = periodTokensIn(beforeColon[1]!, packs);
    if (p.length === 1) return { state: "bound", token: p[0], via: "pattern" };
  }
  // "from A (in P1) to B (in P2)": this candidate is either the "from" or the "to" number.
  const fromTo = /from\s+.+?\bto\b\s+.+/i.exec(clause.text);
  if (fromTo) {
    const toIdx = clause.text.search(/\bto\b/i);
    const isFromSide = rel < toIdx;
    const segment = isFromSide ? clause.text.slice(0, toIdx) : clause.text.slice(toIdx);
    const p = periodTokensIn(segment, packs);
    if (p.length === 1) return { state: "bound", token: p[0], via: "pattern" };
  }
  return null;
}

export function bindPeriod(
  candidate: NumberCandidateDraft,
  clauses: { text: string; start: number; end: number }[],
  sentenceText: string,
  passage: Passage,
  page?: { heading?: string; title?: string },
  packs: readonly LangPack[] = EN_ONLY
): Bound {
  const clause = clauseAt(clauses, candidate.start);
  const byPattern = bindPeriodByPattern(candidate, clause, packs);
  if (byPattern) return byPattern;
  const relative =
    passage.kind === "table_row" ? null : relativePeriod(clause.text, sentenceText, packs);
  if (relative) return relative;
  const periodsOf = (t: string) => distinctRaw(periodTokensTyped(t, packs));
  if (passage.kind === "table_row") {
    // §8.4: only the row label and THIS candidate's own column header count -- not every
    // header in the row, so a table with one year per column does not go ambiguous for every
    // cell just because other years sit in other columns of the same line.
    const ownHeader = columnHeaderFor(passage, candidate.start) ?? "";
    const valid = isValidTableRow(passage, candidate.start);
    const headerPeriods = valid ? periodsOf(ownHeader) : [];
    if (!valid && periodsOf(ownHeader).length > 0) return { state: "ambiguous", via: "header" }; // §8.4 / R1
    const rowPeriods = periodsOf(passage.rowLabel ?? "");
    const tokens = periodsOf([...headerPeriods, ...rowPeriods].join(" ; "));
    if (tokens.length === 1)
      return { state: "bound", token: tokens[0], via: rowPeriods.length ? "cell" : "header" };
    if (tokens.length >= 2) return { state: "ambiguous", via: "cell" };
    return outerLevels([passage.caption, page?.heading, page?.title], periodsOf);
  }
  const inClause = periodsOf(clause.text);
  if (inClause.length === 1) return { state: "bound", token: inClause[0], via: "clause" };
  if (inClause.length >= 2) return { state: "ambiguous", via: "clause" };
  const inSentence = periodsOf(sentenceText);
  if (inSentence.length === 1) return { state: "bound", token: inSentence[0], via: "sentence" };
  if (inSentence.length >= 2) return { state: "ambiguous", via: "sentence" };
  // R3: a heading or the page title may still supply the period; the passage caption is a table's.
  return outerLevels([undefined, page?.heading, page?.title], periodsOf);
}

/* ── Region ──────────────────────────────────────────────────────────── */

/** Maps any region alias word to its canonical key ("Europe" -> "europe", "EU-27" ->
 *  "other:EU-27", so check.ts can tell "a listed other region" apart from "the field's own
 *  region" even though both are "bound"). */
export function regionCanonical(token: string, registry: Registry): string {
  for (const [canonical, words] of Object.entries(registry.regions)) {
    if (words.some((w) => w.toLowerCase() === token.toLowerCase())) return canonical;
  }
  if (registry.otherRegions.some((w) => w.toLowerCase() === token.toLowerCase()))
    return `other:${token}`;
  return token;
}

// §8.4 as ruled by the CTPO (R1, 2026-09-25): a row keeps its column headers when its cell count
// matches the header count -- that is what guarantees each cell sits under its own header -- and
// the candidate's OWN cell is not empty/"-"/"n/a". A "-" in some OTHER cell (a quarter with no
// data yet) no longer voids every header in the row: the 2026-09-24 run lost all five of
// FocusEconomics' quarterly TTF values (S17-p4) to "-" cells in Q1-Q2 2024 and Q3-Q4 2026.
// Re-splits the row's own text (cut.ts's splitCells), since Passage stores the rendered line.
const EMPTY_CELL = /^\s*(?:|-|–|—|n\/a)\s*$/i;
export function isValidTableRow(passage: Passage, candidateStart?: number): boolean {
  if (passage.kind !== "table_row" || !passage.headers) return false;
  const cells = splitCells(passage.text);
  if (cells.length !== passage.headers.length) return false;
  if (candidateStart === undefined) return true;
  const idx = cellSpans(passage.text).findIndex(
    (s) => candidateStart >= s.start && candidateStart < s.end
  );
  return idx >= 0 && !EMPTY_CELL.test(cells[idx] ?? "");
}

/** Spans of each pipe-delimited cell in a table row's own text, offsets relative to that text
 *  (which is what candidate.start is relative to, for a table_row passage). */
function cellSpans(rowText: string): { start: number; end: number }[] {
  const pipeAt: number[] = [];
  for (let i = 0; i < rowText.length; i++) if (rowText[i] === "|") pipeAt.push(i);
  const spans: { start: number; end: number }[] = [];
  for (let i = 0; i < pipeAt.length - 1; i++)
    spans.push({ start: pipeAt[i]! + 1, end: pipeAt[i + 1]! });
  return spans;
}

/** The SINGLE column header for the cell a candidate falls in -- not every header in the row --
 *  so a table with several data columns (e.g. one year per column) does not read as ambiguous
 *  for every cell just because the row also states other years elsewhere in the same line. */
export function columnHeaderFor(passage: Passage, candidateStart: number): string | undefined {
  if (passage.kind !== "table_row" || !passage.headers) return undefined;
  const spans = cellSpans(passage.text);
  const idx = spans.findIndex((s) => candidateStart >= s.start && candidateStart < s.end);
  return idx >= 0 ? passage.headers[idx] : undefined;
}

export function bindRegion(
  candidate: NumberCandidateDraft,
  clauses: { text: string; start: number; end: number }[],
  sentenceText: string,
  passage: Passage,
  registry: Registry,
  page?: { heading?: string; title?: string },
  packs: readonly LangPack[] = EN_ONLY
): Bound {
  const clause = clauseAt(clauses, candidate.start);
  if (passage.kind === "table_row") {
    // §8.4: only the row label and THIS candidate's own column header count.
    const words = REGION_WORDS(registry).map((r) => r.word);
    const canon = (w: string) => regionCanonical(w, registry);
    const rowMatch = findRegionTokens(passage.rowLabel ?? "", words);
    const ownHeader = columnHeaderFor(passage, candidate.start) ?? "";
    const valid = isValidTableRow(passage, candidate.start);
    const headerMatch = findRegionTokens(ownHeader, words);
    if (!valid && headerMatch.length > 0) return { state: "ambiguous", via: "header" }; // §8.4 / R1
    const usable = valid ? headerMatch : [];
    const combined = distinctByMeaning([...new Set([...rowMatch, ...usable])], canon);
    if (combined.length === 1)
      return { state: "bound", token: combined[0], via: rowMatch.length ? "cell" : "header" };
    if (combined.length >= 2) return { state: "ambiguous", via: "cell" };
    const cellContext = [
      clause.text,
      passage.rowLabel ?? "",
      columnHeaderFor(passage, candidate.start) ?? "",
    ].join(" | ");
    return outerLevels(
      [passage.caption, page?.heading, titleIfNoRegionLike(cellContext, page?.title, packs)],
      (t) => distinctByMeaning(findRegionTokens(t, words), canon)
    );
  }
  const own = `${clause.text} | ${sentenceText}`;
  return bindRegionOrEntitySlot(
    clause.text,
    sentenceText,
    passage.caption,
    registry,
    page && { ...page, title: titleIfNoRegionLike(own, page.title, packs) }
  );
}

/* ── Entity (trade lanes only): "from X to Y" / "X exports to Y" / "X's exports to Y" /
 *  "Y imports from X" (clause), or table row = X, header = Y under an export/from/origin
 *  caption. ───────────────────────────────────────────────────────────────────────────── */

export function bindEntity(
  candidate: NumberCandidateDraft,
  clauses: { text: string; start: number; end: number }[],
  passage: Passage,
  registry: Registry
): { from: Bound; to: Bound } {
  const clause = clauseAt(clauses, candidate.start);
  const regionWords = REGION_WORDS(registry).map((r) => r.word);
  const escaped = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const alt = regionWords.map(escaped).join("|");

  if (passage.kind === "table_row") {
    const caption = (passage.caption ?? "").toLowerCase();
    const directional = /\bexports?\b|\bfrom\b|\borigin\b/.test(caption);
    if (!directional) return { from: { state: "ambiguous" }, to: { state: "ambiguous" } };
    const rowMatch = findTokens(passage.rowLabel ?? "", regionWords);
    const colMatch = findTokens(columnHeaderFor(passage, candidate.start) ?? "", regionWords);
    const from: Bound =
      rowMatch.length === 1
        ? { state: "bound", token: rowMatch[0], via: "cell" }
        : { state: "absent" };
    const to: Bound =
      colMatch.length === 1
        ? { state: "bound", token: colMatch[0], via: "header" }
        : { state: "absent" };
    return { from, to };
  }

  const fromToRe = new RegExp(`\\bfrom\\s+(${alt})\\b.*?\\bto\\s+(${alt})\\b`, "i");
  const m1 = fromToRe.exec(clause.text);
  if (m1)
    return {
      from: { state: "bound", token: m1[1], via: "pattern" },
      to: { state: "bound", token: m1[2], via: "pattern" },
    };

  const exportsRe = new RegExp(`\\b(${alt})(?:'s)?\\s+exports?\\s+to\\s+(${alt})\\b`, "i");
  const m2 = exportsRe.exec(clause.text);
  if (m2)
    return {
      from: { state: "bound", token: m2[1], via: "pattern" },
      to: { state: "bound", token: m2[2], via: "pattern" },
    };

  const importsRe = new RegExp(`\\b(${alt})\\s+imports?\\s+from\\s+(${alt})\\b`, "i");
  const m3 = importsRe.exec(clause.text);
  if (m3)
    return {
      from: { state: "bound", token: m3[2], via: "pattern" },
      to: { state: "bound", token: m3[1], via: "pattern" },
    };

  return { from: { state: "absent" }, to: { state: "absent" } };
}

/* ── Measure sub-type (level / share / growth / price), field-agnostic patterns (§8.2). The
 *  concept CUE WORD itself is field-specific (which words apply depends on the field's own
 *  concept) and is checked directly by check.ts against the registry, not stored here. ──── */

function bindMeasureSubType(
  candidate: NumberCandidateDraft,
  clause: { text: string; start: number },
  passage: Passage,
  vocab: Vocab
): Bound & { subType?: string } {
  const { packs } = vocab;
  const rel = candidate.start - clause.start;
  const before = clause.text.slice(0, rel);
  // "after" starts right after the number itself (candidate.end, not candidate.start) -- these
  // patterns ("A% share", "up A%") test what comes right after the VALUE, not a slice that still
  // begins with the value's own digits (candidate.start would include them, so a literal "^%"
  // or "^share" anchor could never match "41.0% share").
  const afterRel = candidate.end - clause.start;
  const after = clause.text.slice(afterRel);
  const percentAfter = /^\s*%/.test(after);
  const pattern = (subType: string) => ({
    state: "bound" as const,
    subType,
    via: "pattern" as const,
  });

  // Each rule is tried in every language before the next rule (lang.ts): share ("A% share", a
  // registry share clause such as section A's "% of total production costs"), growth ("by A",
  // a sign verb before "A%", "A% growth"), level ("to/at/reached/was A"), a table's share caption.
  if (
    packs.some((p) => p.shareAfter.test(after)) ||
    vocab.shareInClause.some((re) => re.test(clause.text))
  )
    return pattern("share");
  if (percentAfter && packs.some((p) => p.sharePercentBefore?.test(before)))
    return pattern("share");
  if (packs.some((p) => p.growthBefore.test(before))) return pattern("growth");
  if (percentAfter && packs.some((p) => p.growthVerbs.test(before))) return pattern("growth");
  if (packs.some((p) => p.growthAfter.test(after))) return pattern("growth");
  if (packs.some((p) => p.levelBefore.test(before))) return pattern("level");
  if (passage.kind === "table_row") {
    // Fix 5 (CTPO 2026-09-25): a growth column ("YoY Growth (%)", "Variation (%)") or a growth
    // caption ("Évolution du chiffre d'affaires ... (en %)") makes its cells growth rates, each
    // signed as the cell writes it. The number's own column header first (only when the row's
    // cells line up with the headers, §8.4), then a share caption (as before), then the caption.
    const header = isValidTableRow(passage, candidate.start)
      ? (columnHeaderFor(passage, candidate.start) ?? "")
      : "";
    const caption = passage.caption ?? "";
    if (packs.some((p) => p.growthHeader.test(header)))
      return { state: "bound", subType: "growth", via: "header" };
    if (packs.some((p) => p.shareCaption.test(caption)))
      return { state: "bound", subType: "share", via: "caption" };
    if (packs.some((p) => p.growthHeader.test(caption)))
      return { state: "bound", subType: "growth", via: "caption" };
  }
  return { state: "absent" };
}

/* ── Sign: a language's sign verbs (lang.ts: "fell, down, rose, up ...", "recule, progresse
 *  ...") and the registry's own sign words bind to the nearest number after them in the same
 *  clause (§8.1). ────────────────────────────────────────────────────────────────────────── */

function bindSign(
  candidate: NumberCandidateDraft,
  clause: { text: string; start: number },
  vocab: Vocab
): Bound & { dir?: 1 | -1 } {
  const rel = candidate.start - clause.start;
  const before = clause.text.slice(0, rel);
  // Fix 4b: a sign noun joined to this very number ("a decline of 3%") is the nearest sign word.
  for (const pack of vocab.packs) {
    if (pack.signNounBefore?.down.test(before))
      return { state: "bound", token: "-1", dir: -1, via: "clause" };
    if (pack.signNounBefore?.up.test(before))
      return { state: "bound", token: "1", dir: 1, via: "clause" };
  }
  let best: { index: number; dir: 1 | -1 } | null = null;
  const signWords: [RegExp, 1 | -1][] = [
    ...vocab.signUp.map((re) => [re, 1] as [RegExp, 1]),
    ...vocab.signDown.map((re) => [re, -1] as [RegExp, -1]),
  ];
  for (const [re, dir] of signWords) {
    for (const m of before.matchAll(re)) {
      const between = before.slice(m.index! + m[0].length);
      if (!/\d/.test(between) && (!best || m.index! > best.index)) best = { index: m.index!, dir };
    }
  }
  if (best) return { state: "bound", token: String(best.dir), dir: best.dir, via: "clause" };
  return { state: "absent" };
}

/* ── Unit and currency: scanned like any other token dimension, from the registry's vocabulary
 *  (vocab.ts: every unit family's tokens, the case rules, the currency words) rather than a
 *  field's own accepted list -- check.ts decides ok/mismatch/not-accepted once it knows the
 *  field. Section A's words ("t", "kt", "Mt", "%", "EUR/MWh", "per MWh", "MBtu", "/tonne" ...)
 *  are its registry's unit families; a currency amount's unit is its scale word ("bn",
 *  "milliards", "Md"). ──────────────────────────────────────────────────────────────────── */

/** A word under a registry case rule (section A: "Mt" megatonnes vs "MT" metric tonnes, S5) binds
 *  as written only in one of the rule's own casings; any other casing ("mt", "mT") binds as
 *  unclear (vocab.ts caseUnclearToken), which check.ts rejects. */
function findUnitTokens(text: string, vocab: Vocab, registry: Registry): string[] {
  const rules = registry.unitCase ?? {};
  const words = findTokenSpans(text, vocab.unitWords, (w) => vocab.unitExactCase.has(w)).map(
    (m) => {
      const rule = rules[m.word];
      if (!rule) return m.word;
      return rule.forms.includes(m.surface) ? m.surface : caseUnclearToken(m.word);
    }
  );
  return [...new Set(words)];
}

/** `text` with every unit word that is glued to ANOTHER number blanked out ("~8 percent share"
 *  keeps "percent" for 8 only). `textStart` is where `text` begins in the passage (so the
 *  candidate's own digits are recognised), or null when `text` is not passage text (a header).
 *  "Glued" = a number, an optional scale word (lang.ts), an optional slash, then the unit. */
function maskForeignUnits(
  text: string,
  textStart: number | null,
  candidate: NumberCandidateDraft,
  vocab: Vocab
): string {
  let out = text;
  for (const span of findTokenSpans(text, vocab.unitWords, (w) => vocab.unitExactCase.has(w))) {
    const before = text.slice(Math.max(0, span.start - 30), span.start);
    const m = vocab.ownerNumber.exec(before);
    if (!m) continue; // not glued to any number ("measured in tonnes")
    const numberStart = span.start - before.length + m.index;
    const own =
      textStart !== null &&
      numberStart + textStart < candidate.end &&
      numberStart + textStart + m[1]!.length > candidate.start;
    if (!own)
      out = out.slice(0, span.start) + " ".repeat(span.end - span.start) + out.slice(span.end);
  }
  return out;
}

function bindUnitOrCurrency(
  kind: "unit" | "currency",
  candidate: NumberCandidateDraft,
  clause: { text: string; start: number },
  sentenceText: string,
  passage: Passage,
  vocab: Vocab,
  registry: Registry,
  unitFallback?: () => { clauseText: string; sentenceText: string }
): Bound {
  const words = kind === "unit" ? vocab.unitWords : vocab.currencyWords;
  const rel = candidate.start - clause.start;
  // The unit/currency right after the number, never past the end of its clause -- and for a table
  // row the clause IS the number's own cell (contextFor), so this window cannot reach a
  // neighbouring cell (the 2026-09-24 run bound "%" to S8's volume column from a "$#%" cell two
  // columns to the right).
  let after = clause.text.slice(rel, rel + 30);
  if (unitFallback) {
    // A (2026-09-25): a unit binds only to its OWN number -- the window also stops at the next
    // number ("USD 15,325 million in 2025 (~8 percent share)": "percent" is 8's, not 15,325's).
    const ownLength = candidate.end - candidate.start;
    const next = after.slice(ownLength).search(/\d/);
    if (next >= 0) after = after.slice(0, ownLength + next);
  }
  const find = (t: string) =>
    kind === "unit" ? findUnitTokens(t, vocab, registry) : findTokens(t, words);
  const immediate = find(after);
  if (immediate.length === 1) return { state: "bound", token: immediate[0], via: "clause" };
  if (kind === "unit" && immediate.length === 0) {
    // A currency amount's scale word glued to its number ("€11.1bn", "5M€"): \b never fires
    // between a digit and a letter. Only a registry with an amount unit family has any.
    const glued = clause.text.slice(candidate.end - clause.start);
    const hit = vocab.gluedScale.find((g) => g.re.test(glued));
    if (hit) return { state: "bound", token: hit.word, via: "clause" };
  }
  if (passage.kind === "table_row") {
    const headerWords = find(columnHeaderFor(passage, candidate.start) ?? "");
    if (headerWords.length === 1) return { state: "bound", token: headerWords[0], via: "header" };
    if (passage.caption) {
      const capWords = find(passage.caption);
      if (capWords.length === 1) return { state: "bound", token: capWords[0], via: "caption" };
    }
  }
  if (unitFallback) {
    const masked = unitFallback(); // only computed when nothing closer bound a unit
    return scanFallback(words, masked.clauseText, masked.sentenceText, passage.caption, { find });
  }
  return scanFallback(words, clause.text, sentenceText, passage.caption, {
    canon: kind === "currency" ? vocab.currencyCode : undefined,
  });
}

/* ── Forecast marker (part of period, §8): forecast(s), raised/cut a forecast, projected,
 *  expected (to), outlook, "Bal" + a quarter code ("Bal3Q26"), "balance of", "2026e", "2026F",
 *  will. F5a (2026-09-25): case-insensitive now -- a table's own row label or caption is often
 *  Title Case ("TTF Price Forecast (Bal 3Q26)", S84's real row), which the old lowercase-only
 *  pattern never matched. Whether wording like this actually MAKES a candidate a forecast for a
 *  given field is check.ts's job (it knows the field and the page date); this only detects the
 *  wording. ──────────────────────────────────────────────────────────────────────────────── */

/** The wording is each language's own (lang.ts forecast: "prévision", "attendu" in French).
 *  F5a: for a table row, the whole row (every cell) is checked, not just this candidate's own
 *  cell/row-label/header (contextFor's table "sentenceText") -- a report's actual/forecast flag
 *  commonly sits in its OWN column of the same row (S8's "Period" column saying "Forecast" for
 *  every row, 2020 to 2032 alike). check.ts's date rule, not this function, is what still accepts
 *  a past year's row despite that column: wording alone only says the row TALKS ABOUT a forecast
 *  somewhere in it, never which field it forecasts. */
function bindForecast(
  sentenceText: string,
  passage: Passage,
  packs: readonly LangPack[]
): "forecast" | "actual" | "none" {
  const scope = passage.kind === "table_row" ? passage.text : sentenceText;
  return packs.some((p) => p.forecast.test(scope)) ? "forecast" : "none";
}

/* ── Scale word ("192 million tons", a "(Mn Tonnes)" column header): registry.scaleWords are
 *  stated in millions (million = 1, thousand = 0.001, bn = 1000), so the absolute factor is
 *  value x 1e6. Bound here, applied by check.ts only to a bare mass unit (t/tons/tonnes), so a
 *  unit that already carries its scale ("Mt", "million tonnes", "Mio. t") is never scaled twice.
 *  Probe-0 run 2026-09-24: "192 million tons" otherwise converted to 0.000192 Mt with unit "ok". */

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function bindScale(
  candidate: NumberCandidateDraft,
  ctx: BindContext,
  passage: Passage,
  unit: Bound,
  registry: Registry,
  vocab: Vocab
): CandidateBind["scale"] {
  const words = Object.keys(registry.scaleWords ?? {});
  if (!words.length) return undefined;
  const alt = [...words]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join("|");
  const factorOf = (w: string) => {
    const key = words.find((k) => k.toLowerCase() === w.toLowerCase());
    return key === undefined ? undefined : { word: key, factor: registry.scaleWords[key]! * 1e6 };
  };
  const after = ctx.clause.text.slice(candidate.end - ctx.clause.start);
  // A scale word only when a scalable unit follows it (the registry's unit families -- section A's
  // bare mass units: "192 million tons", "40 mn MT"): the registry's scale list also holds units
  // ("Mt", "kt"), which must never scale themselves ("500 MT" is 500 metric tonnes -- S5).
  const inline = vocab.scalableAhead
    ? new RegExp(`^\\s*(${alt})\\.?\\s*(?=${vocab.scalableAhead}(?![\\w]))`, "i").exec(after)
    : null;
  if (inline) return factorOf(inline[1]!);
  if (unit.state === "bound" && unit.token && (unit.via === "header" || unit.via === "caption")) {
    const src =
      unit.via === "header"
        ? (columnHeaderFor(passage, candidate.start) ?? "")
        : (passage.caption ?? "");
    const before = new RegExp(
      `(?<![\\w])(${alt})\\.?\\s+${escapeRe(unit.token)}(?![\\w])`,
      "i"
    ).exec(src);
    if (before) return factorOf(before[1]!);
  }
  return undefined;
}

/* ── Range endpoints (F2, 2026-09-25): "typically 25–30 percent", "USD 11-13/MBtu", "2.5 to 3
 *  Mt" state a span, not a value -- neither end is a value for any field. A dash range may carry
 *  a % on the first number ("25%–30%"); a "to" range may not ("rose 5% to 110 Mt" is a change and
 *  then a level, not a range). A year is never the other end ("from 42.1 Mt in 2024 to 43.0 Mt"). */
// Fix 2: the typographic minus U+2212 joins a range as "-" and the en dash do ("10−12%").
const RANGE_NEXT = /^\s*(?:%\s*)?[\u2013\u2014\u2212-]\s*\d|^\s+to\s+\d/;
const RANGE_PREV = /(\d(?:[\d.,]*\d)?)\s*(?:%\s*)?(?:[\u2013\u2014\u2212-]|\s+to)\s*$/;
const RANGE_PREV_GLUED = /(\d(?:[\d.,]*\d)?)\s*(?:%\s*)?$/; // "11-13": the dash became the second number's sign
const YEAR_LIKE = /^(?:19|20)\d{2}$/;
const MINUS_FIRST = new RegExp(`^[${MINUS_SIGNS}]`);
function isRangeEndpoint(candidate: NumberCandidateDraft, text: string): boolean {
  if (RANGE_NEXT.test(text.slice(candidate.end))) return true;
  const before = text.slice(Math.max(0, candidate.start - 30), candidate.start);
  const prev = (MINUS_FIRST.test(candidate.raw) ? RANGE_PREV_GLUED : RANGE_PREV).exec(before);
  return prev !== null && !YEAR_LIKE.test(prev[1]!);
}

/* ── Rolling and part-year wording (fix 4, CTPO 2026-09-25): "sur les douze derniers mois", "les
 *  huit premiers mois", "cumul à fin août", "year to date", "the first eight months" (lang.ts
 *  partYear) anywhere in the number's concept clause -- even when "en 2025"/"in 2025" follows the
 *  number, which the period patterns bind as the year. A table row's label, the number's own
 *  column header and the caption are its context there. ─────────────────────────────────────── */

function bindPartYear(
  candidate: NumberCandidateDraft,
  passage: Passage,
  packs: readonly LangPack[]
): string | undefined {
  const scope =
    passage.kind === "table_row"
      ? [
          passage.rowLabel ?? "",
          columnHeaderFor(passage, candidate.start) ?? "",
          passage.caption ?? "",
        ].join(" | ")
      : conceptClauseAt(passage, candidate.start, packs).text;
  for (const pack of packs) {
    const m = pack.partYear.exec(scope);
    if (m) return m[0];
  }
  return undefined;
}

/* ── The combiner ─────────────────────────────────────────────────────────────────────────── */

export function bindCandidate(
  candidate: NumberCandidateDraft,
  passage: Passage,
  registry: Registry,
  page: PageContext = {}
): CandidateBind {
  const vocab = vocabOf(registry);
  const { packs } = vocab;
  const ctx = contextFor(passage, candidate.start, packs);
  const { clauses, clause, sentenceText } = ctx;
  const outer = {
    ...(ctx.heading ? { heading: ctx.heading } : {}),
    ...(page.title ? { title: page.title } : {}),
  };

  const period = bindPeriod(candidate, clauses, sentenceText, passage, outer, packs);
  const region = bindRegion(candidate, clauses, sentenceText, passage, registry, outer, packs);
  const { from, to } = bindEntity(candidate, clauses, passage, registry);
  const measure = bindMeasureSubType(candidate, clause, passage, vocab);
  const sign = bindSign(candidate, clause, vocab);
  const unit = bindUnitOrCurrency(
    "unit",
    candidate,
    clause,
    sentenceText,
    passage,
    vocab,
    registry,
    () => ({
      clauseText: maskForeignUnits(clause.text, clause.start, candidate, vocab),
      sentenceText: maskForeignUnits(sentenceText, ctx.sentenceStart ?? null, candidate, vocab),
    })
  );
  const currency = bindUnitOrCurrency(
    "currency",
    candidate,
    clause,
    sentenceText,
    passage,
    vocab,
    registry
  );
  const forecast = bindForecast(sentenceText, passage, packs);
  const scale = bindScale(candidate, ctx, passage, unit, registry, vocab);

  const range = isRangeEndpoint(candidate, passage.text);
  const partYear = bindPartYear(candidate, passage, packs);
  return {
    period,
    region,
    entityFrom: from,
    entityTo: to,
    measure,
    sign,
    unit,
    currency,
    forecast,
    ...(scale ? { scale } : {}),
    ...(range ? { range } : {}),
    ...(partYear ? { partYear } : {}),
  };
}

/** P4's output as full §6 Candidates: numbers.ts's drafts, numbered "<passage.id>#n<k>" in
 *  extraction order (this numbering is what pointer.ts's <nK> prompt tags resolve back to,
 *  §7 P5) and bound (bind.ts, above). `convention` is the candidate's Source's own
 *  (Source.convention), since decimal-convention is a page-level property numbers.ts does not
 *  see on its own; `page` (the source's title) is the last place a period or region may bind. */
export function assembleCandidates(
  passage: Passage,
  convention: DecimalConvention,
  registry: Registry,
  page: PageContext = {}
): Candidate[] {
  const drafts = extractCandidates(passage.text, convention, vocabOf(registry).packs);
  return drafts.map((draft, i) => {
    const bind = bindCandidate(draft, passage, registry, page);
    const candidate: Candidate = {
      id: `${passage.id}#n${i + 1}`,
      passageId: passage.id,
      raw: draft.raw,
      value: draft.value,
      start: draft.start,
      end: draft.end,
      qualifier: draft.qualifier,
      ambiguousNumber: draft.ambiguousNumber,
      bind,
    };
    if (bind.unit.state === "bound") candidate.unit = bind.unit.token;
    if (bind.currency.state === "bound") candidate.currency = bind.currency.token;
    if (bind.scale) candidate.scaleWord = bind.scale.word;
    return candidate;
  });
}

export type { Dim };
