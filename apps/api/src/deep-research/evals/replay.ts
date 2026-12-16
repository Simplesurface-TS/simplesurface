// The offline replay eval set: the old engine's recorded runs (services/research-loop/fixtures), replayed with no
// network and no model, about 0¢ a case. Each run is loaded as gather would have left it (every page whole in an
// evidence store, the section citing passage ids) and measured three ways:
//   1. the checks: the three Check targets in the workflow's order (notfound_cut → citation → number_grade), against
//      the old engine's own grade of the same section (they must agree: the port changes nothing);
//   2. passage-pick recall: of the numbers the old engine found on a page, the share whose page figure is inside the
//      passages gather would show for the section's focus, at 2, 3 and 4 passages a page (shared-words picking: the
//      recordings hold no Exa highlights, so highlight picking is measured live only);
//   3. what a section reads: pages, characters kept, and an estimate of the passages' tokens.
// Edits to the checks' settings, the not-found rules, or the gather pick settings are judged here before the live arms.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { extractNumbers } from "../../free-form/extract.js";
import { gradeNumbers, summarise, type GradeSummary } from "../../free-form/grade.js";
import { cutNotFound } from "../../free-form/not-found.js";
import type { PageText } from "../../free-form/reread.js";
import type { SectionRequest, SectionResponse } from "../../free-form/section.js";
import { addPassage, newEvidence, webSource, type EvidenceStore } from "../../moe-next/evidence.js";
import { NOOP_TURN_RECORD } from "../../moe-next/trace.js";
import { pickByWords, toParagraphs } from "../../moe-next/passages.js";
import type { CheckContext } from "../../workflows/catalogue/checks.js";
import { DEEP_CHECKS } from "../checks/index.js";

const DIR = fileURLToPath(
  new URL("../../../../../services/research-loop/fixtures/", import.meta.url)
);
const json = <T>(path: string) => JSON.parse(readFileSync(`${DIR}${path}`, "utf8")) as T;
type IndexRow = { url: string; file: string; title: string; published_date: string | null };

/** The recorded runs: India E2W (three recordings of one request) and UK QSR (held out when the grader was fixed). */
export const RECORDED = [
  { id: "section-c", request: "section-c", response: "section-c", pages: "pages" },
  {
    id: "section-c-notfound",
    request: "section-c",
    response: "section-c-notfound",
    pages: "pages-notfound",
  },
  {
    id: "section-c-openrouter",
    request: "section-c",
    response: "section-c-openrouter",
    pages: "pages-openrouter",
  },
  { id: "uk-qsr", request: "uk-qsr", response: "uk-qsr", pages: "pages-uk-qsr" },
] as const;
export type RecordedId = (typeof RECORDED)[number]["id"];

export type Recorded = {
  id: RecordedId;
  request: SectionRequest;
  response: SectionResponse;
  /** As gather would leave it: every page the run read, whole, under its own source id. */
  ev: EvidenceStore;
  /** The section with its links rewritten to the pages' source ids. */
  markdown: string;
  pages: Map<string, PageText>;
};

export function loadRecorded(id: RecordedId): Recorded {
  const r = RECORDED.find((x) => x.id === id)!;
  const request = json<SectionRequest>(`${r.request}.request.json`);
  const response = json<SectionResponse>(`${r.response}.response.json`);
  const ev = newEvidence();
  const pages = new Map<string, PageText>();
  for (const row of json<IndexRow[]>(`${r.pages}/index.json`)) {
    const text = readFileSync(`${DIR}${r.pages}/${row.file}`, "utf8");
    const src = webSource(ev, { url: row.url, title: row.title });
    ev.setPage(src.id, text, { state: "full", how: "search" });
    // A passage shown from it, as gather always shows some: a citation of the page resolves (the citation check keeps
    // it), and the number check re-reads the whole page.
    addPassage(ev, src, text.slice(0, 1_400), { how: "search" });
    pages.set(row.url, { url: row.url, title: row.title, text, publishedDate: row.published_date });
  }
  const idOf = (url: string) => webSource(ev, { url }).id;
  // "([A](u1), [B](u2))" → "[S1, S2]"; a bare "[A](u)" → "[S1]".
  const markdown = response.markdown
    .replace(/\((\s*\[[^\]\n]*\]\([^)\s]+\)[\s,;]*)+\)/g, (group) => {
      const urls = [...group.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
      return `[${[...new Set(urls.map(idOf))].join(", ")}]`;
    })
    .replace(/\[[^\]\n]*\]\((https?:\/\/[^)\s]+)\)/g, (_, url: string) => `[${idOf(url)}]`);
  return { id, request, response, ev, markdown, pages };
}

/** The old engine's grade of the recorded section: links, the loop's sources, pages by URL. */
export function oldGrade(rec: Recorded): GradeSummary {
  const md = cutNotFound(rec.response.markdown).markdown;
  const numbers = extractNumbers(md, rec.response.sources);
  const urls = new Set([
    ...numbers.flatMap((n) => n.citations.map((c) => c.url)),
    ...rec.response.sources.map((s) => s.url),
  ]);
  const pages = new Map<string, PageText | null>(
    [...urls].map((u) => [u, rec.pages.get(u) ?? null])
  );
  return summarise(gradeNumbers(numbers, pages, rec.response.sources));
}

const ctxOf = (evidence: EvidenceStore): CheckContext => ({
  evidence,
  params: {},
  tier: "casual",
  signal: new AbortController().signal,
  meterCall: () => {},
  spend: () => {},
  record: NOOP_TURN_RECORD,
});

export type ChecksReplay = {
  numbers: number;
  found: number;
  check_this: number;
  not_found: number;
  figure_claims: number;
  backed: number;
  sources: number;
};

/** The three Check targets in the workflow's order, as the runner calls them, on the section as a `section` value. */
export async function replayChecks(rec: Recorded): Promise<ChecksReplay> {
  const ctx = ctxOf(rec.ev);
  let value: unknown = { id: "s", markdown: rec.markdown };
  const counts: Record<string, number> = {};
  for (const id of ["notfound_cut", "citation", "number_grade"] as const) {
    const v = await DEEP_CHECKS[id].run({ key: "s", value }, ctx);
    if (v.value !== undefined) value = v.value;
    for (const f of v.flags) Object.assign(counts, f.counts ?? {});
  }
  return {
    numbers: counts.numbers ?? 0,
    found: counts.found ?? 0,
    check_this: counts.check_this ?? 0,
    not_found: counts.not_found ?? 0,
    figure_claims: counts.figure_claims ?? 0,
    backed: counts.backed ?? 0,
    sources: counts.sources ?? 0,
  };
}

export type PickRecall = {
  per: number;
  /** Numbers the old engine found on a page. */
  found: number;
  /** Of those, whose page figure is inside the passages shown for the section's focus. */
  seen: number;
  recall: number;
  /** Characters of passages shown over every page the run read (what the writer reads, before the prompt). */
  shownChars: number;
};

/** The section's focus, as a gather call for it would carry it: what it covers and the figures it needs. */
export const focusOf = (req: SectionRequest) =>
  [req.section_spec.covers, ...(req.section_spec.must_include ?? [])].join("; ");

/** Shared-words picking at `per` passages a page, `pageChars` of each page kept (gather's defaults: 20,000). */
export function pickRecall(
  rec: Recorded,
  per: number,
  pageChars = 20_000,
  passageChars = 1_400
): PickRecall {
  const focus = focusOf(rec.request);
  const md = cutNotFound(rec.response.markdown).markdown;
  const graded = gradeNumbers(
    extractNumbers(md, rec.response.sources),
    new Map<string, PageText | null>([...rec.pages]),
    rec.response.sources
  ).filter((g) => g.state === "found" && g.source && g.sourceValueText);
  const shown = new Map<string, string[]>();
  let shownChars = 0;
  for (const [url, page] of rec.pages) {
    const picked = pickByWords(toParagraphs(page.text.slice(0, pageChars)), focus, per).map((p) =>
      p.slice(0, passageChars)
    );
    shown.set(url, picked);
    shownChars += picked.reduce((n, p) => n + p.length, 0);
  }
  const seen = graded.filter((g) =>
    (shown.get(g.source!.url) ?? []).some((p) => p.includes(g.sourceValueText!))
  ).length;
  return {
    per,
    found: graded.length,
    seen,
    recall: graded.length ? seen / graded.length : 1,
    shownChars,
  };
}

/** About four characters a token, for the estimate only. */
export const tokensOf = (chars: number) => Math.round(chars / 4);
