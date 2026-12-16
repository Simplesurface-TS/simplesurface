/**
 * Moe's situational record (H3, 29 Oct; audit "Proposed redesign of P1"): one structure, built by code once per turn
 * and refreshed before the fallback and the correction, that every prompt's facts come from. It is the only place a
 * turn reads the canvas, the briefing's inputs and the tool list; run.ts and the chat shell are handed it.
 *
 * The Bench owns the words around the facts: prompt:agent.MOE_REACH is a template whose `{{tools}}`, `{{absent}}` and
 * `{{cannot}}` code fills, one line each, from keys (prompt:reach.TOOL.<tool>, prompt:reach.ABSENT,
 * prompt:reach.NOTES, prompt:agent.CANNOT). Tool names and briefing labels are filled in by code, never written in a
 * key (the content contract's no_code_facts check refuses a key that spells one out).
 */
import {
  PARITY_CANNOT,
  REACH_TOOL_PLACEHOLDERS,
  reachToolKey,
  type AbsentReason,
  type CanvasBlock,
  type LedgerEntry,
  type LedgerPass,
  type ParityRow,
} from "@simplesurface/shared";
import { defineTable, defineText, fill } from "../moe-content/store.js";
import { HELP_TOOL, helpIndex, helpPagesFor } from "./help.js";
import type { Depth } from "./agent.js";
import {
  BRIEFING_HEADERS,
  type BriefingFile,
  type BriefingFileJob,
  type BriefingImage,
  type BriefingInput,
  type BriefingOpenOffer,
  type ReportFacts,
} from "./briefing.js";
import { canvasIsOpen, type CanvasBoard } from "./canvas.js";
import type { TurnLedger } from "./ledger.js";
import type { ModelKey, Tier } from "./models.js";
import type { ToolName } from "./tools.js";
import { roomExtensions } from "./room.js";

/* ───────────────────────── the record ───────────────────────── */

/**
 * Parts later packages add (K8: people, authors, leases). Declared here so they extend the record by declaration
 * merging, without touching the builder.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface MoeSituationExtensions {}

export type MoeSituation = {
  self: { agent: string; tier: Tier; model: ModelKey; depth: Depth };
  workspace: { id: string; chatAnswers: number };
  screen: {
    /** canvas.ts canvasIsOpen: the app saying nothing (an older client, the bench runner) is closed. */
    canvasOpen: boolean;
    docPanelOpen: boolean;
    activeDocumentId: string | null;
    openTabs: number;
    selection: { canvasBlocks: readonly string[]; passages: number };
  };
  inventory: {
    files: readonly BriefingFile[];
    simpledoc: ReportFacts | null;
    filesMade: readonly BriefingFileJob[];
    openOffers: readonly BriefingOpenOffer[];
    /** The canvas, read once: its blocks, and the board Moe reads (THE CANVAS; "" when it is empty). */
    canvas: { blocks: readonly CanvasBlock[]; board: string };
    images: readonly BriefingImage[];
  };
  reach: Reach;
  /** H2 fills it (earlier turns' ledgers). */
  history?: undefined;
  turn: { ledger: readonly LedgerEntry[]; pass: LedgerPass };
  /** The run sets them when it has clamped its budget (run.ts). */
  limits: {
    rounds: number;
    searches: number;
    reads: number;
    minutes: number;
    roundsLeft: number;
  } | null;
  extensions?: Partial<MoeSituationExtensions>;
};

export type Reach = {
  /** Offered this turn, in the agent's order. */
  offered: ToolName[];
  /**
   * The help pages the turn's question is about, most likely first (docs system, 23 Nov: help.ts helpPagesFor): the
   * read_help line lists them in full and names the rest. Absent when the turn has no question or no read_help.
   */
  help?: readonly string[];
  absent: { tool: ToolName; why: AbsentReason }[];
  /** What Moe can't do (shared parity.ts). */
  cannot: readonly ParityRow[];
};

/* ───────────────────────── reach ───────────────────────── */

export type ReachInput = {
  /** The agent's tools, in its order. */
  tools: readonly ToolName[];
  /** The turn has the tool's shell (the chat route supplies one per tool it can run). */
  has: (tool: ToolName) => boolean;
  /** Drawing is switched on (setting:image.enabled). */
  imageOn?: boolean;
  /** The analyst's question this turn: which help pages it is about (Reach.help). */
  ask?: string;
};

/**
 * The canvas tools are offered on every chat turn, whether the canvas is open or closed (C2, C5): a block placed
 * while it is closed is there when the analyst opens it, so Moe never says it has no canvas tool. A run with no canvas
 * shell (a workflow helper, a slide review) simply has no canvas: they are left out, not named absent. `no_canvas`
 * stays a reason (prompt:reach.ABSENT) for a later use; nothing sets it today.
 */
const CANVAS_TOOLS: readonly ToolName[] = ["place_on_canvas", "change_on_canvas"];

/** Why a tool without a shell is not offered: the reason code can name. */
function whyAbsent(tool: ToolName): AbsentReason {
  if (tool === "generate_image") return "setting_off";
  return "no_editor";
}

/** What the turn offers, what it doesn't and why, and what Moe can't do. */
export function reachOf(input: ReachInput): Reach {
  const offered: ToolName[] = [];
  const absent: Reach["absent"] = [];
  for (const tool of input.tools) {
    if (CANVAS_TOOLS.includes(tool) && !input.has(tool)) continue;
    // A simplesheet's tool with its switch off (setting:sheets.simplesheets) is not there at all, not named absent.
    if (tool === "edit_simplesheet" && !input.has(tool)) continue;
    if (tool === "generate_image" && input.imageOn === false)
      absent.push({ tool, why: "setting_off" });
    else if (input.has(tool)) offered.push(tool);
    else absent.push({ tool, why: whyAbsent(tool) });
  }
  // The help pages the question is about, picked by code (help.ts helpPagesFor), only when read_help is offered.
  const help =
    input.ask !== undefined && offered.includes(HELP_TOOL) ? helpPagesFor(input.ask) : undefined;
  return { offered, absent, cannot: PARITY_CANNOT, ...(help ? { help } : {}) };
}

/* ───────────────────────── the words ───────────────────────── */

/**
 * Each tool's line in `{{tools}}`, after its name (code writes "- <tool>: "). The lines MOE_REACH held before H3, split
 * per tool, same words; the canvas line is C5's (proposed-defaults A1) without "on every turn" (a closed canvas withholds it)
 * and without the change clause (change_on_canvas has its own line); the others are new. make_file's line says only
 * that it is offered (C4a): what it makes and needs is its own description's (prompt:make-file.SPEC), in one place.
 */
export const REACH_TOOL_WORDS: Readonly<Record<keyof typeof REACH_TOOL_PLACEHOLDERS, string>> = {
  search:
    "the web, for what the workspace, its saved sources and the sources you read earlier don't say.",
  read: 'any file in the workspace, on any turn. Pass its document:// address from {{files}} in the briefing; a saved source by its saved:// address from {{saved_sources}}. Before you search the web, check {{saved_sources}}: read any saved source that may answer and use it when it does, saying so in one short line at the start of your answer ("From your saved sources: …"). When the analyst asks about the simpledoc or one of their files, read it first and answer from it, citing the part the fact comes from; search the web only for what it does not say.',
  calculate: "every figure you work out (growth, share, a sum, a conversion), cited by its id.",
  place_on_canvas:
    "the workspace canvas, whether or not it holds blocks. Put a table, note or chart of a table there when the analyst asks, or when they are working on the board, and a picture drawn in this chat, by its id.",
  change_on_canvas:
    "edit, move or remove a block on the canvas by its id on the board: yours freely, the analyst's when they ask about it.",
  make_file: "offered this turn.",
  put_in_report:
    'when the analyst presses Add to simpledoc or asks in their own words ("put this in the simpledoc", "add that to part 3", "keep this"), or asks for a DOCX, which is made from the simpledoc. Name the answer that holds it, or write what they asked for into content (a contents list becomes the simpledoc\'s parts).',
  edit_simpledoc:
    "when the analyst asks to change what the simpledoc already holds (tighten part 2, rewrite this, delete the paragraph about churn, move the conclusion up), or selected text in it. Look at the part, then change only the blocks the ask names. New material from the chat still goes in with {{put_in_report}}.",
  generate_image: "a picture, when the analyst asks for one; when to draw is in its description.",
  edit_file: "paragraphs of a DOCX the analyst quoted, or one you read this turn.",
  rename_file:
    "a file's name, now, in the analyst's exact words, when they ask to name or rename it (a deck's cover takes it too).",
  edit_simplesheet:
    "a simplesheet in the workspace's files (a model you built): look at its cells with their computed values, explain a cell and its sources, check its Ties; change cells, rows or an input's source when the analyst asks.",
  read_help:
    "our own help pages, by name. Questions about how Simplesurface works (sharing and roles, what things cost, downloads, settings, the canvas, simpledocs) are answered from these pages, not from the web or a guess: read the page, answer from it, and link it as [its title](/help/<name>) so the analyst can open it. If no page covers it, say so. The pages:\n{{help_pages}}",
};
const toolWords = Object.fromEntries(
  Object.entries(REACH_TOOL_WORDS).map(([tool, def]) => [tool, defineText(reachToolKey(tool), def)])
) as Record<string, () => string>;

/** A tool not offered this turn, by why. `{{tool}}` is its name. */
export const ABSENT_WORDS: Record<AbsentReason, string> = {
  setting_off:
    "{{tool}}: switched off for now. If the analyst asks for what it does, say it's switched off, in one line; never that you have no such tool.",
  no_canvas:
    "{{tool}}: the canvas is closed. You can use it once the analyst opens the canvas or asks for something on it: say so in one line, never that the tool doesn't exist.",
  no_editor: "{{tool}}: there is nothing open here for it this turn.",
  budget: "{{tool}}: this chat is at its budget for it.",
};
const absentWords = defineTable("prompt:reach.ABSENT", ABSENT_WORDS);

/** The two lines after the tools (MOE_REACH's last two before H3, same words; the names are code's). */
export const NOTES_WORDS = {
  report_block:
    "The {{report}} block of the briefing is the simpledoc as it is now. When an earlier message of this chat says otherwise (started, filed, ready to share, or taken back out), the briefing is right: say what it says. Call it the simpledoc or by its title, never the report, and never tell the analyst to export or copy it; they have it beside the chat.",
  results_only:
    "A file is made only when {{files_made}} says so, and something is in the simpledoc only when {{put_in_report}} says it is.",
  reply:
    "The analyst can select words in any of your answers and press Reply to comment on them, several at a time from different answers. Their replies reach you as numbered passages, each followed by their comment, then their message. The quoted words are yours, not theirs: read the comment and the message as what they are asking.",
  receipt:
    "The app shows under your answer what you did: what you placed, changed or removed on the canvas, what went into the simpledoc, the pictures you drew. Don't restate it, don't name blocks by their ids (B1, B3), and never say the analyst did what you did. Answer the question; mention an action only when something about it needs their attention.",
};
const notesWords = defineTable("prompt:reach.NOTES", NOTES_WORDS);

/** What Moe can't do, one line per parity row (shared parity.ts), and the plain line for anything else. */
export const CANNOT_WORDS: Record<string, string> = {
  block_code: "You can't add a code block to the canvas.",
  group: "You can't group canvas blocks; never move blocks and call them grouped.",
  duplicate: "You can't duplicate a canvas block; never place a new copy and call it a duplicate.",
  lock_tags: "You can't lock, unlock or tag a canvas block.",
  arrange: "You can't align or tidy canvas blocks; you can only move one beside another.",
  edit_chart:
    "You can't change a chart on the canvas: change its table, and the analyst presses Regenerate.",
  edit_image: "You can't change an image block, its alt text included.",
  resize: "You can't resize a canvas block.",
  image_to_simpledoc: "You can't put a picture into the simpledoc.",
  edit_xlsx: "You can't change an XLSX file.",
  deck_to_simpledoc:
    "You can't make a simpledoc from a presentation; never write a presentation out into a simpledoc yourself.",
  send_share: "You cannot send or share files.",
  not_yet:
    'Anything else the app does that no tool above does: say "I can\'t do that yet", in one line, and do nothing else in its place.',
};
const cannotWords = defineTable("prompt:agent.CANNOT", CANNOT_WORDS);

/** The names a reach line may fill: tool names and briefing labels, code's. */
const NAMES: Record<string, string> = {
  files: BRIEFING_HEADERS.files,
  saved_sources: BRIEFING_HEADERS.savedSources,
  files_made: BRIEFING_HEADERS.filesMade,
  report: BRIEFING_HEADERS.report,
  put_in_report: "put_in_report",
};

/** The three lists MOE_REACH's template takes, as code renders them from the turn's reach. */
export function reachLists(reach: Reach): { tools: string; absent: string; cannot: string } {
  const notes = notesWords();
  const tools = [
    ...reach.offered.flatMap((t) => {
      const words = toolWords[t];
      return words
        ? [
            `- ${t}: ${fill(words(), t === HELP_TOOL ? { ...NAMES, help_pages: helpIndex(undefined, reach.help) } : NAMES)}`,
          ]
        : [];
    }),
    `- ${fill(notes.report_block, NAMES)}`,
    `- ${fill(notes.results_only, NAMES)}`,
    `- ${notes.receipt}`,
    `- ${notes.reply}`,
  ];
  const a = absentWords();
  const absent = reach.absent.map((x) => `- ${fill(a[x.why], { tool: x.tool })}`);
  const c = cannotWords();
  const cannot = [...reach.cannot.map((r) => c[r.id]).filter(Boolean), c.not_yet].map(
    (l) => `- ${l}`
  );
  return { tools: tools.join("\n"), absent: absent.join("\n"), cannot: cannot.join("\n") };
}

/** MOE_REACH filled from the turn's reach. A list with nothing in it takes its template line with it. */
export function renderReach(template: string, reach: Reach): string {
  const lists = reachLists(reach);
  let t = template;
  for (const [name, value] of Object.entries(lists))
    if (!value) t = t.replace(new RegExp(`^[ \\t]*\\{\\{${name}\\}\\}[ \\t]*\\n?`, "m"), "");
  return fill(t, lists).trimEnd();
}

/* ───────────────────────── picture ids stay out of answers ───────────────────────── */

/** Every picture id this chat knows: the briefing's pictures and any drawn this turn (the ledger). */
export function imageIdsOf(s: Pick<MoeSituation, "inventory" | "turn">): string[] {
  const ids = [
    ...s.inventory.images.map((i) => i.id),
    ...s.turn.ledger.flatMap((e) => (e.ids.image ? [e.ids.image] : [])),
  ];
  return [...new Set(ids.filter((id) => id.length >= 8))];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The answer with every exact picture id of this chat taken out, and the bracket around one with it ("[img-…]",
 * "[i…]": a short tag before the id goes too), with the space before it. Matching is on the ids code holds, never on
 * words.
 */
export function withoutImageIds(answer: string, ids: readonly string[]): string {
  let out = answer;
  for (const id of ids) {
    if (!out.includes(id)) continue;
    const e = escapeRe(id);
    out = out
      .replace(new RegExp(`[ \\t]*\\[[A-Za-z_-]{0,8}${e}\\]`, "g"), "")
      .replace(new RegExp(`[ \\t]*\\(${e}\\)`, "g"), "")
      .replace(new RegExp(`[ \\t]*${e}`, "g"), "");
  }
  return out;
}

/* ───────────────────────── the builder ───────────────────────── */

/** What the briefing gather returns: at least its input and its text (the chat route adds what it needs). */
export type GatheredBriefing = { input: BriefingInput; text: string };

export type SituationSources<B extends GatheredBriefing> = {
  workspaceId: string;
  facts: {
    canvasOpen: boolean;
    docPanelOpen: boolean;
    activeDocumentId: string | null;
    openTabs: readonly unknown[];
  } | null;
  selection: { canvasBlocks: readonly string[]; passages: number };
  /** The analyst's question this turn (which help pages the read_help line lists in full). */
  ask?: string;
  /** The canvas as saved now; null when it cannot be read. */
  readCanvas: () => Promise<CanvasBlock[] | null>;
  /** The briefing, given the turn's one canvas read; null when it could not be built. */
  readBriefing: (canvas: Promise<CanvasBlock[] | null>) => Promise<B | null>;
};

/** How the turn may act, known once the shells exist: the reach input, and the board Moe reads. */
export type SituationTools = ReachInput & {
  board?: Pick<CanvasBoard, "text">;
  /** The turn's ledger, shared by every run of the turn. */
  ledger: TurnLedger;
};

export type SituationBuilder<B extends GatheredBriefing> = {
  /** The turn's one canvas read (the canvas tools start from it). */
  canvas: () => Promise<CanvasBlock[] | null>;
  /** The briefing as gathered (the ack and the voice read it before the record is complete). */
  briefing: () => Promise<B | null>;
  /** The record, once the turn knows its tools. */
  build: (self: MoeSituation["self"], tools: SituationTools) => Promise<MoeSituation>;
  /**
   * Reads the canvas and the briefing again and rebuilds the record (before the fallback and the correction), so they
   * see what the turn has done since it started. The run's pass and model are stamped on it.
   */
  refresh: (self?: Partial<MoeSituation["self"]>, pass?: LedgerPass) => Promise<MoeSituation>;
  /** The record as last built, or null before build. */
  current: () => MoeSituation | null;
};

export function situationBuilder<B extends GatheredBriefing>(
  src: SituationSources<B>
): SituationBuilder<B> {
  let canvas: Promise<CanvasBlock[] | null>;
  let briefing: Promise<B | null>;
  const read = () => {
    canvas = src.readCanvas().catch(() => null);
    briefing = src.readBriefing(canvas).catch(() => null);
  };
  read();
  let tools: SituationTools | null = null;
  let self: MoeSituation["self"] | null = null;
  let current: MoeSituation | null = null;

  const assemble = async (pass: LedgerPass): Promise<MoeSituation> => {
    const [blocks, b] = await Promise.all([canvas, briefing]);
    const input = b?.input;
    const f = src.facts;
    const situation: MoeSituation = {
      self: self!,
      workspace: { id: src.workspaceId, chatAnswers: input?.thread.answers ?? 0 },
      screen: {
        canvasOpen: canvasIsOpen(f),
        docPanelOpen: f?.docPanelOpen ?? false,
        activeDocumentId: f?.activeDocumentId ?? null,
        openTabs: f?.openTabs.length ?? 0,
        selection: src.selection,
      },
      inventory: {
        files: input?.files ?? [],
        simpledoc: input?.report ?? null,
        filesMade: input?.filesMade ?? [],
        openOffers: input?.openOffers ?? [],
        canvas: { blocks: blocks ?? [], board: tools?.board?.text() ?? "" },
        images: input?.images ?? [],
      },
      reach: reachOf({
        tools: tools!.tools,
        has: tools!.has,
        ...(tools!.imageOn !== undefined ? { imageOn: tools!.imageOn } : {}),
        ...(src.ask !== undefined ? { ask: src.ask } : {}),
      }),
      turn: { ledger: tools!.ledger.entries, pass },
      limits: current?.limits ?? null,
      // K8: the room, only in a workspace of two or more (the briefing has it then); otherwise no key at all.
      ...(input?.room ? { extensions: roomExtensions(input.room, blocks ?? []) } : {}),
    };
    current = situation;
    return situation;
  };

  return {
    canvas: () => canvas,
    briefing: () => briefing,
    build: (s, t) => {
      self = s;
      tools = t;
      return assemble("first");
    },
    refresh: (s, pass) => {
      if (!self || !tools) throw new Error("situation: refresh before build");
      self = { ...self, ...s };
      read();
      return assemble(pass ?? current?.turn.pass ?? "first");
    },
    current: () => current,
  };
}
