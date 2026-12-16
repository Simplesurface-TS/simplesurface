/**
 * The activity lines the bench used to match by their words (shared nodes.ts nodeOfNote), now content: each site
 * sets a stable line id (ACTIVITY_LINE_NODE) beside the words, so an edit keeps the row and the live frame on their node.
 * Lines the analyst reads in the working strip are copy; the put_in_report result Moe reads is a prompt.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const RUN = `${API}/moe-next/run.ts`;
const TOOLS = `${API}/moe-next/tools.ts`;
const PUT = `${API}/routes/moe/put-in-report.ts`;
const RECEIPT = `${API}/moe-next/receipt.ts`;

export const SLOTS: readonly QwSlot[] = [
  {
    node: "turn.research",
    id: "copy:file-lines",
    kind: "copy",
    label: "Lines for the attached files",
    path: RUN,
    anchor: "copy:run.FILE_LINES",
  },
  {
    node: "turn.research",
    id: "copy:loop-lines",
    kind: "copy",
    label: "The loop's budget lines",
    path: RUN,
    anchor: "copy:run.RESEARCH_BUDGET_LINE",
  },
  {
    node: "turn.research",
    id: "copy:tool-failed",
    kind: "copy",
    label: "A tool that failed, in plain words",
    path: TOOLS,
    anchor: "copy:tools.FAILED",
  },
  {
    node: "turn.images",
    id: "copy:image-lines",
    kind: "copy",
    label: "Lines for the attached images",
    path: RUN,
    anchor: "copy:run.IMAGE_LINES",
  },
  {
    node: "turn.answer",
    id: "copy:kept-draft",
    kind: "copy",
    label: "Kept the answer written with the last step",
    path: RUN,
    anchor: "copy:run.KEPT_DRAFT_LINE",
  },
  {
    node: "tool.read",
    id: "copy:read-lines",
    kind: "copy",
    label: "A workspace file read, or not",
    path: TOOLS,
    anchor: "copy:tools.READ_LINES",
  },
  {
    node: "tool.canvas",
    id: "copy:placed-line",
    kind: "copy",
    label: "Placed on the canvas",
    path: RECEIPT,
    anchor: "copy:receipt.CANVAS",
  },
  {
    node: "tool.make_file",
    id: "copy:offered-line",
    kind: "copy",
    label: "The file offer's line",
    path: RECEIPT,
    anchor: "copy:receipt.FILE_OFFERED",
  },
  {
    node: "turn.research",
    id: "prompt:unknown-tool",
    kind: "prompt",
    label: "What Moe hears when a name is not a tool this turn offered",
    path: TOOLS,
    anchor: "prompt:tools.UNKNOWN",
  },
  {
    node: "turn.research",
    id: "prompt:tool-failed",
    kind: "prompt",
    label: "What Moe hears when a tool failed: try again, or check first",
    path: TOOLS,
    anchor: "prompt:tools.FAILED_RETRY",
  },
  {
    node: "tool.search",
    id: "prompt:search-down",
    kind: "prompt",
    label: "What Moe hears when live web search is unavailable",
    path: TOOLS,
    anchor: "prompt:tools.SEARCH_DOWN",
  },
  // G3: a search Exa refused, ran without a filter, or can't run on our account (only an outage says "down").
  {
    node: "tool.search",
    id: "prompt:search-lines",
    kind: "prompt",
    label:
      "What Moe hears when a search ran without a filter, was refused, or can't run on our account",
    path: TOOLS,
    anchor: "prompt:tools.SEARCH_LINES",
  },
  {
    node: "tool.search",
    id: "copy:search-lines",
    kind: "copy",
    label: "The search step's line when it ran without a filter, was refused, or can't run",
    path: TOOLS,
    anchor: "copy:tools.SEARCH_LINES",
  },
  {
    node: "tool.put_in_report",
    id: "copy:step-lines",
    kind: "copy",
    label: "The filing's step lines",
    path: PUT,
    anchor: "copy:put-in-report.STEP_LINES",
  },
  {
    node: "tool.put_in_report",
    id: "prompt:this-result",
    kind: "prompt",
    label: "What Moe hears when this answer goes into the simpledoc",
    path: PUT,
    anchor: "prompt:put-in-report.THIS_RESULT",
  },
  // The tool-failed line shows on every tool node too.
  ...(
    [
      ["tool.search", "A search failed"],
      ["tool.read", "A page read failed"],
      ["tool.calculate", "A calculation failed"],
      ["tool.canvas", "Placing on the canvas failed"],
      ["tool.make_file", "The file offer failed"],
      ["tool.put_in_report", "Putting it into the simpledoc failed"],
      ["tool.edit_file", "Changing the file failed"],
      ["tool.edit_simplesheet", "Changing the simplesheet failed"],
      ["tool.rename_file", "Renaming the file failed"],
    ] as const
  ).map(
    ([node, label]): QwSlot => ({
      node,
      id: "copy:failed-line",
      kind: "copy",
      label,
      path: TOOLS,
      anchor: "copy:tools.FAILED",
    })
  ),
];

const FAILED_ON = [
  "tool.search",
  "tool.read",
  "tool.calculate",
  "tool.canvas",
  "tool.make_file",
  "tool.put_in_report",
  "tool.edit_file",
  "tool.edit_simplesheet",
  "tool.rename_file",
].map((node) => ({ node, slot: "copy:failed-line" }));

export const KEYS: readonly QwKey[] = [
  at("turn.research", "copy:file-lines").copyTable(
    "run.FILE_LINES",
    "Attached files: reading, or not",
    {
      entries: { reading_one: [], reading_many: ["count"], unread: ["name"] },
    }
  ),
  at("turn.research", "copy:loop-lines").copy(
    "run.RESEARCH_BUDGET_LINE",
    "The research budget is reached"
  ),
  at("turn.research", "copy:loop-lines").copy(
    "run.REPORT_BUDGET_NOTE",
    "This chat is at its budget"
  ),
  at("turn.research", "copy:tool-failed").copyTable("tools.FAILED", "A tool failed, by the tool", {
    also: FAILED_ON,
  }),
  at("turn.images", "copy:image-lines").copyTable(
    "run.IMAGE_LINES",
    "Attached images: reading, or not",
    { entries: { reading_one: [], reading_many: ["count"], unread: ["n"] } }
  ),
  at("turn.answer", "copy:kept-draft").copy(
    "run.KEPT_DRAFT_LINE",
    "Kept the full answer written with the last step"
  ),
  at("tool.read", "copy:read-lines").copyTable(
    "tools.READ_LINES",
    "A workspace file read, or not",
    {
      entries: { read: ["name"], unread: ["name"] },
    }
  ),
  // H5: the canvas line is the receipt's (copy:receipt.CANVAS, was copy:tools.CANVAS_PLACED): the strip and the line
  // under the answer say it in the same words. So is the file offer's (was copy:tools.FILE_OFFERED).
  at("tool.canvas", "copy:placed-line").copyTable(
    "receipt.CANVAS",
    "The answer's canvas line: what it placed, changed and removed there, by kind",
    {
      entries: {
        placed: ["kinds"],
        changed: ["kinds"],
        both: ["placed", "changed"],
        removed: ["kinds"],
        joiner: [],
        one_note: [],
        many_note: ["count"],
        one_text: [],
        many_text: ["count"],
        one_table: [],
        many_table: ["count"],
        one_chart: [],
        many_chart: ["count"],
        one_image: [],
        many_image: ["count"],
        one_code: [],
        many_code: ["count"],
        one_block: [],
        many_block: ["count"],
        list: [],
        and: [],
      },
    }
  ),
  at("tool.make_file", "copy:offered-line").copy("receipt.FILE_OFFERED", "The file offer's line"),
  at("turn.research", "prompt:unknown-tool").prompt(
    "tools.UNKNOWN",
    "What Moe hears when a name is not a tool this turn offered",
    { placeholders: ["name"] }
  ),
  at("turn.research", "prompt:tool-failed").prompt(
    "tools.FAILED_RETRY",
    "A tool failed and nothing can have happened (a search, a read): what Moe hears",
    { placeholders: ["name", "error"] }
  ),
  at("turn.research", "prompt:tool-failed").prompt(
    "tools.FAILED_CHECK_FIRST",
    "A tool that acts failed and may have gone through anyway: what Moe hears, so it does nothing twice",
    { placeholders: ["name", "error"] }
  ),
  // Walk 5 Dec (N-B1): make_file threw; its card is placed once, so calling it again is safe.
  at("turn.research", "prompt:tool-failed").prompt(
    "tools.FAILED_MAKE_FILE",
    "The file offer failed: what Moe hears (calling it again is safe; an identical card is never made twice)",
    { placeholders: ["name", "error"] }
  ),
  at("tool.search", "prompt:search-down").prompt(
    "tools.SEARCH_DOWN",
    "What Moe hears when live web search is unavailable"
  ),
  at("tool.search", "prompt:search-lines").promptTable(
    "tools.SEARCH_LINES",
    "A search ran without a filter, was refused, or can't run on our account: what Moe hears",
    { entries: { unfiltered: ["filters"], refused: ["error"], unavailable: [] } }
  ),
  at("tool.search", "copy:search-lines").copyTable(
    "tools.SEARCH_LINES",
    "The search step's line: ran without a filter, refused, or can't run on our account",
    { entries: { unfiltered: ["filters"], refused: [], unavailable: [] } }
  ),
  at("tool.put_in_report", "copy:step-lines").copyTable(
    "put-in-report.STEP_LINES",
    "The filing's step lines"
  ),
  at("tool.put_in_report", "prompt:this-result").prompt(
    "put-in-report.THIS_RESULT",
    "This answer goes into the simpledoc: what Moe hears"
  ),
];
