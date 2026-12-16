/**
 * Moe's situational record (H3, 29 Oct): the keys around the facts code puts in every turn. MOE_REACH is a template
 * (`{{tools}}`, `{{absent}}`, `{{cannot}}`); these keys hold the words of each line, and code fills in the names (tool
 * names, briefing block labels) so no Bench text states a code fact. Also the run's prompt-side lines that were
 * hard-coded (the budget line, the forced write's refusal, the unreadable file and image lines), the spend boundary
 * line, the search-down line, how Moe reads a passage of an earlier answer, and the round line's phrases.
 *
 * The defaults are apps/api's (moe-next/situation.ts, run.ts, briefing.ts, search-down.ts, tools.ts and
 * routes/moe/harness-turn.ts): today's words, so an empty store gives today's turn.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";
import { PARITY_CANNOT } from "../parity.js";

const API = "apps/api/src";
const SITUATION = `${API}/moe-next/situation.ts`;
const RUN = `${API}/moe-next/run.ts`;
const BRIEFING = `${API}/moe-next/briefing.ts`;
const SEARCH_DOWN = `${API}/moe-next/search-down.ts`;
const TOOLS = `${API}/moe-next/tools.ts`;
const HARNESS = `${API}/routes/moe/harness-turn.ts`;
const DATA_READER = `${API}/moe-next/readers/data.ts`;

/** Moe's tools, each with its line in `{{tools}}`, and the names each line's words may use. */
export const REACH_TOOL_PLACEHOLDERS: Readonly<Record<string, readonly string[]>> = {
  search: [],
  read: ["files", "saved_sources"],
  calculate: [],
  place_on_canvas: [],
  change_on_canvas: [],
  make_file: [],
  put_in_report: [],
  edit_simpledoc: ["put_in_report"],
  generate_image: [],
  edit_file: [],
  edit_simplesheet: [],
  rename_file: [],
  // Our help pages (apps/api moe-next/help.ts): code fills the index, one line per page the analyst can open.
  read_help: ["help_pages"],
};
/** The key of a tool's line in `{{tools}}`. */
export const reachToolKey = (tool: string) => `prompt:reach.TOOL.${tool}`;

/** Why a tool is not offered this turn: each reason is an entry of prompt:reach.ABSENT. */
export const ABSENT_REASONS = ["setting_off", "no_canvas", "no_editor", "budget"] as const;
export type AbsentReason = (typeof ABSENT_REASONS)[number];

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.research",
    id: "prompt:reach-lines",
    kind: "prompt",
    label: "What Moe can do: one line per tool, why one is missing, what it can't do",
    path: SITUATION,
    anchor: "prompt:reach.TOOL.",
  },
  {
    node: "skill.role",
    id: "prompt:reach-lines",
    kind: "prompt",
    label: "What Moe can do: one line per tool, why one is missing, what it can't do",
    path: SITUATION,
    anchor: "prompt:reach.TOOL.",
  },
  {
    node: "turn.brief",
    id: "prompt:briefing-images",
    kind: "prompt",
    label: "The pictures drawn in this chat, by id",
    path: BRIEFING,
    anchor: "prompt:briefing.IMAGES",
  },
  {
    node: "turn.research",
    id: "prompt:run-situation",
    kind: "prompt",
    label: "The budget line, the forced write, files and images it couldn't read",
    path: RUN,
    anchor: "prompt:run.BUDGET_LINE",
  },
  {
    node: "turn.research",
    id: "copy:run-boundary",
    kind: "copy",
    label: "The spend boundary line",
    path: RUN,
    anchor: "copy:run.BOUNDARY_NOTE",
  },
  {
    node: "turn.research",
    id: "copy:round-phrases",
    kind: "copy",
    label: "The round line's phrases (searching, reading, placing…)",
    path: TOOLS,
    anchor: "copy:tools.ROUND_PHRASES",
  },
  {
    node: "turn.research",
    id: "prompt:not-offered",
    kind: "prompt",
    label: "What Moe hears when it calls a tool this turn did not offer",
    path: TOOLS,
    anchor: "prompt:tools.NOT_OFFERED",
  },
  {
    node: "turn.research",
    id: "copy:not-offered",
    kind: "copy",
    label: "The line when Moe calls a tool this turn did not offer",
    path: TOOLS,
    anchor: "copy:tools.NOT_OFFERED",
  },
  {
    node: "tool.search",
    id: "copy:search-down-line",
    kind: "copy",
    label: "The line under an answer when web search is down",
    path: SEARCH_DOWN,
    anchor: "copy:run.SEARCH_DOWN_LINE",
  },
  {
    node: "turn.history",
    id: "prompt:answer-passage",
    kind: "prompt",
    label: "How Moe reads a passage of an earlier answer the analyst replied to",
    path: HARNESS,
    anchor: "prompt:quotes.ANSWER_PASSAGE",
  },
  // simplesheets phase 0 (17 Nov): a workbook's formulas whose results neither the file nor the engine gave.
  {
    node: "turn.research",
    id: "prompt:xlsx-notes",
    kind: "prompt",
    label: "What Moe is told about a workbook's formulas whose results it could not read",
    path: DATA_READER,
    anchor: "prompt:readers.XLSX_NOTES",
  },
];

const reachAt = at("turn.research", "prompt:reach-lines");
/** The reach lines show beside MOE_REACH too (skill.role). */
const ALSO = [{ node: "skill.role", slot: "prompt:reach-lines" }] as const;
const reach = {
  prompt: (name: string, label: string, more: Parameters<typeof reachAt.prompt>[2] = {}) =>
    reachAt.prompt(name, label, { ...more, also: ALSO }),
  promptTable: (
    name: string,
    label: string,
    more: Parameters<typeof reachAt.promptTable>[2] = {}
  ) => reachAt.promptTable(name, label, { ...more, also: ALSO }),
};
const run = at("turn.research", "prompt:run-situation");

const one = (names: readonly string[]) => Object.fromEntries(names.map((n) => [n, []]));

export const KEYS: readonly QwKey[] = [
  ...Object.entries(REACH_TOOL_PLACEHOLDERS).map(([tool, placeholders]) =>
    reach.prompt(`reach.TOOL.${tool}`, `What Moe can do: the ${tool} line`, {
      ...(placeholders.length ? { placeholders: [...placeholders] } : {}),
    })
  ),
  reach.promptTable("reach.ABSENT", "What Moe can do: a tool missing this turn, by why", {
    entries: Object.fromEntries(ABSENT_REASONS.map((r) => [r, ["tool"]])),
  }),
  reach.promptTable("reach.NOTES", "What Moe can do: the simpledoc and tool results notes", {
    entries: {
      report_block: ["report"],
      results_only: ["files_made", "put_in_report"],
      receipt: [],
      reply: [],
    },
  }),
  reach.promptTable("agent.CANNOT", "What Moe can't do yet, one line each", {
    entries: { ...one(PARITY_CANNOT.map((r) => r.id)), not_yet: [] },
  }),
  at("turn.brief", "prompt:briefing-images").promptTable(
    "briefing.IMAGES",
    "Pictures drawn in this chat (briefing)",
    {
      entries: {
        block: ["images"],
        line: ["id", "alt", "where", "turn"],
        on_canvas: [],
        off_canvas: [],
      },
    }
  ),
  run.prompt("run.BUDGET_LINE", "The budget line under the question", {
    placeholders: ["rounds", "searches", "reads"],
  }),
  run.prompt(
    "run.ANGLES_LINE",
    "The planner's search angles under the question: code's, never credited to the analyst",
    { placeholders: ["angles"] }
  ),
  run.prompt("run.NO_MORE_TOOLS", "When Moe calls a tool while it must write"),
  run.prompt("run.FILE_UNREADABLE", "A file given with the question that couldn't be read", {
    placeholders: ["name", "reason"],
  }),
  run.prompt("run.IMAGE_UNREADABLE", "An attached image that couldn't be read", {
    placeholders: ["n"],
  }),
  at("turn.research", "copy:run-boundary").copy(
    "run.BOUNDARY_NOTE",
    "The line when the answer reaches its spend limit"
  ),
  at("turn.research", "copy:round-phrases").copyTable(
    "tools.ROUND_PHRASES",
    "The round line's phrases",
    {
      entries: {
        searching: [],
        searching_many: ["count"],
        reading: ["pages"],
        a_page: [],
        working_out: ["sums"],
        placing_table: [],
        placing_note: [],
        placing_block: [],
        changing_canvas: [],
        preparing_offer: [],
        filing: [],
        editing_simpledoc: [],
        drawing: [],
        editing_file: [],
        editing_sheet: [],
        renaming: [],
        reading_help: [],
      },
    }
  ),
  at("turn.research", "prompt:not-offered").prompt(
    "tools.NOT_OFFERED",
    "When Moe calls a tool this turn did not offer",
    { placeholders: ["name"] }
  ),
  at("turn.research", "copy:not-offered").copy(
    "tools.NOT_OFFERED",
    "The line when Moe calls a tool this turn did not offer",
    { placeholders: ["step"] }
  ),
  at("tool.search", "copy:search-down-line").copy(
    "run.SEARCH_DOWN_LINE",
    "Under an answer when web search is down"
  ),
  at("turn.history", "prompt:answer-passage").promptTable(
    "quotes.ANSWER_PASSAGE",
    "A passage of an earlier answer the analyst replied to",
    {
      entries: {
        head_one: [],
        head_many: ["n"],
        from_answer: [],
        message: ["message"],
        comment: ["n", "comment"],
        no_comment: ["n"],
        no_message: [],
      },
    }
  ),
  at("turn.research", "prompt:xlsx-notes").promptTable(
    "readers.XLSX_NOTES",
    "A workbook's formulas with no saved result, or a result that can't be trusted, read as blank",
    {
      entries: { missing_one: [], missing_many: ["n"], untrusted_one: [], untrusted_many: ["n"] },
    }
  ),
];
