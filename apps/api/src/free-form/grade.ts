// Free-form grader, step 3 (slice 1A): every extracted number gets a state -- "found" (its cited
// page holds it, and nothing about it disagrees) or "check_this" (with plain reasons) -- and is
// never dropped (ENGINE-DESIGN "Goal, ruled on 2026-09-26": in free-form mode a failed check flags,
// it does not block). The sentence check is a grader here, a gate in template mode.
import type { ExtractedNumber, LoopSource } from "./extract.js";
import {
  DEFAULT_TOLERANCES,
  rereadNumber,
  type EvidencePassage,
  type PageFigure,
  type PageText,
  type RereadTolerances,
} from "./reread.js";

export type DoubtCode =
  | "no_citation"
  | "page_unreadable"
  | "not_on_page"
  | "found_elsewhere"
  | "other_scale"
  | "period"
  | "percent"
  | "currency";

export type EvidenceSource = { url: string; title: string; host: string; pageDate: string | null };

export type GradedNumber = {
  id: string;
  state: "found" | "check_this";
  /** The number as the section states it, scale applied (11.5 lakh -> 1150000). */
  value: number;
  unit?: string;
  currency?: string;
  period?: string;
  /** The figure as the section writes it, and where (section markdown offsets). */
  written: string;
  start: number;
  end: number;
  sentence: string;
  /** The page's sentence (or table row) that holds it -- or, for a flag, the closest one. */
  passage?: EvidencePassage;
  source?: EvidenceSource;
  /** The figure as the page writes it, so a viewer can mark it in the passage. */
  sourceValueText?: string;
  match?: PageFigure["match"];
  /** Plain sentences, one per doubt; empty when found. */
  doubts: string[];
  codes: DoubtCode[];
};

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function sourceOf(page: PageText, sources: readonly LoopSource[]): EvidenceSource {
  const title = page.title || sources.find((s) => s.url === page.url)?.title || hostOf(page.url);
  return { url: page.url, title, host: hostOf(page.url), pageDate: page.publishedDate ?? null };
}

const SCALE_NAME = (w: string | undefined) => (w ? w.toLowerCase() : "units");

/**
 * The doubts' words, one template per case ("{{name}}" fills). Deep research's number check passes its bench copy
 * (copy:check.number_grade.DOUBTS); the old engine uses these, as it always did.
 */
export const DOUBT_WORDS = {
  other_scale: "The page gives the figure in {{page_scale}}, the sentence in {{scale}}.",
  period: "The page gives {{page_period}}; the sentence says {{period}}.",
  percent_missing:
    "The page gives {{page_value}} with no per cent sign; the sentence says {{written}}.",
  percent_extra: "The page gives {{page_value}}, a per cent; the sentence says {{written}}.",
  percent_other: "The page gives {{page_value}}; the sentence says {{written}}.",
  currency: "The page gives the figure in {{page_currency}}; the sentence in {{currency}}.",
  no_citation: "No source is cited for this number.",
  unreadable_one: "The cited page could not be read.",
  unreadable_many: "The cited pages could not be read.",
  not_on_page_one: "The cited page does not contain this number.",
  not_on_page_many: "The cited pages do not contain this number.",
  found_elsewhere: "Another source of this section, {{host}}, gives {{page_value}}.",
  nearest: "The closest figure on the page is {{page_value_period}}.",
} as const;
export type DoubtWords = Record<keyof typeof DOUBT_WORDS, string>;

/** How a grade runs: the re-read's thresholds and the doubts' words. Both default to what the old engine used. */
export type GradeOptions = { tol?: RereadTolerances; words?: DoubtWords };

const say = (t: string, vars: Record<string, string>) =>
  t.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, n: string) =>
    Object.prototype.hasOwnProperty.call(vars, n) ? vars[n]! : m
  );

/** What disagrees between the section's number and the page's figure that holds it. */
function disagreements(
  num: ExtractedNumber,
  hit: PageFigure,
  w: DoubtWords = DOUBT_WORDS
): [DoubtCode, string][] {
  const out: [DoubtCode, string][] = [];
  if (hit.match === "other_scale")
    out.push([
      "other_scale",
      say(w.other_scale, {
        page_scale: SCALE_NAME(hit.scaleWord),
        scale: SCALE_NAME(num.scaleWord),
      }),
    ]);
  // The nearest-period heuristic (extract.ts) picks whichever period sits closest to the
  // number, but a sentence naming two periods ("FY2026 ... a year-on-year increase of
  // 21.81% from ... in FY2025") states both -- the page's period is not a mismatch just
  // because it is not the nearest one. Only raise the doubt when the page's period is
  // nowhere in the number's own sentence.
  if (num.period && hit.period && num.period !== hit.period && !num.sentence.includes(hit.period))
    out.push(["period", say(w.period, { page_period: hit.period, period: num.period })]);
  if ((num.percent ?? null) !== (hit.percent ?? null)) {
    const t =
      num.percent && !hit.percent
        ? w.percent_missing
        : !num.percent && hit.percent
          ? w.percent_extra
          : w.percent_other;
    out.push(["percent", say(t, { page_value: hit.valueText, written: num.written })]);
  }
  if (num.currency && hit.currency && num.currency !== hit.currency)
    out.push([
      "currency",
      say(w.currency, { page_currency: hit.currency, currency: num.currency }),
    ]);
  return out;
}

type Located = { page: PageText; figure: PageFigure };

function best(
  num: ExtractedNumber,
  pages: PageText[],
  tol: RereadTolerances
): { hit?: Located; nearest?: Located } {
  let hit: Located | undefined;
  let nearest: Located | undefined;
  for (const page of pages) {
    const r = rereadNumber(num, page, tol);
    if (r.hit && (!hit || r.hit.score > hit.figure.score)) hit = { page, figure: r.hit };
    if (r.nearest && (!nearest || r.nearest.score > nearest.figure.score))
      nearest = { page, figure: r.nearest };
  }
  return { ...(hit ? { hit } : {}), ...(nearest ? { nearest } : {}) };
}

/** Grades one number against the pages read. `pages` maps a URL to its text, or null when it
 *  could not be read; a URL missing from the map was not read at all (treated the same). */
function gradeNumber(
  num: ExtractedNumber,
  pages: ReadonlyMap<string, PageText | null>,
  sources: readonly LoopSource[] = [],
  opts: GradeOptions = {}
): GradedNumber {
  const tol = opts.tol ?? DEFAULT_TOLERANCES;
  const w = opts.words ?? DOUBT_WORDS;
  const base = {
    id: num.id,
    value: num.value,
    ...(num.unit ? { unit: num.unit } : {}),
    ...(num.currency ? { currency: num.currency } : {}),
    ...(num.period ? { period: num.period } : {}),
    written: num.written,
    start: num.start,
    end: num.end,
    sentence: num.sentence,
  };
  const withEvidence = (at: Located) => ({
    passage: at.figure.passage,
    source: sourceOf(at.page, sources),
    sourceValueText: at.figure.valueText,
    match: at.figure.match,
  });

  const cited = [...new Set(num.citations.map((c) => c.url))];
  const citedPages = cited.map((u) => pages.get(u)).filter((p): p is PageText => !!p);
  const found = best(num, citedPages, tol);

  if (found.hit) {
    const doubts = disagreements(num, found.hit.figure, w);
    return {
      ...base,
      state: doubts.length ? "check_this" : "found",
      ...withEvidence(found.hit),
      doubts: doubts.map((d) => d[1]),
      codes: doubts.map((d) => d[0]),
    };
  }

  // Not on any cited page: say why, then look at the section's other sources, then the nearest miss.
  const codes: DoubtCode[] = [];
  const doubts: string[] = [];
  if (!cited.length) {
    codes.push("no_citation");
    doubts.push(w.no_citation);
  } else if (!citedPages.length) {
    codes.push("page_unreadable");
    doubts.push(cited.length > 1 ? w.unreadable_many : w.unreadable_one);
  } else {
    codes.push("not_on_page");
    doubts.push(cited.length > 1 ? w.not_on_page_many : w.not_on_page_one);
  }
  const others = [...pages.entries()]
    .filter(([u, p]) => !cited.includes(u) && p)
    .map(([, p]) => p!);
  const elsewhere = best(num, others, tol).hit;
  if (elsewhere) {
    codes.push("found_elsewhere");
    doubts.push(
      say(w.found_elsewhere, {
        host: hostOf(elsewhere.page.url),
        page_value: elsewhere.figure.valueText,
      })
    );
    return { ...base, state: "check_this", ...withEvidence(elsewhere), doubts, codes };
  }
  if (found.nearest) {
    const n = found.nearest.figure;
    doubts.push(
      say(w.nearest, { page_value_period: `${n.valueText}${n.period ? ` (${n.period})` : ""}` })
    );
    return { ...base, state: "check_this", ...withEvidence(found.nearest), doubts, codes };
  }
  return { ...base, state: "check_this", doubts, codes };
}

/** Every number graded, in order; never drops one. `opts`: thresholds and words (GradeOptions), default as always. */
export function gradeNumbers(
  numbers: readonly ExtractedNumber[],
  pages: ReadonlyMap<string, PageText | null>,
  sources: readonly LoopSource[] = [],
  opts: GradeOptions = {}
): GradedNumber[] {
  return numbers.map((n) => gradeNumber(n, pages, sources, opts));
}

export type GradeSummary = {
  numbers: number;
  found: number;
  checkThis: number;
  /** How many numbers carry each doubt, most common first. */
  reasons: { code: DoubtCode; count: number }[];
};

export function summarise(graded: readonly GradedNumber[]): GradeSummary {
  const counts = new Map<DoubtCode, number>();
  for (const g of graded) for (const c of new Set(g.codes)) counts.set(c, (counts.get(c) ?? 0) + 1);
  return {
    numbers: graded.length,
    found: graded.filter((g) => g.state === "found").length,
    checkThis: graded.filter((g) => g.state === "check_this").length,
    reasons: [...counts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count),
  };
}
