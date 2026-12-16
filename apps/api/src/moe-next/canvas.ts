// Moe's canvas tools: place_on_canvas puts text, sourced tables, notes, charts of a table and pictures drawn in this chat
// (H5) on the workspace canvas;
// change_on_canvas edits, moves or removes a block already there (C2). Both are offered whenever the turn has a canvas. This module
// checks the model's request against the evidence it has seen, resolves every citation to the page behind it, writes
// the board Moe reads, and holds the rule for whose blocks Moe may change. The chat shell
// (routes/moe/canvas-placement.ts) reads the canvas, turns pages into workspace sources and writes the change, so the
// engine stays free of the database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MOE_BLOCK_TYPES, type MoeBlockType } from "@simplesurface/shared";
import { parseSkill } from "@simplesurface/shared/skills";
import type { ToolSpec } from "./llm.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineNumber, defineTable, defineText, derive, fill } from "../moe-content/store.js";
import { resolveCitation, type EvidenceStore } from "./evidence.js";
import { skillsRoot } from "../document-agents/skills.js";

export type CanvasSource = {
  url: string;
  title: string;
  site?: string;
  /** The passage cited, in the source's own words (the quote behind a cell's source marker). */
  excerpt?: string;
};
/** What place_on_canvas makes: Moe's block types, and a picture drawn in this chat (H5). */
export type PlaceKind = MoeBlockType | "image";
export type CanvasPlacement = {
  kind: PlaceKind;
  title?: string;
  /**
   * The block in the canvas shape: text { text }, note { text, category }, table { columns, rows }. A table's
   * citation-column cells hold the id Moe cited (S3.1) from `sources`, and a row's `cites` maps a value column to
   * the id its figure stands on; text and notes carry their citations as links. A chart is { from, x?, y?, chart? }:
   * `from` is the table's board id, and the shell draws the chart from that table's cells. An image is
   * { imageId, alt }: the shell reads the stored picture and makes the image block.
   */
  content: Record<string, unknown>;
  /** The id Moe cited (S3.1) → the page and passage behind it, for every citation in a table. */
  sources: Record<string, CanvasSource>;
  /** The board id (B3) of the block this one relates to: it lands beside that block. */
  near?: string;
};
/**
 * What the analyst's page said of a block Moe placed or changed (H4): it applied it, skipped it (and why), held it for
 * the analyst (a change asked from the canvas waits for their go), or nothing yet (null: no page listening, or no
 * report in time). `confirm` is the id the page reports it by.
 */
export type PageWord = {
  confirm: string;
  said: "applied" | "skipped" | "held" | null;
  why?: "gone" | "changed" | "refused";
};

export type PlaceResult =
  | {
      ok: true;
      blockId: string;
      ref?: string;
      /** Something Moe should know about what was made (a chart that left a column out). */
      note?: string;
      /** What the page said of it (H4); absent where no page can report (a shell without the confirm channel). */
      page?: PageWord;
    }
  | { ok: false; message: string };
/** Writes one block to the canvas. Supplied by the chat shell; absent when there is no canvas (e.g. a report check). */
export type PlaceOnCanvas = (p: CanvasPlacement) => Promise<PlaceResult>;

/**
 * Whether the analyst's canvas is open, from the facts the app sent with the question. The one rule: the briefing's
 * CANVAS line, the turn's situation and where a drawn picture goes all read it, so Moe is never told one thing while
 * code does another. The app saying nothing (an older client, the bench runner) counts as closed.
 */
export function canvasIsOpen(facts: { canvasOpen: boolean } | null | undefined): boolean {
  return facts?.canvasOpen === true;
}

/** The question names the canvas: a picture Moe draws goes there even while the canvas is closed. */
const NAMES_CANVAS = /\bcanvas\b/i;

/** Whether a picture Moe draws goes on the canvas too: the canvas is open (canvasIsOpen), or the question names it. */
export function drawsOntoCanvas(
  facts: { canvasOpen: boolean } | null | undefined,
  question: string
): boolean {
  return canvasIsOpen(facts) || NAMES_CANVAS.test(question);
}

/** One block as Moe sees it on the board. */
export type BoardEntry = {
  ref: string;
  id: string;
  type: string;
  title: string;
  /** What the block says (shared canvas-board.ts blockText), cut at setting:canvas.board_text_chars. */
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  byMoe: boolean;
  /**
   * K8 — a colleague's shared block on the asker's canvas: its author's name ("" when not known). Absent on every
   * block of the asker's own, so a workspace of one reads as before.
   */
  by?: string;
};
export type CanvasChange =
  | { action: "edit"; ref: string; placement: CanvasPlacement }
  | { action: "move"; ref: string; near: string }
  | { action: "remove"; ref: string };
export type ChangeResult =
  | {
      ok: true;
      text: string;
      kind: string;
      title?: string;
      action: CanvasChange["action"];
      /** The block changed (the turn ledger's id for it). */
      blockId?: string;
      /** What the page said of the change (H4). */
      page?: PageWord;
    }
  | { ok: false; message: string };
/**
 * The canvas as this turn sees it, and the way to change it. Supplied by the chat shell with the placer; absent when
 * the turn has no canvas.
 */
export type CanvasBoard = {
  /** The board for the turn's preamble; "" when the canvas is empty. */
  text: () => string;
  /** A board id's block type, or null when the id is not on the board. */
  typeOf: (ref: string) => string | null;
  change: (c: CanvasChange) => Promise<ChangeResult>;
};

const KINDS = MOE_BLOCK_TYPES;
/** What place_on_canvas takes (H5): Moe's block types, and a picture of this chat. change_on_canvas edits KINDS only. */
const PLACE_KINDS: readonly PlaceKind[] = [...MOE_BLOCK_TYPES, "image"];
/** Moe's words for a chart's kind → the canvas's (columns are what the canvas calls bars). */
const CHART_KINDS: Record<string, "bar" | "line" | "pie" | undefined> = {
  column: "bar",
  bar: "bar",
  line: "line",
  pie: "pie",
};
const COLUMN_TYPES = ["text", "number", "currency", "date", "percentage", "url", "source"] as const;

export const PLACE_ON_CANVAS_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "place_on_canvas",
    description:
      "Put a block on the analyst's workspace canvas. The block appears on the canvas straight away; still write " +
      "your answer in chat.\n" +
      "- text: prose (`text`, markdown). Cite like in chat, e.g. [S3.1]; citations become links to the page.\n" +
      "- note: a short insight, question, to-do or reference (`text`, `category`).\n" +
      "- table: `columns` and `rows`. Each row's `cells` maps a column id to its value. Add a column of type " +
      '"source" and put in each row the id of the passage that supports it (e.g. "S3.1"): one id per cell, only ids ' +
      "shown in your search and read results. It shows as a clickable source pill. To source a figure itself, give " +
      'the row `sources`: a column id → the passage it stands on, e.g. {"gov": "S4.2"}; the figure then carries a small ' +
      "source marker that shows the quote.\n" +
      "- chart: a chart of a table already on the canvas. Give `from`, the table's id in THE CANVAS (e.g. B3); the " +
      "chart is drawn from the table's cells, lands beside it and carries the table's sources. Never type the " +
      "points. Leave `x`, `y` and `chart` out unless the analyst asked for them.\n" +
      "- image: a picture drawn earlier in this chat. Give `imageId`, its id from the briefing's list of pictures; " +
      "the picture itself lands on the canvas. Never place text or a note in its place.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...PLACE_KINDS] },
        near: {
          type: "string",
          description:
            "The id from THE CANVAS (e.g. B3) of the block this one relates to: it lands beside that block, " +
            "on top of nothing. Leave it out for a block that relates to nothing there.",
        },
        title: {
          type: "string",
          description: "A short title for the block (under 80 characters).",
        },
        from: {
          type: "string",
          description: "For chart: the id from THE CANVAS (e.g. B3) of the table to draw.",
        },
        x: {
          type: "string",
          description:
            "For chart: the id of the column that names the points. Default: the first column of names.",
        },
        y: {
          type: "array",
          description:
            "For chart: the ids of the columns to draw. Default: every column of numbers.",
          items: { type: "string" },
        },
        chart: {
          type: "string",
          enum: ["column", "line", "pie"],
          description:
            "For chart: the kind. Default: line when the points are periods (years, quarters), else column.",
        },
        imageId: {
          type: "string",
          description: "For image: the picture's id from the briefing's list of pictures.",
        },
        text: { type: "string", description: "For text and note: the body." },
        category: {
          type: "string",
          enum: ["insight", "question", "todo", "reference"],
          description: "For note. Default insight.",
        },
        columns: {
          type: "array",
          description: "For table: up to 20 columns.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: 'Short and stable, e.g. "company".' },
              name: { type: "string", description: "The header the analyst sees." },
              type: { type: "string", enum: [...COLUMN_TYPES] },
            },
            required: ["id", "name"],
          },
        },
        rows: {
          type: "array",
          description: "For table: up to 200 rows.",
          items: {
            type: "object",
            properties: {
              cells: {
                type: "object",
                description:
                  'Column id → value, e.g. {"company": "Zepto", "gov": "$3.5 billion", "src": "S4.2"}.',
                additionalProperties: { type: "string" },
              },
              sources: {
                type: "object",
                description:
                  'Column id → the passage id its figure stands on, e.g. {"gov": "S4.2"}. Only ids shown in your ' +
                  "search and read results.",
                additionalProperties: { type: "string" },
              },
            },
            required: ["cells"],
          },
        },
      },
      required: ["kind"],
    },
  },
};

/** What a change may carry: an edit's new content has the same shape as a placement's. */
const CONTENT_PARAMS = PLACE_ON_CANVAS_SPEC.function.parameters as {
  properties: Record<string, unknown>;
};

export const CHANGE_ON_CANVAS_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "change_on_canvas",
    description:
      "Change a block already on the canvas: `edit` what it says, `move` it beside another block, or `remove` it. " +
      "Name the block by its id in THE CANVAS (e.g. B3). Change your own blocks freely. Change the analyst's only " +
      "when their message asks about that block; otherwise ask them first. An edit replaces the whole body: give " +
      "all of it (a table's every row), in the same shape as place_on_canvas. If the block changed since you read " +
      "it, nothing is changed and you are shown what it says now.",
    parameters: {
      type: "object",
      properties: {
        block: { type: "string", description: "The block's id in THE CANVAS, e.g. B3." },
        action: { type: "string", enum: ["edit", "move", "remove"] },
        near: {
          type: "string",
          description: "For move: the id of the block to put it beside.",
        },
        title: CONTENT_PARAMS.properties.title,
        text: CONTENT_PARAMS.properties.text,
        category: CONTENT_PARAMS.properties.category,
        columns: CONTENT_PARAMS.properties.columns,
        rows: CONTENT_PARAMS.properties.rows,
      },
      required: ["block", "action"],
    },
  },
};

/** The skill file on disk: the store's default for skill:canvas/SKILL.md. Throws when it is missing or broken. */
function diskCanvasSkill(): string {
  const root = skillsRoot();
  if (!root) throw new Error("The canvas skill was not found (canvas/SKILL.md)");
  const text = readFileSync(join(root, "canvas", "SKILL.md"), "utf8");
  const parsed = parseSkill(text, "canvas");
  if (parsed.problems.length)
    throw new Error(`The canvas skill breaks the format: ${parsed.problems.join("; ")}`);
  return text;
}
export const CANVAS_SKILL_KEY = "skill:canvas/SKILL.md";
const canvasSkill = defineText(CANVAS_SKILL_KEY, diskCanvasSkill());

/** The tools' words (prompt:canvas.SPEC), by path (spec-text.ts); their schemas stay code. */
const CANVAS_SPEC_KEY = "prompt:canvas.SPEC";
const canvasTexts = defineTable(CANVAS_SPEC_KEY, {
  ...specTexts(PLACE_ON_CANVAS_SPEC),
  ...specTexts(CHANGE_ON_CANVAS_SPEC),
});
/** place_on_canvas as the turn's content scope words it: its description, then the canvas skill's body. */
export const placeOnCanvasSpec = (): ToolSpec =>
  derive("canvas.SPEC", [CANVAS_SPEC_KEY, CANVAS_SKILL_KEY], () => {
    const spec = withSpecTexts(PLACE_ON_CANVAS_SPEC, canvasTexts());
    const body = parseSkill(canvasSkill(), "canvas").body.trim();
    if (body) spec.function.description = `${spec.function.description}\n\n${body}`;
    return spec;
  });
/** change_on_canvas as the turn's content scope words it. */
export const changeOnCanvasSpec = (): ToolSpec =>
  derive("canvas.CHANGE_SPEC", [CANVAS_SPEC_KEY], () =>
    withSpecTexts(CHANGE_ON_CANVAS_SPEC, canvasTexts())
  );

/** Same marker grammar as `cite.ts`: [S3.1], [S3.1, S7], [C2], [F1.4], [I1.2]. */
const MARKER = /\[(\s*[SFCI]\d+(?:\.\d+)?(?:\s*[,;]\s*[SFCI]\d+(?:\.\d+)?)*\s*)\]/g;

// content/quickwins: what Moe hears when a block cannot be placed or changed, the board's words, and the title cap code
// keeps (the spec above says "under 80"; the canvas tool takes up to 200, so the cap may not go above it).
const MESSAGES = defineTable("prompt:canvas.MESSAGES", {
  no_pages:
    "You have not found any pages yet; search or read first, or leave the source cells empty.",
  no_columns: "A table needs `columns`: [{ id, name, type? }].",
  no_rows: "A table needs `rows`: [{ cells }].",
  board_head:
    "THE CANVAS (blocks on it: {{count}}). Ids, kinds, titles, who made each, place and size, and the first line. " +
    "Use an id with change_on_canvas, or as `near` to place a new block beside it.",
  board_more: "Not listed here: {{count}} more.",
  board_ask:
    "The analyst asked this from the canvas, about {{refs}} (they selected them). Answer there: put what they " +
    "asked for on the canvas with place_on_canvas, beside them, or change those blocks with change_on_canvas. A new " +
    "block lands as a draft they keep or discard; a change to more than one block waits for their go-ahead. The " +
    "line under your answer says what you placed and changed, so don't restate it in chat.",
  no_block: "{{ref}} is not a block in THE CANVAS. Use an id from that list.",
  bad_action: 'action must be "edit", "move" or "remove".',
  no_near: "A move needs `near`: the id of the block to put it beside.",
  not_editable: "You cannot edit {{ref}} (kind: {{kind}}). You can move it or remove it.",
  chart_not_editable:
    "You cannot edit {{ref}}: a chart is drawn from its table. Change the table, then tell the analyst the chart's " +
    "Regenerate button draws it again; or remove the chart and make a new one from the table.",
  no_from: "A chart needs `from`: the id in THE CANVAS of the table to draw (e.g. B3).",
  not_a_table:
    "{{ref}} is a {{kind}}, not a table. A chart is drawn from a table block: use a table's id from THE CANVAS.",
  table_unread: "The table {{ref}} could not be read just now. Try once more, or tell the analyst.",
  bad_cite_column: 'Row {{row}}: `sources` names "{{col}}", which is not a column of this table.',
  cite_in_source_column:
    'Row {{row}}: "{{col}}" is a source column; put the passage id in the cell, and use `sources` for value columns.',
  ask_first:
    "Nothing was changed: {{ref}} is the analyst's block, and their message doesn't select it or name it by its " +
    "title. Ask in one line which block they mean, naming it by its title in quotes, e.g. Do you mean your note " +
    '"Pricing risks"? When they say yes, you can change it.',
  changed_since:
    "Nothing was changed: {{ref}} changed since you read it. It now reads: {{line}}. Decide again from this.",
  gone: "Nothing was changed: {{ref}} is no longer on the canvas.",
  not_connected:
    "Nothing was changed: the analyst's canvas is not open in a tab right now. Tell them in these words: " +
    "\"The canvas isn't open, so I didn't change anything.\"",
  unread:
    "Nothing was changed: the canvas could not be read just now. Try once more, or tell the analyst.",
  edited: "Changed {{ref}} on the canvas.",
  moved: "Moved {{ref}} beside {{near}} on the canvas.",
  removed: "Removed {{ref}} from the canvas.",
  receipt:
    "Under your answer the analyst sees a line code writes, naming every block this answer placed or changed, so " +
    "you need not say where things went.",
  closed:
    "The block is on the canvas, and the page opens the canvas to show it. The line under your answer names it, so " +
    "say nothing about where it went.",
  no_image:
    "An image block needs `imageId`: the id of a picture from the briefing's list of pictures.",
  unknown_picture:
    "Nothing was placed: {{id}} is not a picture of this chat. Use an id from the briefing's list of pictures.",
  drawn_on_canvas:
    "Nothing was placed: that picture went onto the canvas when you drew it, so it is there already.",
  drawn_chat_only:
    "Nothing was placed: that picture was drawn into the chat only (the canvas is closed and the ask does not name " +
    "it), so it stays in the chat. The analyst can put it on the canvas from under the picture.",
  no_picture: "Nothing was placed: that picture can no longer be found.",
  // T12 (18-28 Nov, live and staging): a table placed on the canvas when the ask never mentioned it.
  not_asked:
    "Nothing was placed: the analyst did not ask for the canvas in this message, and they are not working on it. " +
    "Keep the answer in the chat. If a block would help, offer it in one short line; place it only when they ask.",
  // K8: a colleague's shared block on the analyst's canvas.
  board_author: "{{name}}'s, shared with the analyst",
  a_colleague: "a colleague",
  ask_first_shared:
    "Nothing was changed: {{ref}} is {{name}}'s shared block on the analyst's canvas, and their message does not ask " +
    "about it. Ask them first, in one line.",
  colleagues_block:
    "Nothing was changed: {{ref}} is {{name}}'s block, shared with the analyst, and only {{name}} changes what it says. If " +
    "the analyst wants it changed, put your own version beside it with place_on_canvas (near {{ref}}), then say so " +
    "in one line, in these words: \"That's {{name}}'s block, so I've put my version next to it.\" From the block " +
    "itself they can also make a copy of it, or leave {{name}} a note.",
});
const titleMaxChars = defineNumber("setting:canvas.title_max_chars", 200);

/* ── The board Moe reads ── */

const BY_MOE = "yours";
const BY_ANALYST = "the analyst's";

/** One block's line on the board. */
const boardLine = (e: BoardEntry) => {
  const title = e.title ? ` "${e.title}"` : "";
  const line = e.text ? ` · ${e.text}` : "";
  const at = `at ${Math.round(e.x)},${Math.round(e.y)}, ${Math.round(e.width)}×${Math.round(e.height)}`;
  return `${e.ref} · ${e.type}${title} · ${whose(e)} · ${at}${line}`;
};

/** Who made a block, on its board line: Moe, the analyst, or (K8) the colleague who shared it. */
function whose(e: BoardEntry): string {
  if (e.by === undefined) return e.byMoe ? BY_MOE : BY_ANALYST;
  const m = MESSAGES();
  return fill(m.board_author, { name: e.by || m.a_colleague });
}

/**
 * The board for the turn's preamble: a head line, one line per block shown, and how many were left out; for an ask
 * made from the canvas (C3), which blocks it is about.
 */
export function boardText(
  shown: readonly BoardEntry[],
  total: number,
  askedAbout: readonly string[] = []
): string {
  if (!total) return "";
  const m = MESSAGES();
  const lines = [fill(m.board_head, { count: String(total) }), ...shown.map(boardLine)];
  if (total > shown.length) lines.push(fill(m.board_more, { count: String(total - shown.length) }));
  if (askedAbout.length) lines.push(fill(m.board_ask, { refs: askedAbout.join(", ") }));
  return lines.join("\n");
}

/** Words of a title or a message, compared without case, spacing or punctuation. */
const words = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

/** What the analyst's turn points at: the blocks selected or asked about, their message, and Moe's last answer. */
export type ChangeTurn = { selected: ReadonlySet<string>; message: string; lastAnswer: string };

/**
 * Whether Moe may change a block this turn. Its own blocks: always. The analyst's: only when the analyst's message
 * selects it (the canvas selection or the block they asked Moe about) or names it by its title, or when Moe's last
 * answer named it in a question (Moe asked, and this message is the reply). Code holds this, not the wording.
 */
export function mayChange(
  block: { id: string; title: string; byMoe: boolean },
  turn: ChangeTurn
): boolean {
  if (block.byMoe) return true;
  if (turn.selected.has(block.id)) return true;
  const title = words(block.title);
  if (title.trim().length < 3) return false;
  if (words(turn.message).includes(title)) return true;
  return turn.lastAnswer.includes("?") && words(turn.lastAnswer).includes(title);
}

/** The words that name the canvas in an ask ("put it on the canvas", "on my board"). */
const CANVAS_WORDS = /\b(?:canvas|board|whiteboard)\b/i;

/** What the analyst's turn says about the canvas, for mayPlace. */
type PlaceTurn = {
  /** The ask came from the canvas (C3). */
  fromCanvas: boolean;
  /** Blocks the analyst selected or asked about. */
  selected: ReadonlySet<string>;
  /** The analyst's own words. */
  message: string;
  /** Moe's previous answer ("" for a first message). */
  lastAnswer: string;
  /** The titles of the blocks on the canvas. */
  titles: readonly string[];
  /** The analyst's message is a short yes (asks.ts isShortYes). */
  shortYes: boolean;
};

/**
 * T12 (data loss, 18-28 Nov: "Placed on the canvas: a table" though only a table, or a table in the simpledoc, was
 * asked for): whether Moe may place a block this turn. Only when the analyst asked for the canvas or is working on it:
 * the ask came from the canvas, they selected blocks, their message names the canvas or one of its blocks by its
 * title, or it is a short yes to Moe's last answer offering the canvas. Code holds this, not the wording: the skill's
 * "a table they'd want to keep" stays the model's to offer, never to do unasked.
 */
export function mayPlace(turn: PlaceTurn): boolean {
  if (turn.fromCanvas || turn.selected.size) return true;
  if (CANVAS_WORDS.test(turn.message)) return true;
  const said = words(turn.message);
  if (turn.titles.some((t) => words(t).trim().length >= 3 && said.includes(words(t)))) return true;
  return turn.shortYes && CANVAS_WORDS.test(turn.lastAnswer);
}

/**
 * H4: what Moe hears when the analyst's page did not make a block it placed or changed, and when the page has not
 * confirmed it yet. `{{what}}` is the tool's own line (Placed a table…), `{{why}}` one of the reasons below.
 */
const PAGE_SAID = defineTable("prompt:canvas.PAGE_SAID", {
  skipped:
    "Not made: the analyst's canvas did not take this ({{why}}). Don't say it is on the canvas; say plainly it was not made.",
  pending: "{{what}} The analyst's page has not confirmed it yet.",
  gone: "the block is no longer there",
  changed: "the block was changed since you read it",
  refused: "the canvas could not take it",
});

/** The result Moe reads for a placement or change, given what the page said (H4). */
export function pageSaidText(what: string, page: PageWord | undefined): string {
  if (!page || page.said === "applied") return what;
  const w = PAGE_SAID();
  if (page.said === "skipped") return fill(w.skipped, { why: w[page.why ?? "refused"]! });
  return fill(w.pending, { what });
}

/** The engine's words for the shell's refusals, so they stay content. */
export const canvasMessages = {
  noBlock: (ref: string) => fill(MESSAGES().no_block, { ref }),
  askFirst: (ref: string) => fill(MESSAGES().ask_first, { ref }),
  /** K8: a colleague's shared block; `name` is "" when not known. */
  colleaguesBlock: (ref: string, name: string) =>
    fill(MESSAGES().colleagues_block, { ref, name: name || MESSAGES().a_colleague }),
  /** K8: a move or removal of a colleague's block the analyst's message is not about. */
  askFirstShared: (ref: string, name: string) =>
    fill(MESSAGES().ask_first_shared, { ref, name: name || MESSAGES().a_colleague }),
  changedSince: (ref: string, line: string) =>
    fill(MESSAGES().changed_since, { ref, line: line || "(empty)" }),
  gone: (ref: string) => fill(MESSAGES().gone, { ref }),
  notATable: (ref: string, kind: string) => fill(MESSAGES().not_a_table, { ref, kind }),
  tableUnread: (ref: string) => fill(MESSAGES().table_unread, { ref }),
  notConnected: () => MESSAGES().not_connected,
  noPicture: () => MESSAGES().no_picture,
  notAsked: () => MESSAGES().not_asked,
  unread: () => MESSAGES().unread,
  done: (c: CanvasChange) => {
    const m = MESSAGES();
    const did =
      c.action === "edit"
        ? fill(m.edited, { ref: c.ref })
        : c.action === "move"
          ? fill(m.moved, { ref: c.ref, near: c.near })
          : fill(m.removed, { ref: c.ref });
    return `${did} ${m.receipt}`;
  },
};

const listIds = (ev: EvidenceStore) => {
  const ids = ev.sources.filter((s) => s.kind === "web" && s.url).map((s) => s.id);
  if (!ids.length) return MESSAGES().no_pages;
  return `Pages you can cite: ${ids.slice(0, 30).join(", ")}${ids.length > 30 ? "…" : ""}.`;
};

type Resolved = { ok: true; id: string; source: CanvasSource } | { ok: false; error: string };

/** The longest quote kept with a cell's source. */
const QUOTE_CHARS = 600;
/** A passage as the quote behind a cell: its words on one line, cut at a word. */
function passageQuote(text: string): string | undefined {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  if (t.length <= QUOTE_CHARS) return t;
  const cut = t.slice(0, QUOTE_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), QUOTE_CHARS / 2)).trimEnd()}…`;
}

/** One citation id → the web page behind it, or why it cannot be linked from the canvas. */
function resolvePage(ev: EvidenceStore, raw: string): Resolved {
  const id = raw.replace(/[[\]\s]/g, "").toUpperCase();
  const hit = /^[SFCI]\d+(\.\d+)?$/.test(id) ? resolveCitation(ev, id) : null;
  if (!hit) return { ok: false, error: `"${raw}" is not an id you were shown.` };
  if (hit.source.kind === "calc")
    return {
      ok: false,
      error: `"${id}" is a calculation, not a page: put the result in a value cell and cite the page its inputs came from.`,
    };
  if (hit.source.kind !== "web" || !hit.source.url)
    return {
      ok: false,
      error: `"${id}" is an attached document or image, which the canvas cannot link to: cite a web page or leave the cell empty.`,
    };
  const s = hit.source;
  const excerpt = hit.passages[0]?.text ? passageQuote(hit.passages[0].text) : undefined;
  // Keyed by the id Moe cited (S3.1), not the page's (S3): two passages of one page are two quotes.
  return {
    ok: true,
    id,
    source: { url: s.url!, title: s.title, site: s.site, ...(excerpt ? { excerpt } : {}) },
  };
}

/** Citation markers in prose → markdown links to their pages (the canvas renders them); calculations drop out. */
function linkCitations(text: string, ev: EvidenceStore, errors: string[]): string {
  return text.replace(MARKER, (_m, inner: string) => {
    const links: string[] = [];
    for (const raw of inner.split(/[,;]/)) {
      const id = raw.trim();
      if (/^C\d+$/i.test(id)) continue;
      const r = resolvePage(ev, id);
      if (!r.ok) {
        if (!/^[FI]/i.test(id)) errors.push(r.error);
        continue;
      }
      const link = `[${r.source.site || r.source.title}](${r.source.url})`;
      if (!links.includes(link)) links.push(link);
    }
    return links.length ? `(${links.join(", ")})` : "";
  });
}

const asString = (v: unknown) =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
const fail = (errors: string[], ev: EvidenceStore) =>
  `Nothing was placed on the canvas. ${errors.slice(0, 5).join(" ")} ${listIds(ev)} Fix this and call place_on_canvas again.`;

/**
 * Builds the placement from the model's arguments: resolves every citation against the evidence and returns a
 * message the model can act on when something does not resolve. Shape checks (column ids, sizes) happen in the
 * shell with the canvas tool's own validator, so the two never disagree.
 */
/**
 * The pictures of this chat place_on_canvas may take (H5), by id: what each shows, and, for one drawn this turn,
 * whether its drawing put it on the canvas. A picture drawn this turn keeps the drawing's rule: on the canvas only when
 * the canvas is open or the ask names it, so it is never placed a second time, nor placed when the drawing kept it in
 * the chat.
 */
export type ChatPictures = ReadonlyMap<string, { alt: string; drawnNow?: { onCanvas: boolean } }>;

export function buildPlacement(
  args: Record<string, unknown>,
  ev: EvidenceStore,
  pictures?: ChatPictures
): { ok: true; placement: CanvasPlacement } | { ok: false; message: string } {
  const kind = args.kind as CanvasPlacement["kind"];
  if (!PLACE_KINDS.includes(kind))
    return { ok: false, message: 'kind must be "text", "table", "note", "chart" or "image".' };
  const title = asString(args.title).trim().slice(0, titleMaxChars()) || undefined;
  const errors: string[] = [];

  if (kind === "image") {
    const id = asString(args.imageId).trim();
    if (!id) return { ok: false, message: MESSAGES().no_image };
    const picture = pictures?.get(id);
    if (!picture) return { ok: false, message: fill(MESSAGES().unknown_picture, { id }) };
    if (picture.drawnNow)
      return {
        ok: false,
        message: picture.drawnNow.onCanvas
          ? MESSAGES().drawn_on_canvas
          : MESSAGES().drawn_chat_only,
      };
    const alt = picture.alt.trim();
    return {
      ok: true,
      placement: {
        kind,
        title: title ?? (alt.slice(0, titleMaxChars()) || undefined),
        content: { imageId: id, alt },
        sources: {},
      },
    };
  }

  if (kind === "text" || kind === "note") {
    const raw = asString(args.text).trim();
    // Literal truth: a block with no words is never placed (nor an edit that would empty one); Moe hears why.
    if (!raw)
      return { ok: false, message: `Nothing was placed: a ${kind} block needs its \`text\`.` };
    const text = linkCitations(raw, ev, errors).replace(/[ \t]+([.,;:])/g, "$1");
    if (errors.length) return { ok: false, message: fail(errors, ev) };
    const content: Record<string, unknown> =
      kind === "note" ? { text, ...(args.category ? { category: args.category } : {}) } : { text };
    return { ok: true, placement: { kind, title, content, sources: {} } };
  }

  if (kind === "chart") {
    const from = asString(args.from).trim().toUpperCase();
    if (!from) return { ok: false, message: MESSAGES().no_from };
    const x = asString(args.x).trim();
    const y = (Array.isArray(args.y) ? args.y : []).map(asString).filter(Boolean);
    const chart = CHART_KINDS[asString(args.chart).trim().toLowerCase()];
    const content = {
      from,
      ...(x ? { x } : {}),
      ...(y.length ? { y } : {}),
      ...(chart ? { chart } : {}),
    };
    // It lands beside its table unless Moe said otherwise.
    return { ok: true, placement: { kind, title, content, sources: {}, near: from } };
  }

  if (!Array.isArray(args.columns) || !args.columns.length)
    return { ok: false, message: MESSAGES().no_columns };
  if (!Array.isArray(args.rows)) return { ok: false, message: MESSAGES().no_rows };
  const columns: Record<string, unknown>[] = args.columns.map((c) => {
    const col = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const type = col.type === "source" || col.type === "citation" ? "citation" : col.type;
    return {
      ...col,
      ...(type ? { type } : {}),
      // The analyst should not retype a source link by hand; the pill is the provenance.
      ...(type === "citation" ? { aiLocked: true } : {}),
    };
  });
  const sourceCols = new Set(
    columns.filter((c) => c.type === "citation").map((c) => asString(c.id))
  );
  const columnIds = new Set(columns.map((c) => asString(c.id)));
  const sources: Record<string, CanvasSource> = {};
  const rows = args.rows.map((r, i) => {
    const row = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const given = (row.cells && typeof row.cells === "object" ? row.cells : {}) as Record<
      string,
      unknown
    >;
    const cells: Record<string, string> = {};
    for (const [key, value] of Object.entries(given)) {
      const text = asString(value).trim();
      if (!sourceCols.has(key) || !text) {
        cells[key] = asString(value);
        continue;
      }
      const ids = text
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length > 1) {
        errors.push(
          `Row ${i + 1}, "${key}": one id per source cell (got ${ids.join(", ")}); add another source column for a second source.`
        );
        continue;
      }
      const res = resolvePage(ev, ids[0]!);
      if (!res.ok) {
        errors.push(`Row ${i + 1}, "${key}": ${res.error}`);
        continue;
      }
      sources[res.id] = res.source;
      cells[key] = res.id;
    }
    // A value column's own source: the figure carries a marker that shows the quote.
    const cites: Record<string, string> = {};
    const givenCites = (
      row.sources && typeof row.sources === "object" ? row.sources : {}
    ) as Record<string, unknown>;
    for (const [key, value] of Object.entries(givenCites)) {
      const raw = asString(value).trim();
      if (!raw) continue;
      if (!columnIds.has(key)) {
        errors.push(fill(MESSAGES().bad_cite_column, { row: String(i + 1), col: key }));
        continue;
      }
      if (sourceCols.has(key)) {
        errors.push(fill(MESSAGES().cite_in_source_column, { row: String(i + 1), col: key }));
        continue;
      }
      if (/[,;]/.test(raw)) {
        errors.push(`Row ${i + 1}, "${key}": one id per cell (got ${raw}).`);
        continue;
      }
      const res = resolvePage(ev, raw);
      if (!res.ok) {
        errors.push(`Row ${i + 1}, "${key}": ${res.error}`);
        continue;
      }
      sources[res.id] = res.source;
      cites[key] = res.id;
    }
    return {
      ...(typeof row.id === "string" ? { id: row.id } : {}),
      cells,
      ...(Object.keys(cites).length ? { cites } : {}),
    };
  });
  if (errors.length) return { ok: false, message: fail(errors, ev) };
  return { ok: true, placement: { kind, title, content: { columns, rows }, sources } };
}

export async function placeOnCanvas(
  args: Record<string, unknown>,
  ev: EvidenceStore,
  place: PlaceOnCanvas | undefined,
  /** The app says the canvas is closed (H3 follow-up): the block still lands; Moe hears that it's there when opened. */
  closed = false,
  /** The pictures of this chat an image block may show (H5). */
  pictures?: ChatPictures
): Promise<{
  text: string;
  placed?: { kind: string; title?: string; blockId: string; imageId?: string; page?: PageWord };
}> {
  if (!place)
    return {
      text: "The canvas is not available here, so nothing was placed. Give the content in your answer instead.",
    };
  const built = buildPlacement(args, ev, pictures);
  if (!built.ok) return { text: built.message };
  const near = asString(args.near).trim().toUpperCase();
  const res = await place(near ? { ...built.placement, near } : built.placement);
  if (!res.ok) return { text: `Nothing was placed on the canvas: ${res.message}` };
  const { kind, title } = built.placement;
  const what = `Placed ${kind === "image" ? "an" : "a"} ${kind} block${title ? ` "${title}"` : ""} on the canvas${res.ref ? ` as ${res.ref}` : ""}.${res.note ? ` ${res.note}` : ""} ${MESSAGES().receipt}${closed ? ` ${MESSAGES().closed}` : ""}`;
  const imageId = kind === "image" ? asString(built.placement.content.imageId) : "";
  return {
    text: pageSaidText(what, res.page),
    placed: {
      kind,
      title,
      blockId: res.blockId,
      ...(imageId ? { imageId } : {}),
      ...(res.page ? { page: res.page } : {}),
    },
  };
}

const ACTIONS = ["edit", "move", "remove"] as const;

/**
 * change_on_canvas: checks the request's shape (an edit's content as a placement of the block's own kind, with its
 * citations resolved) and hands it to the shell, which holds the ownership rule, the "changed since you read it" check
 * and the write.
 */
export async function changeOnCanvas(
  args: Record<string, unknown>,
  ev: EvidenceStore,
  board: CanvasBoard | undefined
): Promise<{
  text: string;
  changed?: { kind: string; title?: string; action: string; blockId?: string; page?: PageWord };
}> {
  if (!board) return { text: "The canvas is not available here, so nothing was changed." };
  const ref = asString(args.block).trim().toUpperCase();
  const action = asString(args.action) as CanvasChange["action"];
  if (!ACTIONS.includes(action)) return { text: MESSAGES().bad_action };
  const kind = board.typeOf(ref);
  if (!kind) return { text: canvasMessages.noBlock(ref || "(none)") };
  let change: CanvasChange;
  if (action === "remove") change = { action, ref };
  else if (action === "move") {
    const near = asString(args.near).trim().toUpperCase();
    if (!near) return { text: MESSAGES().no_near };
    if (!board.typeOf(near)) return { text: canvasMessages.noBlock(near) };
    change = { action, ref, near };
  } else {
    if (kind === "chart") return { text: fill(MESSAGES().chart_not_editable, { ref }) };
    if (!(KINDS as readonly string[]).includes(kind))
      return { text: fill(MESSAGES().not_editable, { ref, kind }) };
    const built = buildPlacement({ ...args, kind }, ev);
    if (!built.ok)
      return {
        text: built.message
          .replace("Nothing was placed on", "Nothing was changed on")
          .replace("Nothing was placed:", "Nothing was changed:")
          .replace("call place_on_canvas again", "call change_on_canvas again"),
      };
    change = { action, ref, placement: built.placement };
  }
  const res = await board.change(change);
  if (!res.ok) return { text: res.message };
  return {
    text: pageSaidText(res.text, res.page),
    changed: {
      kind: res.kind,
      title: res.title,
      action: res.action,
      ...(res.blockId ? { blockId: res.blockId } : {}),
      ...(res.page ? { page: res.page } : {}),
    },
  };
}
