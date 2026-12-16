/**
 * Content keys of Moe's edit_simpledoc tool (meta.ts conventions): the tool's words, what Moe hears back, the look's
 * size, the chat line and the margin hover, and the words that count as asking for an edit. Code keeps only the ops,
 * the hash and caret checks, the [D n] rule and the undo (simpledoc blocks.ts, moe-next/edit-simpledoc.ts).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const EDIT = `${API}/moe-next/edit-simpledoc.ts`;
const NODE = "tool.edit_simpledoc";
const HARNESS = `${API}/routes/moe/harness-turn.ts`;

const slot = (id: string, label: string, path: string, anchor: string): QwSlot => ({
  node: NODE,
  id,
  kind: id.split(":")[0] as QwSlot["kind"],
  label,
  path,
  anchor,
});

export const SLOTS: readonly QwSlot[] = [
  slot("prompt:spec", "The tool description", EDIT, "prompt:edit-simpledoc.SPEC"),
  slot("prompt:lines", "What Moe hears back", EDIT, "prompt:edit-simpledoc.LINE"),
  slot("config:look", "How much one look shows", EDIT, "setting:edit-simpledoc.look_chars"),
  slot("copy:line", "The line under the answer, and the margin hover", EDIT, "copy:edit.LINE"),
  {
    node: "turn.history",
    id: "prompt:simpledoc-passage",
    kind: "prompt",
    label: "How Moe reads a passage selected in the simpledoc",
    path: HARNESS,
    anchor: "prompt:quotes.SIMPLEDOC_PASSAGE",
  },
  // 3.5.12: a slide of a deck, or a part of it, selected and asked about.
  {
    node: "turn.history",
    id: "prompt:slides-passage",
    kind: "prompt",
    label: "How Moe reads a slide, or a part of it, selected in a deck",
    path: HARNESS,
    anchor: "prompt:quotes.SLIDES_PASSAGE",
  },
];

export const KEYS: readonly QwKey[] = [
  at("turn.history", "prompt:simpledoc-passage").promptTable(
    "quotes.SIMPLEDOC_PASSAGE",
    "How Moe reads a passage the analyst selected in the simpledoc",
    { entries: { from: ["name", "id"] } }
  ),
  at("turn.history", "prompt:slides-passage").promptTable(
    "quotes.SLIDES_PASSAGE",
    "How Moe reads a slide, or a part of it, the analyst selected in a deck",
    {
      entries: {
        from: ["n", "name", "id"],
        slide: ["n"],
        title: ["n"],
        words: ["n"],
        figure: ["ref", "n"],
        chart: ["n"],
        means: ["what", "id"],
      },
    }
  ),
  at(NODE, "prompt:spec").promptTable("edit-simpledoc.SPEC", "edit_simpledoc tool descriptions"),
  at(NODE, "prompt:lines").promptTable(
    "edit-simpledoc.LINE",
    "What Moe hears back from edit_simpledoc, by what happened",
    {
      entries: {
        done: ["title", "changes", "notes", "now"],
        now: ["text"],
        no_doc: [],
        wrong: [],
        bad_op: ["n"],
        no_handle: ["id"],
        changed: ["where"],
        busy: ["where"],
        missing: ["where"],
        sources: [],
        invalid: ["n"],
        empty: ["n"],
        left_all: ["n", "notes"],
        could_not: [],
        same: [],
        no_part: ["look", "parts"],
        look_head: ["title", "scope"],
        selection_head: ["title"],
        selection_part: ["where"],
        sources_line: ["list"],
        cut: [],
        all: [],
        part: ["number", "title"],
        the_title: [],
        the_opening: [],
      },
    }
  ),
  at(NODE, "config:look").num(
    "edit-simpledoc.look_chars",
    "One look shows at most this many characters of the simpledoc",
    2_000,
    100_000,
    1_000
  ),
  at(NODE, "copy:line").copyTable("edit.LINE", "The line under the answer, by what changed", {
    entries: {
      rewrote: ["what", "where"],
      added: ["what", "where"],
      removed: ["what", "where"],
      removed_part: ["what"],
      moved: ["what", "where"],
      moved_top: ["what"],
      joiner: [],
    },
  }),
  at(NODE, "copy:line").copyTable("edit.NOUNS", "What changed, counted", {
    entries: {
      paragraph_one: [],
      paragraph_many: ["n"],
      list_one: [],
      list_many: ["n"],
      quote_one: [],
      quote_many: ["n"],
      table_one: [],
      table_many: ["n"],
      chart_one: [],
      chart_many: ["n"],
      heading_one: [],
      heading_many: ["n"],
      block_one: [],
      block_many: ["n"],
      part: ["title"],
      title: [],
      opening: [],
    },
  }),
  at(NODE, "copy:line").copyTable("edit.HOVER", "The margin hover on a block Moe edited", {
    entries: { label: [], keep: [], undo: [] },
  }),
];
