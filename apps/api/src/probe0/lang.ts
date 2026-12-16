// The shared language layer (2026-09-25, topic-independent check layer). Everything bind.ts,
// check.ts and numbers.ts know about a LANGUAGE -- clause cuts, period words, forecast words, sign
// verbs, measure sub-type phrases, qualifiers, scale words -- lives here as one table per language.
// Everything they know about a TOPIC (concept cues, units, currencies, regions) lives in that
// topic's registry (vocab.ts reads it). A registry names the languages its sources are read in
// (`languages`); only those packs apply, so adding a pack never changes a topic that does not ask
// for it. The "en" pack is exactly the English the code carried before this change.
//
// French patterns use Unicode letter boundaries ((?<![\p{L}]) ... (?![\p{L}]), flag "u"): JS's \b
// is ASCII-only, so it never fires next to "é" ("progressé", "prévu").
import type { Qualifier } from "./numbers.js";

export type LangId = "en" | "fr" | "en-in";

export type LangPack = {
  id: LangId;
  /** §8.1: a clause starts at each match (",", ";" are shared, in bind.ts). Global. */
  clauseCut: RegExp;
  /** Fix 3 (CTPO 2026-09-25): where a new subject starts inside a sentence (";" is shared, in
   *  bind.ts conceptClauseAt) -- the concept clause a number's nearest concept cue is looked for
   *  in. Wider than clauseCut's clauses, which also end at every ", ". Global. */
  subjectCut: RegExp;
  /** S4: a group of countries the registry has no word for -- blocks the page-title region. */
  regionLike: RegExp;
  /** S6: a relative period ("the previous year"); `relativeKind` says year or quarter. */
  relativePeriod: RegExp;
  relativeKind: (m: RegExpExecArray) => string;
  /** S6: a comparison base right before the relative phrase ("than the previous year"). */
  comparisonBefore: RegExp;
  /** Periods that are never a year or quarter (H1, YTD, a month). Global. */
  otherPeriod: RegExp;
  /** Fix 4 (CTPO 2026-09-25): rolling or part-year wording ("the last 12 months", "year to date",
   *  "les huit premiers mois", "cumul à fin août"): anywhere in a number's concept clause (or its
   *  table row label, column header or caption), the number is not a full year's. */
  partYear: RegExp;
  /** Quarter spellings (non-global; callers add flags). */
  quarter: RegExp;
  /** The quarter number of a quarter token this pack spells ("T3 2025" -> "3"). */
  quarterNumber?: (token: string) => string | undefined;
  /** "A in/for/during P": group 1 must start (after `periodLead`) with the period. */
  periodAfter: RegExp;
  periodLead: RegExp;
  /** Measure sub-type (§8.2), tested in this order: share, growth, level, caption share. */
  shareAfter: RegExp;
  /** A share word before a number that has "%" right after it ("la part ... 40 %"). */
  sharePercentBefore?: RegExp;
  growthBefore: RegExp;
  /** A sign verb anywhere before a number that has "%" right after it. */
  growthVerbs: RegExp;
  growthAfter: RegExp;
  levelBefore: RegExp;
  shareCaption: RegExp;
  /** Fix 5 (CTPO 2026-09-25): a table caption or column header that marks growth ("Évolution (en
   *  %)", "variation (%)", "change (%)", "growth (%)", "% y/y"): its cells are growth rates. */
  growthHeader: RegExp;
  /** Sign words (§8.2): bind to the nearest number after them in the same clause. Global. */
  signUp: RegExp;
  signDown: RegExp;
  /** Fix 4b (CTPO 2026-09-25): a sign NOUN joined to the number right after it ("a decline of 3%"),
   *  tested on the text before the number. It sets the direction only there, never further along
   *  the clause as a sign verb does: "the decline in demand was offset by a 3% increase" is up. */
  signNounBefore?: { up: RegExp; down: RegExp };
  forecast: RegExp;
  /** numbers.ts qualifiers, negated forms first (§7 P4). */
  qualifiers: [RegExp, Qualifier][];
  /** numbers.ts: spans that are never a number candidate (quarter/half codes). Global. */
  skipTokens?: RegExp;
  /** Scale words, absolute factor (billion = 1e9). Used to tie a unit to its own number and to
   *  scale a currency amount; mass-unit scaling reads registry.scaleWords (bind.ts bindScale). */
  scale: Record<string, number>;
  /** A bare "other(s)" used as a list item ("other was 9%") -- for a residual component. */
  residualAsItem?: RegExp;
  /** Fiscal-year spellings ("FY25", "FY2024-25", "2024-25", "fiscal 2025"; global) and the month
   *  the fiscal year ends in (India: 3, March). A match naming one fiscal year is a "fiscal_year"
   *  period (fiscalYearLabel: "FY2025"); one spanning several ("FY21-25") is an "other" period. */
  fiscalYear?: { pattern: RegExp; endMonth: number };
};

// ── English: the patterns bind.ts / numbers.ts / check.ts carried before, unchanged ──────────
const EN_CUE_GAP = "(?:\\s+[A-Za-z$€]{1,5})?";
const EN_MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December";
const EN_MONTH_ABBR = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const EN_ORDINAL_QUARTER =
  "(?:first|second|third|fourth|1st|2nd|3rd|4th)\\s+quarter\\s+(?:of\\s+)?20\\d{2}";
const EN_COUNT = "\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen";
// Fix 4b: sign nouns, "<noun> of <number>". "growth of" makes the number a growth rate but gives
// no direction ("growth of -2%" is a fall), so it is a growth word only.
const EN_SIGN_NOUNS = {
  up: ["rise", "increase"],
  down: ["decline", "drop", "fall"],
  growthOnly: ["growth"],
};
const enNounOf = (nouns: string[]) => `\\b(?:${nouns.join("|")})\\s+of${EN_CUE_GAP}\\s*\\+?`;

export const EN: LangPack = {
  id: "en",
  clauseCut: /\b(?:while|whereas|but|against|compared with|versus|vs\.?|unlike)\b/gi,
  // ", and" only before a new subject (a word), never in a list of numbers ("40%, 25%, and 15%").
  subjectCut: /\b(?:while|whereas|but)\b|,\s+and\s+(?=\p{L})/giu,
  regionLike: /\b(?:countries|nations|economies|member states|provinces|the region)\b/i,
  relativePeriod:
    /\b(?:(?:the\s+)?(?:previous|prior|preceding|last)\s+(year|quarter)|(?:a|one)\s+(year|quarter)\s+(?:earlier|before|ago)|the\s+(year|quarter)\s+before)\b/i,
  relativeKind: (m) => (m[1] ?? m[2] ?? m[3] ?? "").toLowerCase(),
  comparisonBefore:
    /\b(?:than|compared\s+(?:with|to)|versus|vs\.?|from|over|on|above|below|relative\s+to|against|since)\s*$/i,
  otherPeriod: new RegExp(
    `\\bH[12]\\s?20\\d{2}\\b` +
      `|\\bYTD\\b|\\bLTM\\b` +
      `|\\b(?:${EN_MONTHS})\\s+20\\d{2}\\b` +
      `|\\b(?:${EN_MONTH_ABBR})[\\u2010-\\u2015-](?:${EN_MONTH_ABBR})\\s+20\\d{2}\\b`,
    "gi"
  ),
  partYear: new RegExp(
    `\\b(?:(?:last|first|past)\\s+(?:${EN_COUNT})[\\s-]+months?|year[\\s-]+to[\\s-]+date|YTD` +
      `|(?:12|twelve)[\\s-]+months?[\\s-]+rolling|rolling\\s+(?:12|twelve)[\\s-]+months?)\\b`,
    "i"
  ),
  // Quarter forms (§8 Period row; the 2026-09-24 pages also write "Q3-2025", "Q2-25", "Q1-26"). A
  // two-digit year only with a separator or glued ("Q2-25", "Q3'25", "3Q26"), never after a bare
  // space ("Q1 20 days").
  quarter: new RegExp(
    `\\bQ[1-4](?:\\s?20\\d{2}|\\s?[-\\u2010-\\u2013'\\u2019]\\s?(?:20)?\\d{2})(?!\\d)|\\b[1-4]Q\\s?(?:20)?\\d{2}(?!\\d)|\\b${EN_ORDINAL_QUARTER}\\b`,
    "i"
  ),
  periodAfter: /^\s*(?:[A-Za-z%/$€]+\s+)?(?:in|for|during)\s+(.*)/i,
  periodLead: /^(?:the\s+)?/i,
  shareAfter: /^\s*%?\s*(?:share|of the market)\b/i,
  // "by A"; fix 4b: "a decline of A", "an increase of A", "growth of A".
  growthBefore: new RegExp(
    `(?:\\bby\\b${EN_CUE_GAP}|${enNounOf([...EN_SIGN_NOUNS.up, ...EN_SIGN_NOUNS.down, ...EN_SIGN_NOUNS.growthOnly])})\\s*$`,
    "i"
  ),
  growthVerbs: /\b(?:rose|fell|grew|declined|up|down|increased|dropped)\b/i,
  growthAfter: /^\s*%\s*growth\b/i,
  // "to/at/reached/was/stood at/totalled A" (§8.2), and "from A" ("rose FROM 42.1 Mt in 2024 TO
  // 43.0 Mt in 2025" states a level at each end). Fix 5: "expected to reach A", "set to reach A".
  levelBefore: new RegExp(
    `\\b(?:to|at|reached|was|stood at|totalled|from|expected\\s+to\\s+reach|set\\s+to\\s+reach)\\b${EN_CUE_GAP}\\s*$`,
    "i"
  ),
  shareCaption: /\bshare\b/i,
  growthHeader:
    /\b(?:change|growth|variation)\b[^()|]{0,80}\(\s*(?:in\s+)?%\s*\)|%\s*(?:y\/y|yoy|y-o-y)(?![a-z])/i,
  signUp: /\b(?:rose|up|grew|increased)\b/gi,
  signDown: /\b(?:fell|down|declined|dropped)\b/gi,
  signNounBefore: {
    up: new RegExp(`${enNounOf(EN_SIGN_NOUNS.up)}\\s*$`, "i"),
    down: new RegExp(`${enNounOf(EN_SIGN_NOUNS.down)}\\s*$`, "i"),
  },
  // Forecast wording (F5a): forecast(s), projected, expected, outlook, will, "2026e"/"2026F",
  // "Bal3Q26", "balance of"; fix 5: "set to reach".
  forecast:
    /\b(?:forecasts?|projected|expected|outlook|will|set\s+to\s+reach)\b|\b20\d{2}[eEfF]\b|\bbal(?:ance)?\s*(?:of\s*)?(?:Q[1-4]|[1-4]Q)\s?(?:20)?\d{2}\b|\bbalance of\b/i,
  qualifiers: [
    [/\b(?:no more than|not more than|at most)\s*$/i, "upper"],
    [/\b(?:no less than|not less than|at least|in excess of)\s*$/i, "lower"],
    [/\b(?:more than|over|above)\s*$/i, "lower"],
    [/\b(?:less than|under|up to|below)\s*$/i, "upper"],
    [/\b(?:about|around|c\.|approx\.?)\s*$/i, "approx"],
    [/\b(?:estimated|est\.)\s*$/i, "estimate"],
  ],
  // Key order is the order the unit-owner pattern listed them in.
  scale: { million: 1e6, mn: 1e6, bn: 1e9, billion: 1e9, thousand: 1e3, mio: 1e6, k: 1e3 },
  residualAsItem: /\bothers?\s*(?:was|were|is|are|at|made up|accounted for|:|–|-|\(|\d)/i,
};

// ── French ────────────────────────────────────────────────────────────────────────────────────
const L = "(?<![\\p{L}])"; // no letter before
const R = "(?![\\p{L}])"; // no letter after
const w = (alt: string, flags = "iu") => new RegExp(`${L}(?:${alt})${R}`, flags);
const FR_MONTHS =
  "janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre";
const FR_UP =
  "progress(?:e|ent|ait|aient|é|ée|és|ées|ion)|hausses?|augment(?:e|ent|ait|aient|é|ée|és|ées|ation)|croissance|croît|croissent|rebond(?:it|issent|i)?";
// The nouns "une hausse / progression / baisse / diminution de X %" are here too: in French they bind
// as sign words anywhere before their number, and "<noun> de" is a growth phrase (growthBefore).
// Fix 4b: the verb "baisser" in every form, "baissent" included (it bound as a level before).
const FR_DOWN =
  "recul(?:e|ent|ait|aient|é|ée|és|ées)?|baiss(?:e|es|ent|ait|aient|é|ée|és|ées)|diminu(?:e|ent|ait|aient|é|ée|és|ées|tion)|repli|replié|contraction|chute|chuté";
const FR_ORDINAL = "(?:[1-4](?:er|re|e|ème|nd)|premier|deuxième|second|troisième|quatrième)";
const FR_ORDINAL_INDEX: Record<string, string> = {
  premier: "1",
  deuxième: "2",
  second: "2",
  troisième: "3",
  quatrième: "4",
};
const FR_CUE_GAP = "(?:\\s+(?:EUR|USD|€|\\$))?";
const FR_COUNT = "\\d{1,2}|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|dix-huit";

export const FR: LangPack = {
  id: "fr",
  clauseCut: w("tandis que|alors que|mais|contre|par rapport à|comparé à|comparativement à", "giu"),
  // The CTPO's list, plus ", et" before a new subject: the French form of English ", and".
  subjectCut: new RegExp(
    `${L}(?:tandis que|alors que|contre|mais)${R}|,\\s+et\\s+(?=\\p{L})`,
    "giu"
  ),
  regionLike: w("pays|États membres|la région|régions"),
  relativePeriod: w(
    "l['’](?:année|an)\\s+(?:précédente|dernière|passée|dernier|passé)|un an (?:plus tôt|auparavant)|le trimestre (?:précédent|dernier)"
  ),
  relativeKind: (m) => (/trimestre/i.test(m[0]) ? "quarter" : "year"),
  comparisonBefore:
    /(?<![\p{L}])(?:que|qu['’]|par rapport à|comparée?s? à|vis-à-vis de|sur|depuis|contre)\s*$/iu,
  otherPeriod: new RegExp(
    `${L}(?:S[12]|${FR_ORDINAL}\\s+semestre|(?:premier|second|deuxième)\\s+semestre)\\s+(?:de\\s+)?20\\d{2}(?!\\d)` +
      `|${L}(?:${FR_MONTHS})\\s+20\\d{2}(?!\\d)`,
    "giu"
  ),
  // "sur les douze derniers mois", "les 8 premiers mois", "(en) cumul à fin août", "en glissement
  // annuel sur <period>" (not "sur l'année": that is the full year), "12 mois glissants".
  partYear: new RegExp(
    `${L}(?:(?:${FR_COUNT})\\s+(?:derniers|premiers)\\s+mois|cumul\\s+(?:à\\s+)?fin\\s+(?:${FR_MONTHS})` +
      `|en\\s+glissement\\s+annuel\\s+sur(?!\\s+(?:l['’]ensemble\\s+de\\s+)?l['’](?:année|exercice))|(?:12|douze)\\s+mois\\s+glissants?)${R}`,
    "iu"
  ),
  quarter: new RegExp(
    `${L}T[1-4]\\s?20\\d{2}(?!\\d)|${L}${FR_ORDINAL}\\s+trimestre\\s+(?:de\\s+)?20\\d{2}(?!\\d)`,
    "iu"
  ),
  quarterNumber: (t) => {
    const code = /^T([1-4])/i.exec(t)?.[1];
    if (code) return code;
    const ord = /^([1-4])(?:er|re|e|ème|nd)\s+trimestre/i.exec(t)?.[1];
    if (ord) return ord;
    const word = /^(premier|deuxième|second|troisième|quatrième)\s+trimestre/i.exec(t)?.[1];
    return word ? FR_ORDINAL_INDEX[word.toLowerCase()] : undefined;
  },
  // "11,1 milliards d'euros en 2025", "sur l'année 2025", "au cours de l'exercice 2024".
  periodAfter:
    /^\s*(?:[^\s\d]+\s+){0,3}?(?:en|pour|sur|durant|pendant|au cours de)\s+(?:(?:l['’]|le |la )?(?:année|exercice|ensemble de l['’]année)\s+)?(.*)/iu,
  periodLead: /^/,
  // "40 % du marché", "73 % de la consommation", "62 % des ventes": a share of something.
  shareAfter: /^\s*%\s*(?:du|de la|de l['’]|des)(?![\p{L}])/iu,
  sharePercentBefore: w("part|parts|représente|représentent|représentait|représentaient"),
  // "recule de 2,1 %", "en hausse de 3 %", "une croissance annuelle de 4 %".
  growthBefore: new RegExp(
    `${L}(?:${FR_UP}|${FR_DOWN}|évolution|progression|variation)(?:\\s+[\\p{L}'’]+){0,2}\\s+(?:de|d['’])\\s*[+-]?\\s*$`,
    "iu"
  ),
  growthVerbs: w(`${FR_UP}|${FR_DOWN}`),
  growthAfter:
    /^\s*%\s*(?:de croissance|de hausse|de baisse|d['’]augmentation|de progression)(?![\p{L}])/iu,
  levelBefore: new RegExp(
    `${L}(?:à|atteint|atteignent|atteignait|atteignaient|atteindre|s['’]él[eè]v(?:e|ent|ait|aient) à|s['’]établi(?:t|ssent|ssait|ssaient) à|totalise|totalisent|totalisait|est de|sont de|était de|de)${R}${FR_CUE_GAP}\\s*$`,
    "iu"
  ),
  shareCaption: w("part|parts|répartition"),
  growthHeader: new RegExp(
    `${L}(?:évolution|variation|croissance)${R}[^()|]{0,80}\\(\\s*(?:en\\s+)?%\\s*\\)`,
    "iu"
  ),
  signUp: w(FR_UP, "giu"),
  signDown: w(FR_DOWN, "giu"),
  forecast: w(
    "prévisions?|prévue?s?|attendue?s?|estimations?|projections?|perspectives?|devrai(?:t|ent)|sera|seront"
  ),
  qualifiers: [
    [/(?<![\p{L}])(?:pas plus de|au plus|au maximum)\s*$/iu, "upper"],
    [/(?<![\p{L}])(?:pas moins de|au moins|au minimum)\s*$/iu, "lower"],
    [/(?<![\p{L}])(?:plus de|supérieure?s? à|au-delà de|dépassant)\s*$/iu, "lower"],
    [/(?<![\p{L}])(?:moins de|inférieure?s? à|jusqu['’]à|en dessous de)\s*$/iu, "upper"],
    [
      /(?<![\p{L}])(?:environ|près de|autour de|quelque|approximativement|de l['’]ordre de|presque)\s*$/iu,
      "approx",
    ],
    [/(?<![\p{L}])(?:estimée?s? à)\s*$/iu, "estimate"],
  ],
  skipTokens:
    /(?<![\p{L}\d])(?:T[1-4]|S[12])(?![\p{L}\d])|(?<![\p{L}\d])[1-4](?:er|re|e|ème|nd)(?=\s+(?:trimestre|semestre))/gu,
  scale: {
    millier: 1e3,
    milliers: 1e3,
    million: 1e6,
    millions: 1e6,
    M: 1e6,
    milliard: 1e9,
    milliards: 1e9,
    Md: 1e9,
    Mds: 1e9,
  },
};

// ── Indian English (2026-09-25, section C): English as above, plus lakh (1e5) and crore (1e7) as
// scale words, and Indian fiscal years (1 April to 31 March, named by the year they end in: FY25 =
// FY2025 = 2024-25 = "fiscal 2025"). A quarter, half or nine months of a fiscal year ("Q3FY25",
// "H1 FY26", "9MFY25", "FYTD") is an "other" period, never the full year. A registry opts in with
// languages ["en-in"]; the "en" pack is unchanged, so sections A and B read exactly as before.
const IN_YY = "(?:19|20)?\\d{2}";
const IN_SEP = "[-\\u2010-\\u2014/]";
const IN_FY = `FY\\s?['\\u2019]?${IN_YY}(?:\\s?${IN_SEP}\\s?(?:FY\\s?['\\u2019]?)?${IN_YY})?`;
const IN_SPLIT_YEAR = `(?:19|20)\\d{2}${IN_SEP}(?:(?:19|20)\\d{2}|\\d{2})`;
const IN_PART_FY = `\\b(?:(?:Q[1-4]|[1-4]Q|H[12]|[1-9]M)\\s?${IN_FY}(?![\\d%])|FYTD)`;
const IN_FISCAL =
  `\\b${IN_FY}(?:[EF]\\b)?(?![\\d%])` +
  `|\\b(?:fiscal(?:\\s+year)?|financial\\s+year)\\s+(?:${IN_FY}|${IN_SPLIT_YEAR}|(?:19|20)\\d{2})(?![\\d%])` +
  `|\\b${IN_SPLIT_YEAR}(?![\\d%]|\\.\\d)`;

export const EN_IN: LangPack = {
  ...EN,
  id: "en-in",
  otherPeriod: new RegExp(`${IN_PART_FY}|${EN.otherPeriod.source}`, "gi"),
  forecast: new RegExp(`${EN.forecast.source}|\\bFY\\s?['\\u2019]?${IN_YY}[EF]\\b`, "i"),
  skipTokens: new RegExp(
    `(?:\\b(?:Q[1-4]|[1-4]Q|H[12]|[1-9]M)\\s?|\\b)${IN_FY}(?:[EF]\\b)?(?![\\d%])|\\b${IN_SPLIT_YEAR}(?![\\d%]|\\.\\d)`,
    "gi"
  ),
  scale: {
    ...EN.scale,
    lakh: 1e5,
    lakhs: 1e5,
    crore: 1e7,
    crores: 1e7,
    cr: 1e7,
    "lakh crore": 1e12,
  },
  fiscalYear: { pattern: new RegExp(IN_FISCAL, "gi"), endMonth: 3 },
};

export const PACKS: Record<LangId, LangPack> = { en: EN, fr: FR, "en-in": EN_IN };
/** For helpers called without a registry (unit tests of the English traps): English only. */
export const EN_ONLY: readonly LangPack[] = [EN];

/** A period token in any pack's "other" spelling (never a year or quarter). */
export function isOtherPeriod(token: string): boolean {
  return Object.values(PACKS).some((p) =>
    new RegExp(`^(?:${p.otherPeriod.source})$`, p.otherPeriod.flags.replace("g", "")).test(token)
  );
}
/** A period token in any pack's quarter spelling. */
export function isQuarterToken(token: string): boolean {
  return Object.values(PACKS).some((p) =>
    new RegExp(`^(?:${p.quarter.source})$`, p.quarter.flags).test(token.trim())
  );
}
/** A period token in any pack's fiscal-year spelling: one fiscal year or a span of several. */
export function isFiscalYearToken(token: string): boolean {
  return Object.values(PACKS).some(
    (p) =>
      p.fiscalYear && new RegExp(`^(?:${p.fiscalYear.pattern.source})$`, "i").test(token.trim())
  );
}

const FY_PARTS =
  /^(?:FY\s?['’]?|(?:fiscal(?:\s+year)?|financial\s+year)\s+(?:FY\s?['’]?)?)?((?:19|20)?\d{2})(?:\s?[-‐-—/]\s?(?:FY\s?['’]?)?((?:19|20)?\d{2}))?[EF]?$/i;
/** One spelling for one fiscal year, named by the calendar year it ends in: "FY25", "FY 2025",
 *  "FY2024-25", "2024-25", "2024-2025", "fiscal 2025" -> "FY2025". Undefined for a span of several
 *  years ("FY21-25", "2020-24"), a bare calendar year ("2025") or anything else. */
export function fiscalYearLabel(token: string): string | undefined {
  const t = token.trim();
  const m = FY_PARTS.exec(t);
  if (!m) return undefined;
  const named = /^(?:FY|fiscal|financial)/i.test(t);
  const full = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  if (!m[2]) return named ? `FY${full(m[1]!)}` : undefined;
  if (!named && m[1]!.length !== 4) return undefined;
  const start = full(m[1]!);
  const end =
    m[2].length === 2
      ? start - (start % 100) + Number(m[2]) + (Number(m[2]) < start % 100 ? 100 : 0)
      : Number(m[2]);
  return end === start + 1 ? `FY${end}` : undefined;
}

/** The last day of a fiscal year ("FY2025" -> 31 March 2025 for India), from the pack that spells
 *  fiscal years; null when the label does not parse or no pack has fiscal years. */
export function fiscalYearEnd(period: string): Date | null {
  const label = fiscalYearLabel(period);
  const endMonth = Object.values(PACKS).find((p) => p.fiscalYear)?.fiscalYear?.endMonth;
  if (!label || !endMonth) return null;
  return new Date(Date.UTC(Number(label.slice(2)), endMonth, 0));
}
