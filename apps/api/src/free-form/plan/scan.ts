// "What I found", the quick pass (slice 3): before a run, one or two Exa searches a section to see
// how much the web holds for it. Counting only, no model: how many pages are about the subject,
// and which of the section's figure lines any page mentions (its words, next to a number). A
// section holds, is thin, or has nothing; thin and empty optional sections are proposed for
// cutting (the caller cuts them, restorable). A section carrying an analyst must-have, and a core
// section, is kept and marked instead. A search that fails leaves its section failed, never cut: a
// failed search says nothing about the web.
//
// Sections are scanned side by side; the searches pace themselves (at most 4 a second) and each
// section reports as it finishes (onSection). Searches are cached by their query (the subject,
// region, period and the section's words), so a scan after a click searches only what changed.
import type { OutlineSection } from "../outline.js";
import { keyWords } from "./shape.js";
import type { PlanState } from "./types.js";

export type ScanHit = { url: string; title: string; highlight: string };
export type ScanSearchQuery = { query: string; highlightQuery: string };
export type ScanSearch = (q: ScanSearchQuery) => Promise<{ results: ScanHit[]; costUsd: number }>;

export type Verdict = "holds" | "thin" | "nothing" | "failed";

export type SectionScan = {
  sectionId: string;
  title: string;
  verdict: Verdict;
  core: boolean;
  searches: number;
  pages: number;
  /** Pages whose text mentions the report's subject. */
  pagesOnSubject: number;
  topDomains: string[];
  /** Each figure line the section must include, and whether any page mentioned it. */
  mustHaves: { text: string; hit: boolean; fromAnalyst: boolean }[];
  /** Why a thin section stays: it carries an analyst must-have, or it is core. */
  kept?: "must-have" | "core";
  error?: string;
};

export type ScanResult = {
  at: string;
  sections: SectionScan[];
  /** Thin or empty optional sections with no analyst must-have: cut, restorable. */
  cuts: { sectionId: string; title: string; reason: string }[];
  /** Searches sent (cached ones not counted). */
  searches: number;
  usd: number;
};

const GENERIC = new Set(
  "market markets industry sector category report global overview analysis size forecast million billion thousand units unit tonnes tonne currency usd inr eur gbp cny jpy per cent percent main largest leading second third typical key top average new first biggest named".split(
    " "
  )
);

/** A word as it is matched: plural "s" off, so "wheelers" also finds "wheeler". */
const stem = (w: string) => (w.length >= 5 && w.endsWith("s") ? w.slice(0, -1) : w);

function terms(text: string, minus: ReadonlySet<string> = new Set()): string[] {
  return [
    ...new Set(
      keyWords(text)
        .filter((w) => !GENERIC.has(w))
        .map(stem)
    ),
  ].filter((w) => !minus.has(w));
}

function has(text: string, t: string): boolean {
  return text.includes(t);
}

function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Scores one section over its pages. Pure: the counting the quick pass does. */
export function scoreSection(
  section: OutlineSection,
  subject: string,
  analystMustHaves: readonly string[],
  hits: readonly ScanHit[]
): Pick<SectionScan, "verdict" | "pages" | "pagesOnSubject" | "topDomains" | "mustHaves"> {
  const pages = hits.map((h) => `${h.title} ${h.highlight}`.toLowerCase());
  const subjectTerms = terms(subject);
  const need = Math.max(1, Math.ceil(subjectTerms.length / 2));
  const onSubject = pages.map(
    (p) => subjectTerms.length === 0 || subjectTerms.filter((t) => has(p, t)).length >= need
  );
  const pagesOnSubject = onSubject.filter(Boolean).length;

  const subjectSet = new Set(subjectTerms);
  const analyst = new Set(analystMustHaves.map((m) => m.toLowerCase()));
  const mustHaves = section.must_include.map((line) => {
    const own = terms(line, subjectSet);
    const lineTerms = own.length ? own : subjectTerms;
    const needed = Math.max(1, Math.ceil(lineTerms.length * 0.6));
    // A figure is mentioned when a page about the subject has most of its words and a number.
    const hit = pages.some(
      (p, i) => onSubject[i] && /\d/.test(p) && lineTerms.filter((t) => has(p, t)).length >= needed
    );
    return { text: line, hit, fromAnalyst: analyst.has(line.toLowerCase()) };
  });

  const hitShare = mustHaves.length ? mustHaves.filter((m) => m.hit).length / mustHaves.length : 1;
  const verdict: Verdict =
    pagesOnSubject === 0 ? "nothing" : pagesOnSubject >= 3 && hitShare >= 0.5 ? "holds" : "thin";

  const counts = new Map<string, number>();
  hits.forEach((h, i) => {
    if (!onSubject[i]) return;
    const d = domainOf(h.url);
    if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
  });
  const topDomains = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([d]) => d);

  return { verdict, pages: hits.length, pagesOnSubject, topDomains, mustHaves };
}

function cutReason(s: SectionScan): string {
  const figures = `${s.mustHaves.filter((m) => m.hit).length} of ${s.mustHaves.length} figures`;
  return s.verdict === "nothing"
    ? `Nothing found: none of ${s.pages} pages is about the subject.`
    : `Thin: ${s.pagesOnSubject} of ${s.pages} pages are about the subject, and ${figures} were mentioned.`;
}

/** Search replies by query, shared by every scan in this process (6 hours, at most 2,000). */
export class ScanCache {
  private readonly map = new Map<string, { at: number; results: ScanHit[] }>();
  constructor(
    private readonly ttlMs = 6 * 60 * 60 * 1000,
    private readonly max = 2_000
  ) {}
  private key = (q: ScanSearchQuery) => `${q.query}\u0000${q.highlightQuery}`;
  get(q: ScanSearchQuery): ScanHit[] | null {
    const hit = this.map.get(this.key(q));
    if (!hit) return null;
    if (Date.now() - hit.at > this.ttlMs) {
      this.map.delete(this.key(q));
      return null;
    }
    return hit.results;
  }
  set(q: ScanSearchQuery, results: ScanHit[]): void {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    this.map.set(this.key(q), { at: Date.now(), results });
  }
}

export type ScanOptions = {
  cache?: ScanCache;
  /** A section's first search is going out (not called when it is answered from the cache). */
  onStart?: (sectionId: string) => void | Promise<void>;
  /** A section's result, the moment it is known. */
  onSection?: (s: SectionScan, proposedCut: string | null) => void | Promise<void>;
};

/** The cut a scanned section proposes: a thin or empty optional section with no must-have. */
export function proposedCut(s: SectionScan): string | null {
  return (s.verdict === "thin" || s.verdict === "nothing") && !s.kept ? cutReason(s) : null;
}

const firstQuery = (state: PlanState, section: OutlineSection): ScanSearchQuery => ({
  query:
    `${section.title}: ${state.subject}, ${state.outline.region ?? ""} ${state.outline.period ?? ""}`.trim(),
  highlightQuery: section.covers,
});

/** Runs the quick pass over a plan's sections (all at once; the search paces itself). */
export async function scanPlan(
  state: PlanState,
  search: ScanSearch,
  opts: ScanOptions = {}
): Promise<ScanResult> {
  const { region } = state.outline;
  let searches = 0;
  let usd = 0;
  const run = async (q: ScanSearchQuery): Promise<ScanHit[]> => {
    const cached = opts.cache?.get(q);
    if (cached) return cached;
    searches++;
    const r = await search(q);
    usd += r.costUsd;
    opts.cache?.set(q, r.results);
    return r.results;
  };

  const scanOne = async (section: OutlineSection, i: number): Promise<SectionScan> => {
    const meta = state.meta[i]!;
    const base = { sectionId: section.id, title: section.title, core: meta.core };
    const hits: ScanHit[] = [];
    const add = (more: ScanHit[]) => {
      for (const h of more) if (!hits.some((x) => x.url === h.url)) hits.push(h);
    };
    let n = 0;
    try {
      const q1 = firstQuery(state, section);
      if (!opts.cache?.get(q1)) await opts.onStart?.(section.id);
      n++;
      add(await run(q1));
      let score = scoreSection(section, state.subject, meta.mustHaves, hits);
      if (score.verdict !== "holds") {
        const missing = score.mustHaves.filter((m) => !m.hit).map((m) => m.text);
        const focus = (missing.length ? missing : section.must_include).slice(0, 2);
        n++;
        add(
          await run({
            query: `${state.subject} ${region ?? ""}: ${focus.join("; ")}`,
            highlightQuery: focus.join("; "),
          })
        );
        score = scoreSection(section, state.subject, meta.mustHaves, hits);
      }
      const kept =
        score.verdict === "holds"
          ? undefined
          : meta.mustHaves.length
            ? ("must-have" as const)
            : meta.core
              ? ("core" as const)
              : undefined;
      return { ...base, ...score, searches: n, ...(kept ? { kept } : {}) };
    } catch (e) {
      const partial = scoreSection(section, state.subject, meta.mustHaves, hits);
      return {
        ...base,
        ...partial,
        verdict: "failed",
        searches: n,
        error: `The search failed: ${(e as Error).message}`.slice(0, 300),
      };
    }
  };

  const sections = await Promise.all(
    state.outline.sections.map(async (section, i) => {
      const s = await scanOne(section, i);
      await opts.onSection?.(s, proposedCut(s));
      return s;
    })
  );

  const cuts = sections
    .map((s) => ({ s, reason: proposedCut(s) }))
    .filter((x): x is { s: SectionScan; reason: string } => x.reason !== null)
    .map(({ s, reason }) => ({ sectionId: s.sectionId, title: s.title, reason }));
  return {
    at: new Date().toISOString(),
    sections,
    cuts,
    searches,
    usd: Math.round(usd * 10_000) / 10_000,
  };
}
