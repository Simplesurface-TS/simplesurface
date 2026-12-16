/**
 * Content keys of Moe inside the OnlyOffice editor (meta.ts conventions): how Moe reads a passage the analyst selected
 * in a file open in the editor ("Ask Moe" in the DOCX editor). Code keeps only the bridge ops (the editor plugin) and
 * the place's shape (validation/moe-lead.ts moeQuotePlaceSchema).
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const HARNESS = "apps/api/src/routes/moe/harness-turn.ts";
const EDIT_FILE = "apps/api/src/moe-next/edit-file.ts";
const SHEET_TOOL = "apps/api/src/sheets/tool.ts";
const RENAME_FILE = "apps/api/src/moe-next/rename-file.ts";

export const SLOTS: readonly QwSlot[] = [
  // 3.5.11 Name the deck: Moe renames a file in the analyst's exact words.
  {
    node: "tool.rename_file",
    id: "prompt:spec",
    kind: "prompt",
    label: "The tool description",
    path: RENAME_FILE,
    anchor: "prompt:rename-file.SPEC",
  },
  {
    node: "tool.rename_file",
    id: "prompt:results",
    kind: "prompt",
    label: "What Moe hears back",
    path: RENAME_FILE,
    anchor: "prompt:rename-file.RESULTS",
  },
  {
    node: "turn.history",
    id: "prompt:file-passage",
    kind: "prompt",
    label: "How Moe reads a passage selected in the editor",
    path: HARNESS,
    anchor: "prompt:quotes.FILE_PASSAGE",
  },
  {
    node: "tool.edit_file",
    id: "prompt:spec",
    kind: "prompt",
    label: "The tool description",
    path: EDIT_FILE,
    anchor: "prompt:edit-file.SPEC",
  },
  {
    node: "tool.edit_file",
    id: "prompt:results",
    kind: "prompt",
    label: "What Moe hears back",
    path: EDIT_FILE,
    anchor: "prompt:edit-file.RESULTS",
  },
  // simplesheets phase 1: Moe reads and changes a simplesheet.
  {
    node: "tool.edit_simplesheet",
    id: "prompt:spec",
    kind: "prompt",
    label: "The tool description",
    path: SHEET_TOOL,
    anchor: "prompt:simplesheet.SPEC",
  },
  {
    node: "tool.edit_simplesheet",
    id: "prompt:results",
    kind: "prompt",
    label: "What Moe hears back",
    path: SHEET_TOOL,
    anchor: "prompt:simplesheet.RESULTS",
  },
  {
    node: "tool.edit_simplesheet",
    id: "copy:line",
    kind: "copy",
    label: "The change's line under the answer, with Undo",
    path: SHEET_TOOL,
    anchor: "copy:simplesheet.LINE",
  },
  {
    node: "tool.edit_simplesheet",
    id: "copy:web",
    kind: "copy",
    label: "The simplesheet in the app: its marker, Keep / Undo under the answer, Versions",
    path: "apps/api/src/sheets/web-lines.ts",
    anchor: "copy:simplesheet.WEB",
  },
];

export const KEYS: readonly QwKey[] = [
  at("tool.rename_file", "prompt:spec").promptTable(
    "rename-file.SPEC",
    "rename_file tool descriptions (Moe renames a file in the analyst's words)"
  ),
  at("tool.rename_file", "prompt:results").promptTable(
    "rename-file.RESULTS",
    "What Moe hears back from rename_file",
    {
      entries: {
        renamed: ["name"],
        same: ["name"],
        no_file: ["file"],
        no_name: [],
        view_only: [],
        moe_changing: ["name"],
        checked_out: ["name"],
      },
    }
  ),
  at("turn.history", "prompt:file-passage").promptTable(
    "quotes.FILE_PASSAGE",
    "How Moe reads a passage the analyst selected in a file open in the editor",
    {
      entries: {
        head_one: [],
        head_many: ["n"],
        from: ["kind", "name", "id"],
        paragraphs: [],
        rich: ["kinds"],
      },
    }
  ),
  at("tool.edit_file", "prompt:spec").promptTable(
    "edit-file.SPEC",
    "edit_file tool descriptions (Moe changes paragraphs of a DOCX)"
  ),
  at("tool.edit_file", "prompt:results").promptTable(
    "edit-file.RESULTS",
    "What Moe hears back from edit_file",
    {
      entries: {
        sent: ["count", "name"],
        no_file: ["file"],
        not_in_turn: ["name"],
        no_copy: ["name"],
        not_docx: ["name"],
        no_ops: [],
        bad_ops: ["problems"],
        rich: ["paragraphs", "kinds"],
        too_many: ["max"],
        nothing_to_change: ["name", "paragraphs"],
      },
    }
  ),
  at("tool.edit_file", "prompt:results").prompt(
    "edit-file.COPY_KEPT",
    "The copy kept of the file, named in the result",
    { placeholders: ["copy"] }
  ),
  at("tool.edit_simplesheet", "prompt:spec").promptTable(
    "simplesheet.SPEC",
    "edit_simplesheet tool descriptions (Moe reads and changes a simplesheet)"
  ),
  at("tool.edit_simplesheet", "prompt:results").promptTable(
    "simplesheet.RESULTS",
    "What Moe hears back from edit_simplesheet",
    {
      entries: {
        no_file: ["file", "pointer"],
        not_sheet: ["name", "pointer"],
        pointer: ["name", "address"],
        from_files: [],
        read_it: [],
        which: [],
        wrong: [],
        bad_ref: ["ref", "name", "sheets"],
        bad_ops: ["problems"],
        too_many: ["max"],
        would_lose: ["name", "kinds"],
        refused_again: ["name", "kinds"],
        held: ["line"],
        stopped: [],
        engine_failed: ["name", "at", "why"],
        unavailable: ["name"],
        stale: ["name"],
        done: ["name", "n", "changes", "names", "ties"],
        changes: ["cells"],
        outputs: ["moved"],
        names: ["list"],
        ties_ok: ["n"],
        ties_off: ["bad", "n", "which"],
        look_range: ["name", "range", "rows", "inputs"],
        look_inputs: ["rows"],
        look_cell: ["name", "cell", "formula", "value", "rows", "inputs"],
        look_typed: ["name", "cell", "value", "inputs"],
        look_sources: ["name", "rows"],
        look_ties: ["name", "rows"],
        no_ties: ["name"],
        tie_yes: [],
        tie_no: [],
      },
    }
  ),
  at("tool.edit_simplesheet", "copy:line").copyTable(
    "simplesheet.LINE",
    "The line under the answer when Moe changed a simplesheet",
    {
      entries: {
        changed: ["cells", "name"],
        one_cell: [],
        cells: ["n"],
        rows: ["n"],
        sources: ["n"],
      },
    }
  ),
  at("tool.edit_simplesheet", "copy:line").copy(
    "simplesheet.UNDONE",
    "The version note when Moe's change to a simplesheet is undone"
  ),
  at("tool.edit_simplesheet", "copy:web").copyTable(
    "simplesheet.WEB",
    "The simplesheet in the app: the marker in the file list and above the editor, Keep / Undo on Moe's change under the answer, and the versions list where it names the file",
    {
      entries: {
        marker: [],
        marker_title: [],
        open: [],
        keep: [],
        kept: [],
        undo: [],
        undone: ["name"],
        undo_failed: [],
        undo_held: [],
        restore_body: ["n"],
        stale: [],
      },
    }
  ),
];
