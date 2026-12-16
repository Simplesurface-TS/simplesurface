// Free-form grader, step 2 (slice 1A): re-read a cited page and find the sentence that holds the
// number -- as written, or in an equivalent form (1.2 million = 12 lakh = 1,200,000; 12% = 12 per
// cent), or rounded (the section's "11.5 lakh" for the page's "11,50,790").
//
// GPT-Researcher's output carries links, not quoted passages (ENGINE-DESIGN "Research loop pick"),
// so this is how a free-form number gets its passage. The page is cut into passages by probe0's own
// cutPage (table rows keep their header, caption and row label); every number on it is read by
// probe0's extractCandidates with the page's own decimal convention (detectConvention); scale words
// and periods by quantity.ts, the same reader extract.ts uses on the section's side.
import { cutPage, sentenceSpanAt } from "../probe0/cut.js";
import { EN_IN } from "../probe0/lang.js";
import { detectConvention, extractCandidates } from "../probe0/numbers.js";
import type { Passage } from "../probe0/types.js";
import { cellIndexAt, type ExtractedNumber } from "./extract.js";
import { applyLabelHints, periodNear, readQuantity } from "./quantity.js";

export type PageText = {
  url: string;
  title?: string;
  text: string;
  publishedDate?: string | null;
};

/** The shape value_settled's `passage` already carries (probe0/run.ts logValueSettled). */
export type EvidencePassage = Pick<
  Passage,
  "kind" | "text" | "locator" | "heading" | "caption" | "headers" | "rowLabel"
>;

/** exact: same numeral, same scale. equivalent: same value written another way. rounded: the
 *  section rounds the page's figure. other_scale: same numeral, a different scale word (a mismatch
 *  the grader reports). */
export type MatchKind = "exact" | "equivalent" | "rounded" | "other_scale";

export type PageFigure = {
  match: MatchKind | "near";
  passage: EvidencePassage;
  /** Where the figure sits in `passage.text`. */
  span: { start: number; end: number };
  /** The figure as the page writes it ("11,50,790", "11.5 lakh", "₹10,900 crore"). */
  valueText: string;
  value: number;
  factor: number;
  scaleWord?: string;
  percent?: "%" | "pp" | "bps";
  currency?: string;
  period?: string;
  /** Share of the section sentence's content words found around the figure on the page (0-1). */
  overlap: number;
  score: number;
};

export type Reread = {
  /** The best place on the page that holds the number (any MatchKind), or null. */
  hit: PageFigure | null;
  /** When there is no hit: the closest figure (within 25%) in the most similar passage. */
  nearest: PageFigure | null;
};

const STOP = new Set(
  "the and for with from that this was were are has had have its their into than over per cent percent which while also about more less such been will would can could should india indian year years fiscal".split(
    " "
  )
);
function contentWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z][a-z-]{2,}/g) ?? []).filter((w) => !STOP.has(w)));
}

const WEIGHT: Record<MatchKind, number> = {
  exact: 4,
  equivalent: 3.5,
  rounded: 2.5,
  other_scale: 1,
};

function close(a: number, b: number, relTol = 1e-9): boolean {
  return Math.abs(a - b) <= relTol * Math.max(1, Math.abs(a), Math.abs(b));
}

/** A writer's rescale (the page's "11,49,700 units", the sentence's "1,149.7 thousand") is never
 *  exact to the last digit -- the numbers still agree once the scale words are applied, within a
 *  small tolerance for how people round when they convert. Bug fixed 2026-09-27: on a real run this
 *  landed most doubts as "check_this" for numbers that were, in fact, on the page -- the section's
 *  own value simply never fell within `close()`'s near-exact 1e-9, and a genuine but small
 *  conversion difference (half a percent or so) can also straddle a rounding boundary the "rounded"
 *  check below misses (its round-to-declared-precision test is exact, not tolerant). A real scale
 *  mismatch (lakh quoted as if it were million, say) differs by at least 10x -- worlds outside this
 *  tolerance -- so widening it here cannot hide one.
 *
 *  Gated on a scale word actually being in play (`factor !== 1` on either side): two BARE numbers
 *  (no scale word, most often percentages) that merely happen to be close are not a units question
 *  at all, and must keep the tight tolerance -- the section-c fixture's "Others: 14.16%" is not the
 *  unrelated page's "-14.11%" (a different company's, different table's figure) just because the
 *  two are 0.4% apart; widening this for bare numbers turned that real miss into a false "found". */
const SCALE_TOLERANCE = 0.005;

/**
 * The re-read's thresholds, as fractions. The defaults are the constants this file has always used; deep research's
 * number check passes its bench settings (deep-research/checks/number-grade.ts).
 *   scale:       how far apart two figures may be once scale words are applied ("equivalent");
 *   rounded:     how far a rounded headline figure may be from the page's ("rounded");
 *   nearBand:    how far a figure may be and still be shown as the closest one;
 *   nearOverlap: the share of the sentence's words a closest figure needs around it.
 */
export type RereadTolerances = {
  scale: number;
  rounded: number;
  nearBand: number;
  nearOverlap: number;
};
export const DEFAULT_TOLERANCES: RereadTolerances = {
  scale: SCALE_TOLERANCE,
  rounded: 0.05,
  nearBand: 0.25,
  nearOverlap: 0.6,
};

/** How the page's figure relates to the section's number, or null when it is another number. */
function matchOf(
  num: ExtractedNumber,
  pageMagnitude: number,
  factor: number,
  tol: RereadTolerances = DEFAULT_TOLERANCES
): MatchKind | null {
  const m = Math.abs(num.magnitude);
  const pm = Math.abs(pageMagnitude);
  const pv = pm * factor;
  const v = Math.abs(num.value);
  if (close(pm, m) && factor === num.factor) return "exact";
  const scaled = factor !== 1 || num.factor !== 1;
  if (close(pv, v, scaled ? tol.scale : undefined)) return "equivalent";
  // Rounded: a plainly rounded headline figure ("about 9 million" for 8.7 million) -- looser than
  // the tolerance above (5%), but only when it also rounds to the section's own written precision,
  // so it never overrides a real disagreement just because it's in the right ballpark.
  const inSectionScale = pv / num.factor;
  const p = 10 ** num.decimals;
  if (
    m > 0 &&
    Math.round(inSectionScale * p) === Math.round(m * p) &&
    Math.abs(inSectionScale - m) / m <= tol.rounded
  )
    return "rounded";
  if (close(pm, m) && factor !== num.factor) return "other_scale";
  return null;
}

/** One number as a page states it, read once per page (figuresOf) and matched many times. */
type Figure = {
  magnitude: number;
  q: ReturnType<typeof readQuantity>;
  period?: string;
  passage: EvidencePassage;
  offset: number;
  valueText: string;
  words: Set<string>;
};

const figureCache = new WeakMap<PageText, Figure[]>();

/** Every number on the page with its scale, per cent, currency, period, sentence and nearby words.
 *  Cached per page object: a section re-reads the same page for many numbers. */
function figuresOf(page: PageText): Figure[] {
  const cached = figureCache.get(page);
  if (cached) return cached;
  const convention = detectConvention(page.text);
  const out: Figure[] = [];
  for (const p of cutPage("P", page.text)) {
    const tableWords =
      p.kind === "table_row"
        ? contentWords([p.caption, (p.headers ?? []).join(" "), p.text].filter(Boolean).join(" "))
        : contentWords(p.text);
    for (const c of extractCandidates(p.text, convention, [EN_IN])) {
      const first = c.raw.search(/\d/);
      let last = c.raw.length - 1;
      while (last > first && !/\d/.test(c.raw[last]!)) last--;
      const coreStart = c.start + first;
      const coreEnd = c.start + last + 1;
      const q = readQuantity(p.text, coreStart, coreEnd);
      let period: string | undefined;
      let passage: EvidencePassage;
      let offset = 0;
      if (p.kind === "table_row") {
        const header = p.headers?.[cellIndexAt(p.text, coreStart)];
        applyLabelHints(q, [header, p.rowLabel, p.caption]);
        period =
          periodNear(header ?? "", 0, 0) ??
          periodNear(p.rowLabel ?? "", 0, 0) ??
          periodNear(p.caption ?? "", 0, 0) ??
          periodNear(p.heading ?? "", 0, 0);
        passage = pick(p, p.text);
      } else {
        const s = sentenceSpanAt(p.text, coreStart);
        const sentence = p.text.slice(s.start, s.end);
        offset = s.start;
        period =
          periodNear(sentence, coreStart - s.start, coreEnd - s.start) ??
          periodNear(p.heading ?? "", 0, 0);
        passage = pick(p, sentence.trimEnd());
      }
      out.push({
        magnitude: c.value,
        q,
        ...(period ? { period } : {}),
        passage,
        offset,
        valueText: p.text.slice(q.start, q.end),
        words: tableWords,
      });
    }
  }
  figureCache.set(page, out);
  return out;
}

/** Finds the number on one page. Pure: the page text is given. */
export function rereadNumber(
  num: ExtractedNumber,
  page: PageText,
  tol: RereadTolerances = DEFAULT_TOLERANCES
): Reread {
  const sentenceWords = contentWords(num.context);
  const smallBare =
    num.decimals === 0 && Math.abs(num.magnitude) < 100 && num.factor === 1 && !num.percent;
  let hit: PageFigure | null = null;
  let nearest: PageFigure | null = null;

  for (const f of figuresOf(page)) {
    const { q } = f;
    const match = matchOf(num, f.magnitude, q.factor, tol);
    const pv = Math.abs(f.magnitude) * q.factor;
    const v = Math.abs(num.value);
    const rel = v ? Math.abs(pv - v) / v : Infinity;
    if (!match && rel > tol.nearBand) continue;
    let shared = 0;
    for (const w of sentenceWords) if (f.words.has(w)) shared++;
    const overlap = sentenceWords.size ? shared / sentenceWords.size : 0;
    const figure = (kind: PageFigure["match"], score: number): PageFigure => ({
      match: kind,
      passage: f.passage,
      span: { start: q.start - f.offset, end: q.end - f.offset },
      valueText: f.valueText,
      value: pv,
      factor: q.factor,
      ...(q.scaleWord ? { scaleWord: q.scaleWord } : {}),
      ...(q.percent ? { percent: q.percent } : {}),
      ...(q.currency ? { currency: q.currency } : {}),
      ...(f.period ? { period: f.period } : {}),
      overlap,
      score,
    });

    if (match) {
      // A bare small count ("5 OEMs") is on almost every page: it needs its words beside it.
      if (shared < Math.min(smallBare ? 2 : 1, sentenceWords.size)) continue;
      let score = WEIGHT[match] + 2 * overlap;
      if (num.period && f.period) score += num.period === f.period ? 1 : -1.5;
      if ((num.percent ?? null) !== (q.percent ?? null)) score -= 2;
      if (num.currency && q.currency && num.currency !== q.currency) score -= 1;
      if (!hit || score > hit.score) hit = figure(match, score);
      continue;
    }
    // A near miss is only worth showing where most of the sentence's words are too (the replayed
    // run's first near misses were other tables' figures that shared one or two words).
    if (
      (num.percent ?? null) === (q.percent ?? null) &&
      shared >= 2 &&
      overlap >= tol.nearOverlap
    ) {
      const score = 2 * overlap - rel;
      if (!nearest || score > nearest.score) nearest = figure("near", score);
    }
  }
  return { hit, nearest: hit ? null : nearest };
}

function pick(p: Passage, text: string): EvidencePassage {
  return {
    kind: p.kind,
    text,
    locator: p.locator,
    ...(p.heading !== undefined ? { heading: p.heading } : {}),
    ...(p.caption !== undefined ? { caption: p.caption } : {}),
    ...(p.headers !== undefined ? { headers: p.headers } : {}),
    ...(p.rowLabel !== undefined ? { rowLabel: p.rowLabel } : {}),
  };
}
