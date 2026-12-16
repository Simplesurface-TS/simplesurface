/**
 * Deep research's content keys (lane L3, 22 Oct): the gather tool, the section recipe's briefs and gather's search
 * writer, and the checks' thresholds, words and rules. Metadata only, like the other areas (see meta.ts); each site
 * registers its default. The library's starter skill is a dynamic `library:` key (workflow.ts), so it needs none here;
 * the workflow definitions are dynamic `workflow:` keys too.
 *
 * Nodes: `tool.gather` (the tool and its search writer), L2's `wf.helper` (the outline and section helpers' briefs)
 * and L2's `wf.check` (the checks' thresholds, words and rules).
 *
 * Fractions follow meta.ts: `_bp` is basis points (hundredths of a per cent), `_pct` per cent.
 */
import { at, type QwKey, type QwSlot, type RuleMeta } from "./meta.js";

const API = "apps/api/src";
const GATHER = `${API}/deep-research/gather.ts`;
const EXA = `${API}/lib/search-providers/exa.ts`;
const CONTENT = `${API}/deep-research/content.ts`;
const GRADE = `${API}/deep-research/checks/number-grade.ts`;
const CITATION = `${API}/deep-research/checks/citation.ts`;
const CHECKS = `${API}/deep-research/checks/index.ts`;
const NOT_FOUND = `${API}/free-form/not-found.ts`;
const WORKFLOW = `${API}/deep-research/workflow.ts`;

const slot = (node: string, id: string, label: string, path: string, anchor: string): QwSlot => ({
  node,
  id,
  kind: id.split(":")[0] as QwSlot["kind"],
  label,
  path,
  anchor,
});

export const SLOTS: readonly QwSlot[] = [
  slot(
    "wf.gate",
    "config:deep-research-quote",
    "Deep research: a section's cost and time in the quote",
    WORKFLOW,
    "setting:wf.deep-research.section_cents"
  ),
  slot(
    "wf.helper",
    "config:deep-research-section-cap",
    "Deep research: the most one section helper may spend",
    WORKFLOW,
    "setting:wf.deep-research.section_helper_cents"
  ),
  slot(
    "tool.gather",
    "config:gather",
    "Pages a gather reads, and how",
    GATHER,
    "setting:gather.results"
  ),
  slot(
    "tool.gather",
    "prompt:gather-spec",
    "What the helper is told gather does",
    GATHER,
    "prompt:gather.SPEC"
  ),
  slot(
    "tool.gather",
    "prompt:gather-pick",
    "What passages are picked for",
    GATHER,
    "prompt:gather.PICK_QUERY"
  ),
  slot(
    "tool.gather",
    "prompt:gather-results",
    "What the helper hears back",
    GATHER,
    "prompt:gather.RESULTS"
  ),
  slot(
    "tool.gather",
    "prompt:gather-tiers",
    "What the helper is told beside a lower-tier page",
    GATHER,
    "prompt:gather.TIER_NOTES"
  ),
  slot(
    "tool.gather",
    "copy:gather-lines",
    "The gather's line in the step list",
    GATHER,
    "copy:gather.LINES"
  ),
  slot(
    "tool.gather",
    "config:exa-pace",
    "Exa searches a second, per instance",
    EXA,
    "setting:exa.searches_per_second"
  ),
  slot(
    "wf.helper",
    "skill:outline",
    "The outline helper's brief",
    CONTENT,
    "skill:wf/deep-research/outline/SKILL.md"
  ),
  slot(
    "wf.helper",
    "skill:writer",
    "A section helper's brief",
    CONTENT,
    "skill:wf/deep-research/section-writer/SKILL.md"
  ),
  slot(
    "tool.gather",
    "skill:queries",
    "gather's search writer",
    CONTENT,
    "skill:wf/deep-research/sub-queries/SKILL.md"
  ),
  slot(
    "tool.gather",
    "config:queries-model",
    "The search writer's model, per tier",
    CONTENT,
    "model:deep.queries.casual"
  ),
  slot(
    "tool.gather",
    "prompt:queries-task",
    "What the search writer is handed",
    CONTENT,
    "prompt:wf.deep-research.QUERIES_TASK"
  ),
  slot(
    "wf.check",
    "config:number-grade",
    "The number check's thresholds",
    GRADE,
    "setting:check.number_grade.scale_tolerance_bp"
  ),
  slot(
    "wf.check",
    "copy:number-grade",
    "The number check's words",
    GRADE,
    "copy:check.number_grade.DOUBTS"
  ),
  slot(
    "wf.check",
    "config:citation",
    "The citation check's gate",
    CITATION,
    "setting:check.citation.gate_backed_pct"
  ),
  slot("wf.check", "copy:summary", "Each check's line on an item", CHECKS, "copy:check.SUMMARY"),
  slot(
    "wf.check",
    "config:not-found",
    "How a not-found list is recognised",
    NOT_FOUND,
    "rule:check.notfound.HEADING"
  ),
];

const gather = at("tool.gather", "config:gather");
const pick = at("tool.gather", "prompt:gather-pick");
const grade = at("wf.check", "config:number-grade");
const notFound = at("wf.check", "config:not-found");

const skill = (path: string, label: string, slotId: string): QwKey => ({
  key: `skill:${path}`,
  kind: "skill",
  label,
  value: "text",
  node: slotId === "skill:queries" ? "tool.gather" : "wf.helper",
  slot: slotId,
});
const queriesModel = (tier: "casual" | "serious"): QwKey => ({
  key: `model:deep.queries.${tier}`,
  kind: "model",
  label: `gather's search writer model, ${tier} tier`,
  value: "model",
  node: "tool.gather",
  slot: "config:queries-model",
});

const DOUBT_ENTRIES = {
  other_scale: ["page_scale", "scale"],
  period: ["page_period", "period"],
  percent_missing: ["page_value", "written"],
  percent_extra: ["page_value", "written"],
  percent_other: ["page_value", "written"],
  currency: ["page_currency", "currency"],
  no_citation: [],
  unreadable_one: [],
  unreadable_many: [],
  not_on_page_one: [],
  not_on_page_many: [],
  found_elsewhere: ["host", "page_value"],
  nearest: ["page_value_period"],
} as const;

const regex = (match: string[], miss: string[]): RuleMeta => ({
  form: "regex",
  flags: "i",
  match,
  miss,
});

export const KEYS: readonly QwKey[] = [
  // workflow:deep-research's per-section numbers (cents are whole US cents of our cost)
  {
    ...at("wf.gate", "config:deep-research-quote").num(
      "wf.deep-research.section_cents",
      "Deep research: a section's cost in the quote (cents)",
      1,
      500
    ),
    unit: "cents",
  },
  at("wf.gate", "config:deep-research-quote").num(
    "wf.deep-research.section_seconds",
    "Deep research: a section's time on the card (seconds)",
    5,
    1_800
  ),
  {
    ...at("wf.helper", "config:deep-research-section-cap").num(
      "wf.deep-research.section_helper_cents",
      "Deep research: the most one section helper may spend (cents)",
      1,
      500
    ),
    unit: "cents",
  },
  // tool.gather
  gather.num("gather.results", "Results each search returns", 1, 10),
  gather.num(
    "gather.searches",
    "Searches one gather runs (the first, plus ones the search writer adds)",
    1,
    8
  ),
  gather.num("gather.page_chars", "Characters of each page kept", 2_000, 100_000, 1_000),
  gather.num("gather.passages_per_page", "Passages shown per page", 1, 8),
  gather.num("gather.passage_chars", "Longest passage shown (characters)", 300, 4_000, 50),
  gather.num(
    "gather.highlight_chars",
    "Longest highlight Exa returns (characters)",
    200,
    4_000,
    50
  ),
  gather.num(
    "gather.pick_mode",
    "Passage picker: 0 Exa highlights, 1 shared words, 2 embeddings",
    0,
    2
  ),
  gather.num(
    "gather.leave_out_listed",
    "1: leave out the excluded-domains rule's sites; 0: keep them, ranked lower",
    0,
    1
  ),
  pick.prompt("gather.PICK_QUERY", "What passages are picked for", { placeholders: ["focus"] }),
  pick.prompt("gather.EMBEDDING_MODEL", "Embedding model (OpenRouter id), for picker 2"),
  at("tool.gather", "prompt:gather-spec").promptTable("gather.SPEC", "gather tool description"),
  at("tool.gather", "prompt:gather-results").promptTable(
    "gather.RESULTS",
    "What the helper hears back",
    {
      entries: {
        empty: [],
        budget: [],
        none: ["query"],
        head: ["pages", "query", "searches"],
        seen: ["ids"],
        skipped: ["count"],
      },
    }
  ),
  at("tool.gather", "prompt:gather-tiers").promptTable(
    "gather.TIER_NOTES",
    "What the helper is told beside a lower-tier page",
    { entries: { soft_deny: [], low_quality: [] } }
  ),
  at("tool.gather", "copy:gather-lines").copyTable(
    "gather.LINES",
    "The gather's line in the step list",
    {
      entries: { read: ["pages"], none: [], nothing_new: [] },
    }
  ),
  at("tool.gather", "config:exa-pace").num(
    "exa.searches_per_second",
    "Exa searches a second, per instance",
    1,
    10
  ),

  // deep.recipe
  skill(
    "wf/deep-research/outline/SKILL.md",
    "Deep research: outline helper's brief",
    "skill:outline"
  ),
  skill(
    "wf/deep-research/section-writer/SKILL.md",
    "Deep research: section helper's brief",
    "skill:writer"
  ),
  skill(
    "wf/deep-research/sub-queries/SKILL.md",
    "Deep research: gather's search writer",
    "skill:queries"
  ),
  queriesModel("casual"),
  queriesModel("serious"),
  at("tool.gather", "prompt:queries-task").prompt(
    "wf.deep-research.QUERIES_TASK",
    "The search writer's task",
    {
      placeholders: ["query", "focus", "found", "count", "today"],
    }
  ),

  // deep.checks: number grade
  grade.num(
    "check.number_grade.scale_tolerance_bp",
    "Equal once scaled: within (basis points)",
    0,
    1_000
  ),
  grade.num(
    "check.number_grade.rounded_tolerance_bp",
    "Rounded headline figure: within (basis points)",
    0,
    2_000
  ),
  grade.num(
    "check.number_grade.near_band_bp",
    "Closest figure shown: within (basis points)",
    0,
    10_000
  ),
  grade.num(
    "check.number_grade.near_overlap_pct",
    "Closest figure shown: share of the sentence's words around it (%)",
    0,
    100
  ),
  grade.num(
    "check.number_grade.gate_found_pct",
    "Gate mode: hold a section with fewer numbers found than (%)",
    0,
    100
  ),
  grade.rule("check.number_grade.COUNTED", 'Doubts that make a number "to check"', {
    form: "lines",
    test: "word",
    match: ["not_on_page"],
    miss: ["confirmed"],
  }),
  at("wf.check", "copy:number-grade").copyTable(
    "check.number_grade.DOUBTS",
    "Why a number is to check",
    {
      entries: DOUBT_ENTRIES,
    }
  ),
  at("wf.check", "copy:number-grade").copyTable("check.number_grade.STATES", "A number's state", {
    entries: { found: [], check_this: [] },
  }),
  // deep.checks: citation and the summary lines
  at("wf.check", "config:citation").num(
    "check.citation.gate_backed_pct",
    "Gate mode: hold a section with fewer figure claims backed than (%)",
    0,
    100
  ),
  at("wf.check", "copy:summary").copyTable("check.SUMMARY", "Each check's line on an item", {
    entries: {
      notfound_cut: ["count"],
      number_grade: ["numbers", "found", "check_this"],
      citation: ["backed", "claims"],
    },
  }),
  // deep.checks: not-found
  notFound.rule(
    "check.notfound.HEADING",
    "The not-found list's heading",
    regex(["### Not found", "## **Not found**:"], ["### Market size", "Not found"])
  ),
  notFound.rule(
    "check.notfound.NOT_GIVEN_CELL",
    "A table cell that says its value is missing",
    regex(["Not given", "n/a", "—"], ["12.5 lakh", "Tata Motors"])
  ),
  notFound.rule(
    "check.notfound.NOT_GIVEN",
    "A sentence that says the sources do not give something",
    {
      form: "regex-lines",
      flags: "i",
      match: ["The sources do not give the FY2025 figure.", "This figure could not be found."],
      miss: ["Sales rose 12% in FY2025.", "The company gives no guidance."],
    }
  ),
];
