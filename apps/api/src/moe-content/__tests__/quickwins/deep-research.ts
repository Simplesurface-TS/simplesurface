/**
 * The deep-research area's outputs (see harness.ts): the gather tool through its real site (Exa's test wire, a fixed
 * search writer), the recipe's prompts as the helpers get them, the models per role, the quote, and the checks over a
 * fixed section. The date is masked, so the fixtures hold from day to day.
 */
import { addPassage, newEvidence, webSource } from "../../../moe-next/evidence.js";
import { toolSpecs, type Activity, type ToolCtx } from "../../../moe-next/tools.js";
import { cutNotFound } from "../../../free-form/not-found.js";
import { gather } from "../../../deep-research/gather.js";
import { deepSkill, queriesModel } from "../../../deep-research/content.js";
import { queriesMessages } from "../../../deep-research/queries.js";
import { numberGrade, numberGradeSettings } from "../../../deep-research/checks/number-grade.js";
import { citationCheck, citationSettings } from "../../../deep-research/checks/citation.js";
import { DEEP_CHECKS } from "../../../deep-research/checks/index.js";
import { NOOP_TURN_RECORD } from "../../../moe-next/trace.js";
import { json, type AreaHarness } from "./harness.js";

const undated = (s: string) =>
  s.replace(
    /\b\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}\b/g,
    "<today>"
  );

/** A page long enough to keep: eight short paragraphs and one long one, 25,000 characters in all. */
function pageText(n: number): string {
  const paras = Array.from(
    { length: 8 },
    (_, i) =>
      `Paragraph ${i + 1} of page ${n}: sales and shares of electric two-wheelers rose in FY2025, to ${n}0,${i}00 units.`
  );
  return [...paras, "Long tail. ".repeat(2_400)].join("\n\n");
}
/** Five highlights a page; the first is longer than any passage and on no paragraph, so it shows clipped. */
const highlights = (n: number) => [
  `Highlight on no paragraph of page ${n}: ${"words ".repeat(400)}`,
  // Paragraphs 1, 4 and 7 open the three passages the short paragraphs join into; then the long tail's first.
  `Paragraph 1 of page ${n}`,
  `Paragraph 4 of page ${n}`,
  `Paragraph 7 of page ${n}`,
  "Long tail. Long tail. Long tail.",
];

async function composeGather(): Promise<Record<string, string>> {
  const prior = globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__;
  globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = {
    search: async (query: string, opts: { maxResults: number }) => ({
      results:
        query === "nothing"
          ? []
          : [
              // A wall (left out as unreadable), then pages; the registry tiers p1 and p2 lower (ctx.sourceTier).
              { url: "https://wall.example/", title: "Sign in", text: "Sign in to continue." },
              ...Array.from({ length: 8 }, (_, i) => ({
                url: `https://p${i + 1}.example/${encodeURIComponent(query)}`,
                title: `Page ${i + 1} for ${query}`,
                highlights: highlights(i + 1),
                text: pageText(i + 1),
              })),
            ].slice(0, opts.maxResults),
      costUsd: 0.007,
    }),
  };
  try {
    const lines: Omit<Activity, "at">[] = [];
    const ctx: ToolCtx = {
      ev: newEvidence(),
      spend: () => {},
      budget: { searches: 20, reads: 4 },
      used: { searches: 0, reads: 0 },
      activity: (a) => void lines.push(a),
      sourceTier: (url) =>
        url.startsWith("https://p1.")
          ? "soft_deny"
          : url.startsWith("https://p2.")
            ? "low_quality"
            : "standard",
    };
    // The search writer is fixed here (its prompt is the recipe fixture's): as many searches as it is asked for.
    const writeQueries = async (o: { count: number }) => ({
      queries: Array.from({ length: o.count }, (_, i) => `written search ${i + 1}`),
      usd: 0,
      ms: 0,
    });
    const first = await gather({ query: "e2w sales", focus: "units FY2025" }, ctx, {
      writeQueries,
    });
    const again = await gather({ query: "e2w sales" }, ctx, {
      writeQueries: async () => ({ queries: [], usd: 0, ms: 0 }),
    });
    const none = await gather({ query: "nothing" }, ctx, {
      writeQueries: async () => ({ queries: [], usd: 0, ms: 0 }),
    });
    const empty = await gather({ query: "" }, ctx);
    ctx.used.searches = ctx.budget.searches;
    const spent = await gather({ query: "e2w sales" }, ctx);
    const pages = Object.entries(ctx.ev.pages).map(
      ([id, p]) => `${id} ${p.state} ${p.text.length}`
    );
    return {
      "gather.txt": [first, again, none, empty, spent].join("\n\n=====\n\n") + "\n",
      "gather-record.txt": json({
        searches: ctx.used.searches,
        pages,
        lines: lines.map((l) => ({ text: l.text, line: l.line, count: l.count, detail: l.detail })),
        spec: toolSpecs(["gather"])[0],
      }),
    };
  } finally {
    globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = prior;
  }
}

function composeRecipe(): Record<string, string> {
  return {
    "briefs.txt": [deepSkill("outline"), "=====", deepSkill("write")].join("\n\n") + "\n",
    "queries-prompt.txt": undated(
      queriesMessages({ query: "e2w sales", focus: "units", found: ["A page"], count: 3 })
        .map((m) => `[${m.role}]\n${m.content}`)
        .join("\n\n") + "\n"
    ),
    "queries-models.json": json({
      casual: queriesModel("casual"),
      serious: queriesModel("serious"),
    }),
  };
}

async function composeChecks(): Promise<Record<string, string>> {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://a.example/x", title: "A" });
  const shown = "Electric two-wheeler sales were 11,50,790 units in FY2025. Ola held 30% of sales.";
  ev.setPage(s.id, shown, { state: "full", how: "search" });
  // The passage gather would have shown: the id the section cites.
  const p = addPassage(ev, s, shown, { how: "search" }).id;
  const md = [
    "## Market size",
    "",
    `Sales reached 11.5 lakh units in FY2025 [${p}]. Exports were 4,200 units in FY2025 [${p}].`,
    "Margins were 9% in 2024.",
    "The sources do not give the FY2026 forecast.",
    "",
    "| Maker | Share |",
    "| --- | --- |",
    `| Ola | 30% [${p}] |`,
    "| Ather | Not given |",
    "",
    "### Not found",
    "",
    "- Exports by state",
  ].join("\n");
  const cut = cutNotFound(md);
  const grade = numberGrade(cut.markdown, ev);
  const cite = await citationCheck(cut.markdown, ev);
  // The same section through the registered Check targets, as L2's runner calls them.
  const ctx = {
    evidence: ev,
    params: {},
    tier: "casual" as const,
    signal: new AbortController().signal,
    meterCall: () => {},
    spend: () => {},
    record: NOOP_TURN_RECORD,
  };
  const section = { id: "size", markdown: md, not_found: ["Imports"] };
  const cutTarget = await DEEP_CHECKS.notfound_cut.run({ key: "size", value: section }, ctx);
  const targets = {
    notfound_cut: cutTarget.flags,
    citation: (
      await DEEP_CHECKS.citation.run({ key: "size", value: cutTarget.value }, ctx)
    ).flags.map(({ data: _d, ...f }) => f),
    number_grade: (
      await DEEP_CHECKS.number_grade.run({ key: "size", value: cutTarget.value }, ctx)
    ).flags.map(({ data: _d, ...f }) => f),
  };
  return {
    "checks.txt": json({
      notFound: cut.notFound,
      markdown: cut.markdown,
      graded: grade.graded.map((g) => ({
        written: g.written,
        state: g.state,
        label: g.label,
        codes: g.codes,
        doubts: g.doubts,
      })),
      summary: grade.summary,
      holds: grade.holds,
      citation: { backed: cite.backed, figureClaims: cite.figureClaims, holds: cite.holds },
      targets,
      settings: { numberGrade: numberGradeSettings(), citation: citationSettings() },
    }),
  };
}

export const harness: AreaHarness = {
  area: "deep-research",
  compose: async () => ({
    ...(await composeGather()),
    ...composeRecipe(),
    ...(await composeChecks()),
  }),
  // Read where no fixture reaches: what Exa is asked (the test wire takes the query and the count only), the
  // embedding call (a fetch of its own), the pace (a wait inside a call), and a model key (its draft is a model's
  // name, not a marked text: queries-models.json shows it; the site reads the pick here).
  readAtSite: {
    "setting:gather.highlight_chars": {
      file: "deep-research/gather.ts",
      reads: ["highlightChars: gatherHighlightChars()"],
    },
    "prompt:gather.PICK_QUERY": {
      file: "deep-research/gather.ts",
      reads: ["fill(PICK_QUERY(), { focus: focus || query, query })", "highlightQuery: pickFor"],
    },
    "prompt:gather.EMBEDDING_MODEL": {
      file: "deep-research/gather.ts",
      reads: ["model: EMBEDDING_MODEL().trim()"],
    },
    "model:deep.queries.casual": {
      file: "deep-research/queries.ts",
      reads: ["model: queriesModel(tier)"],
    },
    "model:deep.queries.serious": {
      file: "deep-research/queries.ts",
      reads: ["model: queriesModel(tier)"],
    },
    // The workflow's per-section numbers: L2's runner reads them as NumRefs named in the definition (a job run, which
    // no fixture starts); the definition names each key and the site registers it.
    "setting:wf.deep-research.section_cents": {
      file: "deep-research/workflow.ts",
      reads: ["defineNumber(SECTION_CENTS_KEY, 22)", "per_item_cents: SECTION_CENTS_KEY"],
    },
    "setting:wf.deep-research.section_seconds": {
      file: "deep-research/workflow.ts",
      reads: ["defineNumber(SECTION_SECONDS_KEY, 120)", "seconds_per_item: SECTION_SECONDS_KEY"],
    },
    "setting:wf.deep-research.section_helper_cents": {
      file: "deep-research/workflow.ts",
      reads: ["defineNumber(SECTION_HELPER_CENTS_KEY, 35)", "cents: SECTION_HELPER_CENTS_KEY"],
    },
    "setting:gather.leave_out_listed": {
      file: "deep-research/gather.ts",
      reads: ["exclude: gatherLeaveOutListed() === 1"],
    },
    "setting:exa.searches_per_second": {
      file: "lib/search-providers/exa.ts",
      reads: ["Math.max(1, searchesPerSecond())"],
    },
  },
};
