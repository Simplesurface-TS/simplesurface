/**
 * What code notices in a simpleslides page's words and space that it cannot prove wrong (G1, 18 Nov): a label or kicker
 * left on a qualifier, a block that starts mid-sentence, a label that names nothing, a chart of counts whose title does
 * not say what they count, talk about the deck, a title past its word count, an empty band, a hollow card. Each is a
 * hint for the reviewer (look.ts), never a reason on its own for a paid rewrite, and never a vote on which version of a
 * page is kept. The trigger lists and thresholds are Bench keys whose defaults are the values code held before
 * (assemble.ts, 17 Nov), word for word; the Bench stream tunes them.
 */
import { defineNumber, defineTable } from "../moe-content/store.js";
import { deckLimit } from "./bench/catalogue.js";
import { defineRegexRule, defineWordsRule } from "../moe-content/rules.js";

/* ── Trigger lists ──────────────────────────────────────────────── */

/** Words that qualify a figure ("nearly", "up to", "over"): they go with the figure, never stand for a thing. */
const qualifiers = defineWordsRule("rule:slides.QUALIFIERS", [
  "nearly",
  "almost",
  "about",
  "around",
  "approximately",
  "roughly",
  "circa",
  "c.",
  "some",
  "over",
  "under",
  "just over",
  "just under",
  "well over",
  "more than",
  "less than",
  "fewer than",
  "up to",
  "at least",
  "at most",
  "as much as",
  "as many as",
  "~",
]);

/** Words a block that was cut from a sentence starts on ("of NMC cathodes contain…"). Case as written. */
const joining = defineWordsRule("rule:slides.JOINING", [
  "of",
  "and",
  "or",
  "but",
  "to",
  "in",
  "on",
  "at",
  "for",
  "with",
  "from",
  "than",
  "that",
  "which",
  "who",
  "whose",
  "by",
  "as",
  "while",
  "versus",
  "vs",
  "vs.",
]);

/**
 * A chart label that names no period, place or case ("Comparison baseline"). Not "base case", "before", "after" or
 * "current": a chart of cases or of a change names its bars by them.
 */
const vagueLabels = defineWordsRule("rule:slides.VAGUE_LABELS", [
  "comparison",
  "baseline",
  "comparison baseline",
  "base",
  "previous",
  "prior",
  "reference",
  "value",
  "figure",
  "other",
  "then",
  "now",
]);

/** Plural words that name an amount, not a thing counted: a chart title of these still leaves a plain count unsaid. */
const notCounted = defineWordsRule("rule:slides.NOT_COUNTED", [
  "sales",
  "revenues",
  "prices",
  "costs",
  "shares",
  "levels",
  "exports",
  "imports",
  "emissions",
  "savings",
  "earnings",
  "profits",
  "margins",
  "rates",
  "values",
  "figures",
  "numbers",
  "totals",
  "trends",
  "volumes",
  "amounts",
  "flows",
  "returns",
  "yields",
  "gains",
  "losses",
  "outcomes",
  "results",
  "estimates",
  "forecasts",
  "projections",
  "years",
  "months",
  "days",
  "terms",
  "others",
  "data",
]);

/**
 * fix-chart-density-2 (item 6): the units of time a figure is counted in ("29 weeks"). The shared unit table (rule:units)
 * holds none, so these are read beside it when code asks whether a chart states its figures' unit. Singular and plural
 * are one unit; code never prints one.
 */
const durationUnits = defineWordsRule("rule:slides.DURATION_UNITS", [
  "seconds",
  "minutes",
  "hours",
  "days",
  "weeks",
  "months",
  "years",
]);

/** A chart title that says what its plain counts count: after a comma or in brackets, "units", "number of", "count". */
const titleCountWords = defineRegexRule(
  "rule:slides.TITLE_COUNTS",
  /,|\(|\bunits?\b|\bnumber of\b|\bcount\b/i
);

/** Words about the deck or its data rather than its subject: a reviewer's note turned into slide text. */
const metaWords = defineRegexRule(
  "rule:slides.META",
  /\b(?:(?:next|previous|prior|preceding|following|earlier|later|last|other|this)\s+slide(?:'s|s)?|cross-slide|slides?\s+\d+\b|the (?:source|sources|data) (?:does|do) not\b|should not be read as\b|do not (?:infer|assume|read)\b)/i
);

/**
 * A process note: words that say a figure or claim is still to be checked before the deck may use it (fact-library, 10 Dec: "The
 * government's future annual ambition needs confirmation before it can anchor a demand forecast" reached a slide from
 * the plan's exhibit). It is our working note, never the reader's. A flag only (CTO, 10 Dec): a page whose sentence
 * matches goes to the one fix round with it, and the sentence stays if it still matches. The plan prompt keeps such
 * notes out of exhibits and jobs at the source. Edits run on RE2, so no lookarounds. A "to be confirmed" note follows a figure
 * word, with only "is", "still", "for 2030", "for Q3" and the like between ("the figure for 2030 is still to be
 * confirmed", "market size not yet verified", "the target, which is still to be confirmed", "the 2030 figure (still to
 * be confirmed)", "growth rate, not yet verified"), and ends its clause there: a
 * slide's own subject either names no figure ("the cause has not yet been confirmed") or says by whom, where or when
 * ("data not yet verified by the regulator", "targets to be confirmed at COP31"). "Before it can be used" counts only
 * for the deck's own work ("… in the forecast"), never for a part, a drug or blood. Known misses, by design: a note
 * with no figure word ("this is still to be confirmed") and one that says by whom ("… to be confirmed by the client").
 */
const processNoteWords = defineRegexRule(
  "rule:slides.PROCESS_NOTES",
  /\b(?:needs?\s+(?:to\s+be\s+)?(?:confirm(?:ation|ed)|verif(?:ication|ied)|check(?:ing|ed))\s+before\s+(?:it|this|the\s+(?:figure|claim|number|estimate|target|data))\s+can\s+(?:anchor|be\s+(?:cited|shown)|be\s+(?:used|relied\s+on)\s+(?:in|on|for|as)\s+(?:the|a|an|this|our)\s+(?:deck|slides?|forecast|model|analysis|chart|estimate|baseline|case))\b|before\s+it\s+can\s+anchor\b|(?:figures?|estimates?|numbers?|values?|targets?|data|claims?|shares?|size|rates?|forecasts?|totals?|ambitions?|baselines?)\b(?:\s+(?:is|are|was|were|remains?|still|has|have|been|for|of|the|in\s+(?:(?:19|20)\d\d|q[1-4]|h[12]|fy\s?\d+)|q[1-4]|h[12]|fy\s?\d+|(?:19|20)\d\d))*(?:,\s+which\s+(?:is|are|remains?))?(?:,\s*|\s+\(\s*|\s+)(?:(?:still\s+)?(?:yet\s+to\s+be|to\s+be|not\s+yet(?:\s+been)?)|still\s+needs?\s+to\s+be)\s+(?:confirmed|verified|substantiated)\s*(?:[.;,)?!]|$)|(?:cited|our)\s+sources?\s+do(?:es)?\s+not\s+substantiate\b|these\s+sources?\s+do(?:es)?\s+not\s+substantiate\s+(?:it|this|that|the\s+(?:figure|claim|number|estimate|stated))\b|unconfirmed\s+(?:figure|estimate|value|number)\s*(?:[).;,]|$))/i
);

/* ── The patterns built from the lists ──────────────────────────── */

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternation = (xs: readonly string[]) => `(?:${xs.map(esc).join("|")})`;
const memo = <T>(build: (xs: readonly string[]) => T) => {
  const seen = new WeakMap<readonly string[], T>();
  return (xs: readonly string[]): T => {
    let out = seen.get(xs);
    if (!out) seen.set(xs, (out = build(xs)));
    return out;
  };
};

const qualifierPatterns = memo((xs) => {
  const q = alternation(xs);
  return {
    only: new RegExp(String.raw`^${q}[.:…]?$`, "i"),
    tail: new RegExp(String.raw`(?:^|[\s·,:–—-])(${q})[.:…]?$`, "i"),
  };
});
const joiningPattern = memo((xs) => new RegExp(String.raw`^${alternation(xs)}\s`));
const wholePattern = memo((xs) => new RegExp(String.raw`^${alternation(xs)}$`, "i"));

/** A label that is only a qualifier ("Nearly"). */
export const QUALIFIER_ONLY = (): RegExp => qualifierPatterns(qualifiers()).only;
/** A label's qualifier left at its end ("…stock, nearly"): group 1 is the qualifier. */
export const QUALIFIER_TAIL = (): RegExp => qualifierPatterns(qualifiers()).tail;
/** A block that starts on a joining word. */
export const JOINING = (): RegExp => joiningPattern(joining());
/** A chart label that names nothing. */
export const VAGUE_LABEL = (): RegExp => wholePattern(vagueLabels());
/** A plural that names an amount, not a thing counted. */
export const NOT_COUNTED = (): RegExp => wholePattern(notCounted());
/** Words about the deck, the data or another slide. */
export const META = (): RegExp => metaWords();
/** A process note: a claim still to be checked before use (processNoteWords). */
export const PROCESS_NOTE = (): RegExp => processNoteWords();

/**
 * A unit of time as one key, singular and lower case ("Weeks" → "week"), when the word is one of rule:slides.
 * DURATION_UNITS in either number, or its short form ("yrs", "wks": review of this PR); null otherwise.
 */
export function durationUnit(word: string): string | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  const one = w.replace(/s$/, "");
  const full = DURATION_SHORT[one] ?? one;
  return durationSet(durationUnits()).has(full) ? full : null;
}
/** Short forms of the units of time, as charts and tables write them. */
const DURATION_SHORT: Record<string, string> = {
  sec: "second",
  min: "minute",
  hr: "hour",
  wk: "week",
  mth: "month",
  mo: "month",
  yr: "year",
};
const durationSet = memo((xs) => new Set(xs.map((x) => x.toLowerCase().replace(/s$/, ""))));

/**
 * A chart title that says what its plain counts count: after a comma or in brackets ("Heat pump sales, units sold"),
 * "units", "number of", "count", or a plural thing that is counted ("EV registrations by state").
 */
export const titleCounts = (title: string): boolean =>
  titleCountWords().test(title) ||
  (title.match(/\p{L}{4,}s\b/gu) ?? []).some((w) => !NOT_COUNTED().test(w));

/* ── Thresholds ─────────────────────────────────────────────────── */

/** An action title past this many words is a hint (G2: the deck type's limit, when it sets one). */
const titleWordsSetting = defineNumber("setting:slides.title_words", 15);
export const titleWords = (): number => deckLimit("title_words", titleWordsSetting());
/** An empty band taller than this share of the body's box (per cent) reads unfinished: a hint. */
const emptyBandPct = defineNumber("setting:slides.empty_band_pct", 20);
export const maxBand = (): number => deckLimit("empty_band_pct", emptyBandPct()) / 100;
/**
 * fix-chart-density-2 (item 4): a chart drawn on fewer values than this is thin (two bars of a start and an end): a
 * hint for the reviewer and a log line, never a round or a removal (the founder's rule: a chart proves its point from
 * three or more comparable values of one measure).
 */
const thinChartPoints = defineNumber("setting:slides.thin_chart_points", 3);
export const minChartPoints = (): number => thinChartPoints();
/** A stretched card with words in less than this share of its height (per cent) reads empty: a hint. */
const cardInkPct = defineNumber("setting:slides.card_ink_pct", 50);
export const minCardInk = (): number => deckLimit("card_ink_pct", cardInkPct()) / 100;

/* ── How the hints reach the reviewer ───────────────────────────── */

/** The line that carries a page's hints to the reviewer (look.ts), beside code's measures. */
export const lookHints = defineTable("prompt:slides.LOOK_HINTS", {
  hints:
    "code's hints (patterns code noticed in the words and the space, which it cannot judge; information, not verdicts: raise one only where a reader would trip on it): {{list}}",
});
