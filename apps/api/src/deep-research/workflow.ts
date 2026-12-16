// Workflow 1, deep research, as content: the definition of `workflow:deep-research`. It is NOT seeded: a seed default is
// published content, and Moe would offer it as a tool the moment this merges. Like any bench workflow it starts as a
// draft (paste this definition in as the draft `workflow:deep-research`), is run by the bench and the evals (the evals
// CLI and tests import it from here and run it directly), and is published from the bench after the stress test
// (draft → evals → publish → rollback). Until then Moe's tool list has none. Built only from L2's blocks and catalogues
// (packages/shared/src/moe/workflow.ts); nothing here is code the runner needs. The outline is built from the question
// (no fixed structures); research know-how comes from the library (picked by the model), never from the briefs.
//
// The three per-section numbers it points at are settings, so the quote and the section helper's cap move from the
// bench without editing the definition:
//   setting:wf.deep-research.section_cents          the quote, per section (US cents of our cost)
//   setting:wf.deep-research.section_seconds        the card's time line, per section
//   setting:wf.deep-research.section_helper_cents   the most one section helper may spend
// Estimates until the stress test measures them (hand-back: about 17–22¢ casual, 22–30¢ serious a section).
import type { WorkflowDefinition } from "@simplesurface/shared";
import { defineNumber } from "../moe-content/store.js";
import { DEEP_SKILL_KEYS } from "./content.js";

export const SECTION_CENTS_KEY = "setting:wf.deep-research.section_cents";
export const SECTION_SECONDS_KEY = "setting:wf.deep-research.section_seconds";
export const SECTION_HELPER_CENTS_KEY = "setting:wf.deep-research.section_helper_cents";
defineNumber(SECTION_CENTS_KEY, 22);
defineNumber(SECTION_SECONDS_KEY, 120);
defineNumber(SECTION_HELPER_CENTS_KEY, 35);

export const DEEP_RESEARCH_ID = "deep-research";

export const DEEP_RESEARCH: WorkflowDefinition = {
  title: "Deep research",
  tool: {
    name: "research_deeply",
    description:
      "Research a question in depth and write the result as a new simpledoc: an outline the analyst sees and " +
      "starts, then every section researched at once, each figure checked against the page it came from. Pass " +
      "the analyst's question, and the region, period, currency and must-have figures when they gave them.",
    when:
      "Use when the analyst asks for a long, sourced simpledoc (a market, a category, a country, a policy, any " +
      "subject) rather than an answer in the chat. Never for a quick question.",
  },
  input: "brief",
  mode: "job",
  units: { one: "section", many: "sections" },
  steps: [
    {
      id: "outline",
      block: "helper",
      label: "Outline",
      helper: {
        brief: DEEP_SKILL_KEYS.outline,
        skills: { pick: "model", at_most: 2 },
        tools: [],
        model: "planner",
        output: "outline",
        budget: { rounds: 1, cents: 5 },
      },
    },
    {
      id: "start",
      block: "gate",
      label: "Start",
      shows: "$outline",
      items: "$outline.sections",
      per_item_cents: SECTION_CENTS_KEY,
      seconds_per_item: SECTION_SECONDS_KEY,
    },
    {
      id: "sections",
      block: "fanout",
      label: "Sections",
      over: "$outline.sections",
      // Each helper sees the analyst's brief and the whole outline, so it keeps to its own section.
      with: ["$input", "$outline"],
      helper: {
        brief: DEEP_SKILL_KEYS.write,
        skills: { pick: "model", at_most: 2 },
        tools: ["gather", "read", "calculate"],
        model: "research",
        output: "section",
        budget: { rounds: 3, searches: 8, reads: 4, minutes: 5, cents: SECTION_HELPER_CENTS_KEY },
      },
    },
    { id: "cut", block: "check", label: "Not found", check: "notfound_cut", on: "$sections" },
    { id: "cite", block: "check", label: "Citations", check: "citation", on: "$cut", mode: "flag" },
    {
      id: "grade",
      block: "check",
      label: "Numbers",
      check: "number_grade",
      on: "$cite",
      mode: "flag",
    },
    {
      id: "merged",
      block: "merge",
      label: "Document",
      from: "$grade",
      order_by: "$outline.sections",
      totals: ["numbers", "found", "check_this", "not_found", "sources"],
    },
    {
      id: "write",
      block: "handoff",
      label: "New document",
      to: "simpledoc_new",
      from: "$merged",
      // The new simpledoc is named after the outline's title, not the workflow's.
      title: "$outline.title",
      then: ["offer_slides", "offer_file"],
    },
  ],
  notes:
    "Grade mode: flag (free-form). For template work, set the grade step's mode to gate and its params " +
    "gate_found_pct. Section cost and time: the three wf.deep-research settings. Pages a section reads: the " +
    "gather settings and the section brief's rounds.",
};
