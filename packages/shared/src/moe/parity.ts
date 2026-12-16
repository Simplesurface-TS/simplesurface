/**
 * What the analyst can do on the screen, and whether Moe can do the same (H3, 29 Oct; rows from the 29 Oct recce §4).
 * One row per UI action: the tool Moe does it with, or that Moe cannot. The rows Moe cannot do reach Moe every turn
 * as `{{cannot}}` in prompt:agent.MOE_REACH (each row's words are an entry of prompt:agent.CANNOT), so Moe says so
 * instead of doing something else and calling it done.
 *
 * Tests hold the table to the screen: every canvas block type has a row, and every palette, right-click, block menu,
 * selection toolbar, answer byline and chat picture action the web renders has a row (apps/web parity test reads the
 * components' labels). Adding one of those without a row fails the build.
 */

/** Where on the screen the action is. */
export type ParitySurface =
  | "canvas.block"
  | "canvas.palette"
  | "canvas.pane_menu"
  | "canvas.block_menu"
  | "canvas.selection"
  | "chat.byline"
  | "chat.image"
  | "chat.slash"
  | "canvas.slash"
  | "palette"
  | "mention"
  | "simpledoc"
  | "files";

/**
 * - tool: Moe does it with this tool.
 * - cannot: Moe can't, and an analyst could ask it to: Moe is told (prompt:agent.CANNOT, entry = the row's id).
 * - ui_only: the analyst's own control (copy, branch, undo, upload…); Moe isn't asked to do it, so it isn't told.
 * - retired: a block type the screen no longer makes; neither side adds it.
 */
export type ParityMoe = { tool: string } | "cannot" | "ui_only" | "retired";

export type ParityRow = {
  /** Stable: the CANNOT entry of a `cannot` row is this id. */
  id: string;
  surface: ParitySurface;
  /** The action in the analyst's words. */
  action: string;
  /** The labels the screen renders for it, exactly (the web parity test matches these). */
  ui: readonly string[];
  /** canvas.block rows: the block type (shared types/canvas.ts CANVAS_BLOCK_TYPES). */
  blockType?: string;
  moe: ParityMoe;
  /** A `cannot` row that shares another row's line (the same action on two surfaces): that row's id. */
  sameAs?: string;
  /**
   * The words a line about the row uses (C4d). A can't line that holds a word of a row Moe can do contradicts that
   * row (cannotContradictions), so "PPTX" or "slide" can never come back into a can't line.
   */
  names?: readonly string[];
};

const row = (
  id: string,
  surface: ParitySurface,
  action: string,
  moe: ParityMoe,
  ui: readonly string[] = [],
  blockType?: string
): ParityRow => ({ id, surface, action, ui, moe, ...(blockType ? { blockType } : {}) });

const PLACE = { tool: "place_on_canvas" } as const;
const CHANGE = { tool: "change_on_canvas" } as const;

export const PARITY_ROWS: readonly ParityRow[] = [
  // Canvas blocks, by type: adding one.
  row("block_text", "canvas.block", "Add a text block", PLACE, [], "text"),
  row("block_table", "canvas.block", "Add a table", PLACE, [], "table"),
  row("block_note", "canvas.block", "Add a note", PLACE, [], "note"),
  row("block_chart", "canvas.block", "Add a chart of a table", PLACE, [], "chart"),
  // H5: a picture of this chat goes on the canvas with place_on_canvas (kind image), as the analyst's "Put picture on canvas".
  row("image_to_canvas", "canvas.block", "Put a picture on the canvas", PLACE, [], "image"),
  row("block_code", "canvas.block", "Add a code block", "cannot", [], "code"),
  { ...row("block_group", "canvas.block", "Group blocks", "cannot", [], "group"), sameAs: "group" },
  row("block_file", "canvas.block", "A file block", "retired", [], "file"),
  row(
    "block_research_prompt",
    "canvas.block",
    "A research prompt block",
    "retired",
    [],
    "researchPrompt"
  ),
  row(
    "block_skill_refusal",
    "canvas.block",
    "A skill refusal block",
    "retired",
    [],
    "skillRefusal"
  ),

  // The palette (floating-palette.tsx).
  row("palette_text", "canvas.palette", "Add a text block", PLACE, ["Text block"]),
  row("palette_table", "canvas.palette", "Add a table", PLACE, ["Table block"]),
  row("palette_image", "canvas.palette", "Upload an image block", "ui_only", ["Image block"]),
  row("new_file", "canvas.palette", "Make a simpledoc, DOCX, PPTX or XLSX", { tool: "make_file" }, [
    "New simpledoc",
    "New DOCX",
    "New deck",
    "New spreadsheet",
  ]),
  row("upload_files", "canvas.palette", "Upload files", "ui_only", ["Upload files…"]),

  // Right-click on the empty canvas (canvas-area.tsx).
  row("pane_text", "canvas.pane_menu", "Add a text block", PLACE, ["Add text"]),
  row("pane_table", "canvas.pane_menu", "Add a table", PLACE, ["Add table"]),
  row("pane_image", "canvas.pane_menu", "Upload an image block", "ui_only", ["Add image"]),

  // Right-click on a block (block-context-menu.tsx).
  row("copy_block", "canvas.block_menu", "Copy a block to the clipboard", "ui_only", [
    "Copy to clipboard",
  ]),
  row("duplicate", "canvas.block_menu", "Duplicate a block", "cannot", ["Duplicate"]),
  row("lock_tags", "canvas.block_menu", "Lock or tag a block", "cannot", ["Tags", "Lock"]),
  row("remove_block", "canvas.block_menu", "Delete a block", CHANGE, ["Delete"]),

  // Several blocks selected (multi-select-toolbar.tsx).
  row("arrange", "canvas.selection", "Align or tidy blocks", "cannot", [
    "Align left",
    "Align center (horizontal)",
    "Align right",
    "Align top",
    "Align center (vertical)",
    "Align bottom",
    "Tidy into a row",
    "Tidy into a column",
  ]),
  row("ask_about_blocks", "canvas.selection", "Ask Moe about the selected blocks", "ui_only", [
    "Ask Moe about",
  ]),
  row("group", "canvas.selection", "Group blocks", "cannot", ["Group blocks"]),
  row("remove_blocks", "canvas.selection", "Delete blocks", CHANGE, ["Delete"]),

  // Done on a block itself, no menu.
  row("edit_block", "canvas.block", "Edit a text block, table or note", CHANGE),
  row("move_block", "canvas.block", "Move a block", CHANGE),
  row("edit_chart", "canvas.block", "Edit a chart", "cannot"),
  row("edit_image", "canvas.block", "Edit an image block's alt text", "cannot"),
  row("resize", "canvas.block", "Resize a block", "cannot"),

  // Under an answer (answer-byline.tsx, moe-put-on-canvas-button.tsx).
  row("copy_answer", "chat.byline", "Copy an answer", "ui_only", ["moe-copy-answer"]),
  row("answer_to_canvas", "chat.byline", "Put an answer on the canvas", PLACE, [
    "Put this answer on the canvas as a text block and table blocks",
    "Show this answer on the canvas",
  ]),
  row(
    "answer_to_simpledoc",
    "chat.byline",
    "Add an answer to the simpledoc",
    { tool: "put_in_report" },
    ["moe-add-to-report"]
  ),
  row("branch", "chat.byline", "Branch from an answer", "ui_only", ["moe-branch-from-here"]),
  row("rewind", "chat.byline", "Roll back to an answer", "ui_only", ["moe-roll-back-to-here"]),
  row("feedback", "chat.byline", "Tell us what is wrong with an answer", "ui_only", [
    "moe-something-wrong",
  ]),

  // A picture Moe drew, in the chat (chat-images.tsx).
  row("open_image", "chat.image", "Open a picture larger", "ui_only", ["Open larger"]),
  row("download_image", "chat.image", "Download a picture", "ui_only", ["Download"]),
  row("put_image_on_canvas", "chat.image", "Put a picture on the canvas", PLACE, [
    "Put picture on canvas",
  ]),
  row("image_to_simpledoc", "chat.image", "Put a picture in the simpledoc", "cannot"),
  row("draw_image", "chat.image", "Draw a picture", { tool: "generate_image" }),

  // The commands menus (commands.ts): what a command that asks Moe maps to, and the opens that are the analyst's own.
  row("web_search", "canvas.block", "Find sources on the web", { tool: "search" }),
  row("go_to", "palette", "Open a pane, go to a workspace or change a setting", "ui_only"),

  // The simpledoc and files.
  row("simpledoc_edit", "simpledoc", "Rewrite, delete or move a simpledoc block", {
    tool: "edit_simpledoc",
  }),
  row("read_file", "files", "Read a file", { tool: "read" }),
  // The free DOCX copy of a simpledoc: a route, no model (the chat's /docx).
  row("export_docx", "files", "Save the simpledoc as DOCX", "ui_only"),
  row("edit_docx", "files", "Edit a DOCX's paragraphs", { tool: "edit_file" }),
  { ...row("edit_xlsx", "files", "Edit an XLSX", "cannot"), names: ["XLSX"] },
  // C4d: a deck made here is changed in that same file (slides changed, added or removed, a new title) by make_file.
  {
    ...row("edit_pptx", "files", "Change, add or remove slides of a deck made here", {
      tool: "make_file",
    }),
    names: ["PPTX", "slide", "deck"],
  },
  // 8 Dec: no simpledoc is made from a deck (Open as simpledoc is gone). Moe never writes the slides out into one either:
  // its copy would cite the deck, not the deck's sources.
  row("deck_to_simpledoc", "files", "Make a simpledoc from a deck", "cannot"),
  row("send_share", "files", "Send, share or email a file", "cannot"),
];

/** The rows Moe cannot do, in table order, one per line of `{{cannot}}` (a row with `sameAs` shares that row's line). */
export const PARITY_CANNOT: readonly ParityRow[] = PARITY_ROWS.filter(
  (r) => r.moe === "cannot" && !r.sameAs
);

/** The tool a row names, or null. */
export const parityTool = (r: ParityRow): string | null =>
  typeof r.moe === "object" ? r.moe.tool : null;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The can't lines that contradict a row Moe can do (C4d): an entry whose words hold a `names` word of a row with a
 * tool, as a whole word (a plural too), in any case. The parity test runs it on prompt:agent.CANNOT's defaults and the
 * Bench contract on every draft of it (`cannot_agrees`), so a can't line can never again deny what a tool does.
 */
export function cannotContradictions(
  lines: Readonly<Record<string, string>>
): { entry: string; row: string; word: string }[] {
  const can = PARITY_ROWS.filter((r) => typeof r.moe === "object" && r.names?.length);
  const out: { entry: string; row: string; word: string }[] = [];
  for (const [entry, line] of Object.entries(lines))
    for (const r of can)
      for (const word of r.names!)
        if (new RegExp(`\\b${escapeRe(word)}s?\\b`, "i").test(line))
          out.push({ entry, row: r.id, word });
  return out;
}
