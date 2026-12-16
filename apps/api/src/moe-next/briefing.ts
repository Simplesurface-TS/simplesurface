/**
 * The briefing (LEAD-CONTRACT.md §1): what the workspace tells Moe each turn. Six labelled blocks — FILES, REPORT,
 * PLAN, ATTENTION, CANVAS, THREAD — in plain text, about 700 tokens, never more than 1,200. Pure: the route
 * (routes/moe/briefing.ts) gathers the facts from the database and the run request; this module formats them.
 *
 * File names, titles and report text are the analyst's material, never instructions. The block says so, and every
 * name is flattened to one quoted line, so a file named like an instruction cannot add lines of its own.
 */
import {
  FILING_ATTR,
  layoutOf,
  wordCount,
  type DocMap,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { OUTLINE_SIGN_OFF, type AddedPages, type NudgeRecord } from "@simplesurface/shared";
import { placeholderSids, whereOf } from "./update/outline.js";
import { documentUrl, jobUrl, offerUrl, savedUrl } from "./evidence.js";
import { plainText } from "./check-claims.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import type { BriefingRoom } from "./room.js";
import { provenanceText, type InputProvenance } from "../sheets/sourcing.js";

export const BRIEFING_TOKEN_CAP = 1_200;
/** The same rough count the rest of the engine uses (update/engine.ts estimateTokens). */
const CHARS_PER_TOKEN = 4;
const briefingTokenCap = defineNumber("setting:briefing.token_cap", BRIEFING_TOKEN_CAP);
/** The cap in characters, read once per briefing (content/quickwins: setting:briefing.token_cap). */
const briefingCharCap = (): number => briefingTokenCap() * CHARS_PER_TOKEN;
export const briefingTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/* ───────────────────────── the report, as facts ───────────────────────── */

export type ReportPart = {
  sid: string;
  /** "3 · Suppliers", as the analyst reads it. */
  where: string;
  /** Words in the part and its subsections; a "To come" placeholder counts as none. */
  words: number;
  empty: boolean;
  cites: number;
  tables: number;
  /** The analyst changed a section of this part since Moe wrote it. */
  edited: boolean;
  /** Blocks Moe filed here that are still marked as new. */
  unseen: number;
};

export type ReportFacts = {
  documentId: string;
  title: string;
  /** The line under the title (the aim the plan was drafted from), else null. */
  aim: string | null;
  parts: ReportPart[];
  /** The whole report's words, counted as the editor's foot counts them (simpledoc `wordCount`). */
  words: number;
  tables: number;
  unseen: number;
};

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

const textOf = (n: JNode): string =>
  typeof n.text === "string" ? n.text : (n.content ?? []).map(textOf).join("");

/** The report's parts (top-level numbered sections, Sources left out) with what each holds. */
export function reportFacts(
  documentId: string,
  doc: { json: SimpleDocJSON; map: DocMap; analystEdited: readonly string[]; title?: string | null }
): ReportFacts {
  const blocks = ((doc.json as { content?: JNode[] }).content ?? []) as JNode[];
  const layout = layoutOf(blocks as never);
  const bySid = new Map(doc.map.sections.map((s) => [s.sid, s]));
  const placeholders = placeholderSids(doc.json);
  const edited = new Set(doc.analystEdited);
  const spans = layout.sections.filter((s) => !s.isTitle && !s.isSources && s.sid);
  const top = spans.length ? Math.min(...spans.map((s) => s.level)) : 2;

  const parts: ReportPart[] = spans
    .filter((s) => s.level === top)
    .map((span) => {
      const inside = spans.filter((s) => s.start >= span.start && s.start < span.subtreeEnd);
      const sections = inside.flatMap((s) => (bySid.has(s.sid) ? [bySid.get(s.sid)!] : []));
      const words = sections.reduce((n, s) => n + (placeholders.has(s.sid) ? 0 : s.words), 0);
      const cites = new Set(sections.flatMap((s) => s.citations)).size;
      const tables = sections.reduce((n, s) => n + s.tables.length, 0);
      let unseen = 0;
      for (let i = span.start + 1; i < span.subtreeEnd; i++)
        if (blocks[i]?.attrs?.[FILING_ATTR]) unseen++;
      const head = bySid.get(span.sid);
      return {
        sid: span.sid,
        where: head ? whereOf(head) : textOf(blocks[span.start]!).trim(),
        words,
        empty: words === 0,
        cites,
        tables,
        edited: inside.some((s) => edited.has(s.sid)),
        unseen,
      };
    });

  // The aim is the first line of the head: under a title heading, or above the first part (a report started from an
  // aim has no title heading; its title is the document's name).
  const title = layout.sections.find((s) => s.isTitle);
  const head = title
    ? blocks.slice(title.start + 1, title.ownEnd)
    : blocks.slice(0, layout.preambleEnd);
  const aimBlock = head.find((b) => textOf(b).trim());
  return {
    documentId,
    title: doc.map.title ?? doc.title ?? "Untitled",
    aim: aimBlock ? textOf(aimBlock).replace(/\s+/g, " ").trim() : null,
    parts,
    words: wordCount(doc.json),
    tables: parts.reduce((n, p) => n + p.tables, 0),
    unseen: parts.reduce((n, p) => n + p.unseen, 0),
  };
}

/**
 * An empty report counts as no report (Joshua, 15 Oct): no words in its body as the editor counts them (simpledoc
 * `wordCount`: Sources aside; the title is the document's name, never body). Undo of every filing that wrote into a
 * report leaves it so. The document and the thread's documentId stay: the next filing writes into the same report.
 */
export const reportIsEmpty = (doc: { words: number }): boolean => doc.words === 0;

/** "k of n parts have material". */
export const partsWithMaterial = (r: ReportFacts): number => r.parts.filter((p) => !p.empty).length;

/* ───────────────────────── the input ───────────────────────── */

/**
 * The briefing's block labels: code, never Bench words (H3). A key that needs one names it by a placeholder
 * (prompt:reach.NOTES {{report}}, prompt:reach.TOOL.read {{files}}); the content contract refuses a key whose text
 * spells one out (moe-content/contract.ts no_code_facts).
 */
export const BRIEFING_HEADERS = {
  briefing: "WORKSPACE BRIEFING",
  files: "FILES",
  /** The workspace's saved sources (the Sources panel's Saved list), each with its saved:// address for read. */
  savedSources: "SAVED SOURCES",
  filesMade: "FILES MADE IN THIS CHAT",
  openOffer: "OPEN FILE OFFER",
  report: "REPORT",
  plan: "PLAN",
  attention: "ATTENTION",
  canvas: "CANVAS",
  board: "THE CANVAS",
  thread: "THREAD",
  images: "IMAGES",
  /** K8: the people in a workspace of two or more, and what is checked out. */
  room: "ROOM",
} as const;

/** A picture Moe drew in this chat, as the briefing names it (H3): its id is how Moe points to it. */
export type BriefingImage = {
  id: string;
  alt: string;
  /** On the canvas now (an image block holds it), else where the drawing put it. */
  onCanvas: boolean;
  /** The answer it was drawn in, counting from 1. */
  turn: number;
};

export type BriefingFile = {
  documentId: string;
  name: string;
  /** documents.format: docx, xlsx, pptx, pdf, image, simpledoc, other… */
  format: string;
  addedAt: Date | string;
  /** Moe read it in this chat (it is a `document://` source of the session). */
  readByMoe: boolean;
};

/** A source the analyst saved to the workspace (workspace_sources with saved_at), as the briefing lists it. */
export type BriefingSavedSource = {
  /** workspace_sources.id: its line carries `saved://<id>`, the address the read tool takes. */
  id: string;
  title: string;
  /** The publisher's host ("statista.com"); empty when it has none. */
  site: string;
  savedAt: Date | string;
};

export type BriefingAttention = {
  /** The document in the editor now, if any. */
  activeDocumentId: string | null;
  docPanelOpen: boolean;
  /** Open tabs, most recently active first. */
  openTabs: { documentId: string; lastActiveAt: string }[];
  /** Tabs open at the previous question; null when the app sent nothing then. */
  previousOpenTabIds: string[] | null;
};

/** A file job of this chat, as code wrote it from the job's row (never a model). */
export type BriefingFileJob = {
  /** The job's id: its line carries `job://<id>`. */
  id: string;
  /** The file it made (file_jobs.result_document_id), once there is one: its line carries `document://<id>`. */
  fileId?: string | null;
  /** "Excel", "slides", "Word file" */
  kind: string;
  /** The file's format, typed ("xlsx", "pptx", "docx"): what the answer check reads, never the kind word. */
  format?: string;
  title: string;
  status: "running" | "done" | "failed" | "stopped";
  /** What happened, in plain words: "made; …" from the stored outcome (file-maker/outcome.ts briefingLine), else the
   *  status with the job's units or ended note. */
  line: string;
  /** What the design check found on a deck ("Design check: …"), after the line and never cut; absent: none (C6). */
  design?: string | null;
  /**
   * A made simplesheet's sourcing, per figure, as the file labels it (sheets/sourcing.ts): said after the line and never
   * cut with it, its lists stepping down with the level (`sourcingItems`); absent on any other file.
   */
  sourcing?: InputProvenance | null;
};

/** A file offer of this chat that is shown and not started. */
export type BriefingOpenOffer = {
  /** The offer's id: its line carries `offer://<id>`. */
  id: string;
  kind: string;
  /** The card's format (xlsx, pptx, docx): the answer check's typed fact for it (turn-facts.ts). */
  format?: string;
  title: string;
  /** A change card's deck (its `edit.fileId`): its line carries `document://<id>`. */
  fileId?: string | null;
  /** What the card holds, as code read it from the offer's row (C2). Absent: the line alone. */
  card?: BriefingCard;
};

/** One open card's contents: a new deck's rows, or a change card's changes, and what holds Make back. */
export type BriefingCard = {
  /**
   * A new deck: its rows after the cover, in order, each with why it waits (the card's flag), if it does, and whether
   * the analyst wrote its title themselves (`typed`, 28 Nov).
   */
  rows?: { title: string; flag?: string | null; typed?: true }[];
  /**
   * Walk 5 Dec: the pages a new deck's maker adds (a long deck's section openers and summary, deck-split.ts addedPages):
   * the deck's count with them, what they are, their pages, and each row's page. Absent: none, the rows are slides 2 on.
   */
  added?: AddedPages;
  /** 28 Nov: a new deck's reader as the card shows it, and whether the analyst set it (then it stays). */
  reader?: { who: string; theirs?: true };
  /** 28 Nov: the one sentence, when the analyst wrote it (then it stays). */
  thesisTheirs?: string;
  /**
   * A change to a deck made here: each change, slide 1 being the cover. A new slide, or a change, read from what it
   * names (C3b; a change since 4 Nov) has its From label (`from`) and, when it waits, why (`flag`), as an outline row.
   */
  changes?: {
    kind: "change" | "add" | "remove" | "move";
    slide: number;
    /** A move (3.5.12): the slide's number once moved. */
    to?: number;
    words: string;
    from?: string | null;
    flag?: string | null;
  }[];
  /** A change card's new title for the deck. */
  newTitle?: string | null;
  /** Why Make is held back (a low balance), in the card's words. */
  blocked?: string | null;
  /** A deck of 40 or more: the cap the analyst signs off (USD, margin in) and the count it is for. */
  signOff?: { capUsd: number; slides: number } | null;
  /** A new deck's card the analyst changed (S6): its rows are as they left them. */
  edited?: boolean;
  /**
   * A new deck's first outline, before any research (S6, FileOffer.firstOutline): the analyst signs it off, and the
   * turn that researches it offers the card again (28 Nov, live walk C4).
   */
  first?: true;
};

/** An answer of this chat as THREAD lists it: its number (update/material.ts answerNumbers) and a short label. */
export type BriefingAnswer = {
  n: number;
  /** The answer's first heading, else the question it answered, else empty. */
  label: string;
};

export type BriefingInput = {
  /** Newest first. */
  files: BriefingFile[];
  /**
   * The workspace's saved sources, newest saved first (at most a few more than a level lists, so the block can say how
   * many it left out). Absent: no block (a caller that does not read them); empty: the block says there are none.
   */
  savedSources?: BriefingSavedSource[];
  /** This chat's file offers the analyst has not started (newest first, at most a few). Absent: none. */
  openOffers?: BriefingOpenOffer[];
  /** This chat's file jobs, newest first (at most a few). Absent: none. */
  filesMade?: BriefingFileJob[];
  report: ReportFacts | null;
  /** The report is the document open beside the chat (the chat has no report of its own yet; it becomes the chat's
   *  report when something is added to it). */
  reportIsOpenDoc?: boolean;
  /**
   * The simpledocs this chat filed into before it started the one it files into now (put_in_report "new", 11 Nov),
   * newest first, at most EARLIER_REPORTS_SHOWN: named by title so Moe tells them apart. Absent or empty: none.
   */
  earlierReports?: { documentId: string; title: string }[];
  /** Filings into the report the analyst has since taken back out (Undo); 0 or absent: none. */
  takenBack?: number;
  /** The part the newest filing added to ("2 · Suppliers"), else null. */
  lastAddedTo: string | null;
  /** When the newest filing wrote to the report (ISO), else null. */
  lastFiledAt: string | null;
  /** Null when the app sent no workspace facts (an older client). */
  attention: BriefingAttention | null;
  /** `open` is null when the app did not say. */
  /** open: canvas.ts canvasIsOpen (the app saying nothing is closed). */
  canvas: { open: boolean; blockCount: number; titles: string[] };
  /** Pictures drawn in this chat, oldest first (H3). Absent or empty: none, and no block. */
  images?: BriefingImage[];
  /** K8: the people and the check-outs, in a workspace of two or more with collaboration on. Absent: no block. */
  room?: BriefingRoom;
  thread: {
    exploring: boolean;
    /** How many answers the chat holds: `answerList.length` when the list is given. */
    answers: number;
    /** Every answer of the chat, oldest first, as the history numbers them (C1). Absent: the count alone. */
    answerList?: BriefingAnswer[];
    nudges: NudgeRecord[];
    /** The question Moe is waiting on (a figure clash, a detour), else null. */
    questionPending: string | null;
  };
};

/* ───────────────────────── formatting ───────────────────────── */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: Date | string): string => {
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? "" : `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
};

const KIND: Record<string, string> = {
  docx: "DOCX",
  xlsx: "XLSX",
  pptx: "PPTX",
  pdf: "PDF",
  image: "image",
  simpledoc: "simpledoc",
  // simpleslides (slice 1): how Moe's briefing names a deck made as HTML pages (prompt:briefing.KIND_WORDS).
  simpleslides: "slide deck",
};

// --- content/quickwins: one list of the briefing's kind words, one name for the button that starts a file ---

/** routes/moe/briefing.ts's words for a file job's or an offer's kind (they call a pptx "Slides"). */
export const JOB_KIND: Record<string, string> = {
  xlsx: "XLSX",
  pptx: "Slides",
  docx: "DOCX file",
};
/**
 * The briefing's word for each kind of file, as one editable list. Today the two places disagree (a pptx is "Slides"
 * for a file job or offer, "PowerPoint" for a workspace file), so each keeps its own entries: `jobs.<format>` and
 * `files.<format>`, with `.other` the word for a format the list lacks.
 */
const kindWords = defineTable("prompt:briefing.KIND_WORDS", {
  ...Object.fromEntries(Object.entries(KIND).map(([f, w]) => [`files.${f}`, w])),
  "files.other": "file",
  ...Object.fromEntries(Object.entries(JOB_KIND).map(([f, w]) => [`jobs.${f}`, w])),
  "jobs.other": "File",
} as Record<string, string>);
/**
 * The briefing's word for a spreadsheet job that built a simplesheet (prompt:briefing.SIMPLESHEET_KIND), so Moe tells
 * the model it built from an older workbook on the same subject (walk 18 Nov).
 */
export const simplesheetKind = defineText("prompt:briefing.SIMPLESHEET_KIND", "Simplesheet");
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** The kind word for `format` where the briefing lists `group` (workspace files, or file jobs and offers). */
export function kindWord(group: "files" | "jobs", format: string): string {
  const words = kindWords();
  const k = `${group}.${format}`;
  return own(words, k) && format !== "other" ? words[k]! : words[`${group}.other`]!;
}
const kindOf = (format: string): string => kindWord("files", format);

/**
 * The button that starts a file, by the card's kind, as the analyst sees it on the card: a new file's button is web
 * file-words.ts `make`, a change card's is change-offer.tsx's (edit walk, 4 Nov: Moe said "Make slides" for a change
 * card whose button reads "Change slides"). There is no button called Start. `any`: a card of no known kind.
 */
export const BUTTON_NAME = {
  pptx: 'the "Make slides" button',
  docx: 'the "Make the DOCX file" button',
  xlsx: 'the "Make the spreadsheet" button',
  change_slides: 'the "Change slides" button',
  change_deck: 'the "Change the deck" button',
  change_title: 'the "Change the title" button',
  any: 'the "Make …" button',
};
const buttonName = defineTable("copy:files.BUTTON_NAME", BUTTON_NAME);

/**
 * A card's button, named as its card labels it. `changes`: a change card's changes by kind (empty: a new title only),
 * null for a new file's card. A change card whose changes are all "change" reads "Change slides" ("Change the title"
 * with none); one that adds or removes a slide reads "Change the deck" (change-offer.tsx).
 */
export function buttonOf(
  format: string | null | undefined,
  changes: readonly string[] | null
): string {
  const t = buttonName();
  if (changes)
    return changes.every((k) => k === "change")
      ? changes.length
        ? t.change_slides
        : t.change_title
      : t.change_deck;
  return format === "pptx" || format === "docx" || format === "xlsx" ? t[format] : t.any;
}

/** A change card for a deck made here (its deck, its changes or its new title), not a new file's card. */
function isChangeCard(o: BriefingOpenOffer): boolean {
  return !!(o.fileId || o.card?.changes?.length || o.card?.newTitle);
}

/** An open card's button, as its card labels it. */
function openCardButton(o: BriefingOpenOffer): string {
  return buttonOf(o.format, isChangeCard(o) ? (o.card?.changes ?? []).map((c) => c.kind) : null);
}

/** One quoted line: no line breaks or control characters, no double quotes, at most 80 characters. */
export function quoted(name: string, max = 80): string {
  const flat = Array.from(name, (c) => {
    const code = c.charCodeAt(0);
    return code < 32 || code === 0x7f || code === 0x2028 || code === 0x2029 ? " " : c;
  })
    .join("")
    .replace(/"/g, "'");
  const one = flat.replace(/\s+/g, " ").trim() || "Untitled";
  return `"${one.length > max ? `${one.slice(0, max - 1)}…` : one}"`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How much each level keeps; the briefing steps down until it fits the cap. */
type Level = {
  files: number;
  /** SAVED SOURCES lines. Code. */
  saved: number;
  canvasTitles: number;
  tabs: number;
  partDetail: boolean;
  nudges: number;
  /** THREAD's answer list: the newest this many answers by number and label (0 = the count only). Code (C1). */
  threadAnswers: number;
  /**
   * An open card's contents (C2): every row (up to `cardRows`) with ✓ or ✗ and why, the waiting rows only, or the counts
   * with the waiting slides' numbers. The whole card is always one `read offer://…` away. Code.
   */
  card: "rows" | "flagged" | "counts";
  /** The most rows (or changes) a card shows, at "rows" and "flagged". */
  cardRows: number;
  /** A FILES MADE line at most, in characters: the setting at level 1, then code's step down (C2). */
  madeLine: number;
  /**
   * A made simplesheet's sourcing: the figures named per list (0: the counts and how to speak of them, with where to read
   * each label), and the longest one named figure runs. Never cut with the line. Code.
   */
  sourcingItems: number;
  sourcingChars: number;
};
const LEVELS: Level[] = [
  {
    files: 20,
    saved: 15,
    canvasTitles: 8,
    tabs: 25,
    partDetail: true,
    nudges: 6,
    threadAnswers: 12,
    card: "rows",
    cardRows: 15,
    madeLine: Infinity,
    sourcingItems: 6,
    sourcingChars: 140,
  },
  {
    files: 10,
    saved: 8,
    canvasTitles: 3,
    tabs: 3,
    partDetail: true,
    nudges: 3,
    threadAnswers: 5,
    card: "flagged",
    cardRows: 15,
    madeLine: 300,
    sourcingItems: 3,
    sourcingChars: 90,
  },
  {
    files: 5,
    saved: 4,
    canvasTitles: 0,
    tabs: 1,
    partDetail: false,
    nudges: 1,
    threadAnswers: 0,
    card: "counts",
    cardRows: 15,
    madeLine: 160,
    sourcingItems: 0,
    sourcingChars: 0,
  },
];
/** The longest an answer's label runs in THREAD. */
const ANSWER_LABEL_CHARS = 50;

// --- content/quickwins: the briefing's sizes and words are content. Each level's counts are settings (`partDetail`
// stays code); the block labels (FILES, REPORT, PLAN…) stay code; the sentences are one table of templates, with the
// plurals still built in code and handed in as placeholders. ---
const levelGetters = LEVELS.map((l, i) => ({
  files: defineNumber(`setting:briefing.level${i + 1}_files`, l.files),
  canvasTitles: defineNumber(`setting:briefing.level${i + 1}_canvas_titles`, l.canvasTitles),
  tabs: defineNumber(`setting:briefing.level${i + 1}_tabs`, l.tabs),
  nudges: defineNumber(`setting:briefing.level${i + 1}_nudges`, l.nudges),
}));
/** The levels as the content scope has them: read once per briefing. */
const levels = (): Level[] =>
  LEVELS.map((l, i) => {
    const g = levelGetters[i]!;
    return {
      files: g.files(),
      saved: l.saved,
      canvasTitles: g.canvasTitles(),
      tabs: g.tabs(),
      partDetail: l.partDetail,
      nudges: g.nudges(),
      threadAnswers: l.threadAnswers,
      card: l.card,
      cardRows: l.cardRows,
      // The setting is level 1's length; a lower level never runs longer than it.
      madeLine: Math.min(madeLineChars(), l.madeLine),
      sourcingItems: l.sourcingItems,
      sourcingChars: l.sourcingChars,
    };
  });
/** The longest a quoted file name or title runs in the briefing (quoted's 80 for any other caller). */
const nameChars = defineNumber("setting:briefing.name_chars", 80);
/** The longest one "files made" line runs. */
const madeLineChars = defineNumber("setting:briefing.made_line_chars", 700);

const HEADER = "WORKSPACE BRIEFING. Facts from the app about the analyst's workspace right now.";
/** The briefing's sentences, by block. `{{name}}` placeholders only; read once per block. */
const BLOCK_WORDS = {
  header: HEADER,
  files_none: "None.",
  files_more: "and {{more}}",
  file_added: "added {{day}}",
  file_report: "the simpledoc",
  file_read: "read by Moe",
  file_unread: "not read yet",
  saved_none: "None.",
  saved_more: "and {{more}}",
  saved_on: "saved {{day}}",
  report_none: "None yet.",
  report_none_taken_back:
    "None yet: everything filed into it was taken back out by the analyst, so the chat has no simpledoc now. Earlier messages that say it was started or filed are out of date; say there is no simpledoc.",
  report_open_doc: "(the simpledoc open beside the chat; this chat has none of its own yet)",
  report_now:
    "This is the simpledoc as it stands now; an earlier message in this chat may describe it differently.",
  report_taken_back: "The analyst took {{filings}} back out of it.",
  report_aim: "Aim: {{aim}}",
  report_earlier:
    "Earlier simpledocs of this chat: {{titles}}. Filings no longer go there; to add to one, the analyst opens it and asks in a new chat beside it.",
  part_to_come: "To come",
  part_edited: "edited by the analyst",
  part_unseen: "{{count}} new, unseen",
  report_no_parts: "No parts yet.",
  plan_none: "No simpledoc, so no plan.",
  plan_have: "{{have}} of {{parts}} have material, {{words}}.",
  plan_first_empty: "First empty: {{part}}.",
  plan_none_empty: "No part is empty.",
  plan_last_added: "Last added to: {{part}}.",
  attention_unknown: "The app did not say what is open.",
  attention_open: "Open now: {{name}}.",
  attention_open_closed: "Open now: {{name}} (the document panel is closed).",
  attention_panel_empty: "The document panel is open with nothing in it.",
  attention_nothing_open: "No document is open.",
  attention_unnamed: "a document",
  attention_tabs: "Open tabs: {{tabs}}.",
  attention_tabs_more: "Open tabs: {{tabs}} and {{more}} more.",
  attention_opened: "Opened since the last question: {{names}}.",
  attention_report_seen:
    "The analyst has had the simpledoc open since answers were last added to it.",
  attention_report_unseen:
    "The analyst has not opened the simpledoc since answers were last added to it.",
  canvas_open: "Open",
  canvas_closed: "Closed",
  canvas_line: "{{state}} · {{blocks}}. You can place blocks on it.",
  canvas_line_titles: "{{state}} · {{blocks}}: {{titles}}.",
  thread_answers: "{{answers}} so far.",
  thread_answers_list: "{{answers}} so far: {{list}}.",
  thread_answer: "{{n}} {{label}}",
  thread_exploring: 'The analyst chose "Just exploring": no simpledoc for now.',
  thread_nudges: "Suggestions Moe made: {{nudges}}.",
  thread_nudge: "{{kind}} at answer {{at}} ({{outcome}})",
  thread_waiting: "Moe is waiting on the analyst: {{question}}.",
  cut: "(The briefing was cut to fit.)",
};
const blockWords = defineTable("prompt:briefing.BLOCKS", BLOCK_WORDS);

function filesBlock(input: BriefingInput, l: Level): string {
  const w = blockWords();
  const max = nameChars();
  const reportId = input.report?.documentId;
  const lines = input.files.slice(0, l.files).map((f) => {
    const bits = [quoted(f.name, max), kindOf(f.format)];
    const added = day(f.addedAt);
    if (added) bits.push(fill(w.file_added, { day: added }));
    if (f.documentId === reportId) bits.push(w.file_report);
    else bits.push(f.readByMoe ? w.file_read : w.file_unread);
    // Its address for the read tool: any file can be read on any turn.
    bits.push(documentUrl(f.documentId));
    return `- ${bits.join(" · ")}`;
  });
  const more = input.files.length - lines.length;
  if (more > 0) lines.push(`- ${fill(w.files_more, { more: plural(more, "more file") })}`);
  return [
    `${BRIEFING_HEADERS.files} (${input.files.length})`,
    ...(lines.length ? lines : [w.files_none]),
  ].join("\n");
}

/** The saved sources, newest saved first: title, site, the day saved, and the saved:// address the read tool takes. */
function savedBlock(input: BriefingInput, l: Level): string | null {
  const all = input.savedSources;
  if (!all) return null;
  const w = blockWords();
  const max = nameChars();
  const lines = all.slice(0, l.saved).map((s) => {
    const bits = [quoted(s.title, max)];
    if (s.site) bits.push(s.site);
    const saved = day(s.savedAt);
    if (saved) bits.push(fill(w.saved_on, { day: saved }));
    bits.push(savedUrl(s.id));
    return `- ${bits.join(" · ")}`;
  });
  const more = all.length - lines.length;
  if (more > 0) lines.push(`- ${fill(w.saved_more, { more: plural(more, "more saved source") })}`);
  return [
    `${BRIEFING_HEADERS.savedSources} (${all.length})`,
    ...(lines.length ? lines : [w.saved_none]),
  ].join("\n");
}

/** The most earlier simpledocs of the chat the REPORT block names. */
export const EARLIER_REPORTS_SHOWN = 3;

/** One line naming the chat's earlier simpledocs by title (newest first), else null. */
function earlierLine(input: BriefingInput): string | null {
  const earlier = (input.earlierReports ?? []).slice(0, EARLIER_REPORTS_SHOWN);
  if (!earlier.length) return null;
  const titles = earlier.map((e) => quoted(e.title, nameChars())).join(", ");
  return fill(blockWords().report_earlier, { titles });
}

function reportBlock(input: BriefingInput, l: Level): string {
  const w = blockWords();
  const r = input.report;
  const earlier = earlierLine(input);
  if (!r)
    return [
      `${BRIEFING_HEADERS.report}\n${input.takenBack ? w.report_none_taken_back : w.report_none}`,
      ...(earlier ? [earlier] : []),
    ].join("\n");
  const lines = [
    `${BRIEFING_HEADERS.report} ${quoted(r.title, 120)}${input.reportIsOpenDoc ? ` ${w.report_open_doc}` : ""} · ${documentUrl(r.documentId)}`,
    // What this chat said about the report earlier can be out of date: filings are undone, edited, added to.
    input.takenBack
      ? `${w.report_now} ${fill(w.report_taken_back, { filings: plural(input.takenBack, "filing") })}`
      : w.report_now,
  ];
  if (earlier) lines.push(earlier);
  if (r.aim) lines.push(fill(w.report_aim, { aim: quoted(r.aim, 240) }));
  for (const p of r.parts) {
    const bits = [quoted(p.where, 70), p.empty ? w.part_to_come : plural(p.words, "word")];
    if (l.partDetail && !p.empty) {
      if (p.cites) bits.push(plural(p.cites, "cite"));
      if (p.tables) bits.push(plural(p.tables, "table"));
    }
    if (p.edited) bits.push(w.part_edited);
    if (p.unseen) bits.push(fill(w.part_unseen, { count: String(p.unseen) }));
    lines.push(`- ${bits.join(" · ")}`);
  }
  if (!r.parts.length) lines.push(w.report_no_parts);
  return lines.join("\n");
}

function planBlock(input: BriefingInput): string {
  const w = blockWords();
  const r = input.report;
  if (!r) return `${BRIEFING_HEADERS.plan}\n${w.plan_none}`;
  const have = partsWithMaterial(r);
  const first = r.parts.find((p) => p.empty);
  const bits = [
    fill(w.plan_have, {
      have: String(have),
      parts: plural(r.parts.length, "part"),
      words: plural(r.words, "word"),
    }),
  ];
  bits.push(
    first ? fill(w.plan_first_empty, { part: quoted(first.where, 70) }) : w.plan_none_empty
  );
  if (input.lastAddedTo)
    bits.push(fill(w.plan_last_added, { part: quoted(input.lastAddedTo, 70) }));
  return `${BRIEFING_HEADERS.plan}\n${bits.join(" ")}`;
}

function attentionBlock(input: BriefingInput, l: Level): string {
  const w = blockWords();
  const max = nameChars();
  const a = input.attention;
  if (!a) return `${BRIEFING_HEADERS.attention}\n${w.attention_unknown}`;
  const name = new Map(input.files.map((f) => [f.documentId, f.name]));
  const named = (id: string) => (name.has(id) ? quoted(name.get(id)!, max) : w.attention_unnamed);
  const lines: string[] = [];
  lines.push(
    a.activeDocumentId
      ? fill(a.docPanelOpen ? w.attention_open : w.attention_open_closed, {
          name: named(a.activeDocumentId),
        })
      : a.docPanelOpen
        ? w.attention_panel_empty
        : w.attention_nothing_open
  );
  const tabs = a.openTabs.slice(0, l.tabs).map((t) => named(t.documentId));
  if (tabs.length)
    lines.push(
      a.openTabs.length > tabs.length
        ? fill(w.attention_tabs_more, {
            tabs: tabs.join(", "),
            more: String(a.openTabs.length - tabs.length),
          })
        : fill(w.attention_tabs, { tabs: tabs.join(", ") })
    );
  if (a.previousOpenTabIds) {
    const before = new Set(a.previousOpenTabIds);
    const opened = a.openTabs
      .filter((t) => !before.has(t.documentId))
      .map((t) => named(t.documentId));
    if (opened.length) lines.push(fill(w.attention_opened, { names: opened.join(", ") }));
  }
  const r = input.report;
  if (r && input.lastFiledAt) {
    const tab = a.openTabs.find((t) => t.documentId === r.documentId);
    const seen =
      a.activeDocumentId === r.documentId ||
      (!!tab && new Date(tab.lastActiveAt).getTime() >= new Date(input.lastFiledAt).getTime());
    lines.push(seen ? w.attention_report_seen : w.attention_report_unseen);
  }
  return `${BRIEFING_HEADERS.attention}\n${lines.join("\n")}`;
}

function canvasBlock(input: BriefingInput, l: Level): string {
  const w = blockWords();
  const c = input.canvas;
  const state = c.open ? w.canvas_open : w.canvas_closed;
  const titles = c.titles.slice(0, l.canvasTitles).map((t) => quoted(t, 60));
  const vars = { state, blocks: plural(c.blockCount, "block"), titles: titles.join(", ") };
  return `${BRIEFING_HEADERS.canvas}\n${fill(titles.length ? w.canvas_line_titles : w.canvas_line, vars)}`;
}

/**
 * THREAD's first line: how many answers, and at levels 1–2 the newest of them by number and label, as the history marks
 * them ([Answer 2] is 2 here), so Moe names an answer by the number every place reads.
 */
function answersLine(t: BriefingInput["thread"], l: Level): string {
  const w = blockWords();
  const list = t.answerList ?? [];
  const answers = plural(list.length || t.answers, "answer");
  const shown = l.threadAnswers > 0 ? list.slice(-l.threadAnswers) : [];
  if (!shown.length) return fill(w.thread_answers, { answers });
  const items = shown.map((a) =>
    fill(w.thread_answer, {
      n: String(a.n),
      label: a.label ? quoted(a.label, ANSWER_LABEL_CHARS) : "",
    }).trim()
  );
  return fill(w.thread_answers_list, { answers, list: items.join(" · ") });
}

function threadBlock(input: BriefingInput, l: Level): string {
  const w = blockWords();
  const t = input.thread;
  const answers = answersLine(t, l);
  const lines = [t.exploring ? `${answers} ${w.thread_exploring}` : answers];
  const shown = t.nudges.slice(-l.nudges);
  if (shown.length)
    lines.push(
      fill(w.thread_nudges, {
        nudges: shown
          .map((n) =>
            fill(w.thread_nudge, {
              kind: String(n.kind),
              at: String(n.atAnswer),
              outcome: String(n.outcome),
            })
          )
          .join("; "),
      })
    );
  if (t.questionPending)
    lines.push(fill(w.thread_waiting, { question: quoted(t.questionPending, 200) }));
  return `${BRIEFING_HEADERS.thread}\n${lines.join("\n")}`;
}

/** A job's or an offer's address, then the file's when there is one: "job://… · document://…". */
const addresses = (own: string, fileId?: string | null): string =>
  fileId ? `${own} · ${documentUrl(fileId)}` : own;

/** A text on one line, at most `max` characters. */
const clipped = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/**
 * What happened to the files this chat made, so Moe never calls a failed file done and can say what is in one. The line
 * steps down with the level (700, 300, 160 characters); the addresses and the design check's line are never cut, and
 * the whole outcome is one `read job://…` away.
 */
export function filesMadeBlock(input: BriefingInput, l: Level = levels()[0]!): string | null {
  const jobs = input.filesMade ?? [];
  if (!jobs.length) return null;
  const max = nameChars();
  // Each job by its address, and the file it made by its own: ids are never cut (C1).
  const lines = jobs.map((j) => {
    const design = j.design ? ` ${clipped(j.design, 200)}` : "";
    // A simplesheet's sourcing, per figure: never cut with the line, its lists sized by the level (sheets/sourcing.ts).
    const said = j.sourcing
      ? provenanceText(j.sourcing, {
          items: l.sourcingItems,
          itemChars: l.sourcingChars,
          address: jobUrl(j.id),
        }).replace(/\s+/g, " ")
      : "";
    const sourcing = said ? ` ${said}` : "";
    return `- ${j.kind} ${quoted(j.title, max)} · ${addresses(jobUrl(j.id), j.fileId)}: ${clipped(j.line, l.madeLine)}${design}${sourcing}`;
  });
  return `${BRIEFING_HEADERS.filesMade} (newest first)\n${lines.join("\n")}`;
}

/**
 * An offer shown and not started. A file starts only from the Make button on its card: the fact (C4b). An identical
 * card is never made twice (placeOffer): offered again, the answer points to it, or draws it when no answer does.
 * Live, 10 Dec: asked for the file again, Moe told the analyst to press a card they could not see, so it is offered
 * again: the answer shows the card, or a link to it. A first outline or a waiting card says first what comes before.
 */
export const OPEN_OFFERS = `OPEN FILE OFFER\n{{lines}}\nA file starts only from {{button}} on its card. Asked for it again or to start it, offer it again this turn, after anything its line asks first: your answer shows the card or a link to it. Never point to a card you did not offer this turn.`;
const openOffersText = defineText("prompt:briefing.OPEN_OFFERS", OPEN_OFFERS);
/** One open offer's line (content/quickwins). */
const offerLineText = defineText(
  "prompt:briefing.OFFER_LINE",
  "- {{kind}} {{title}}: offered, not started."
);

/**
 * An open card's contents in the briefing (C2): the row and change templates are Bench words
 * (prompt:briefing.OFFER_ROWS); the slide numbers, titles, flags and counts are code's.
 */
export const OFFER_ROWS = {
  head: "{{slides}} with the cover, {{waiting}} waiting:",
  head_none: "{{slides}} with the cover, none waiting",
  // Walk 5 Dec: a long deck's pages the maker adds (deck-split.ts) are in the card's count.
  added: "The slide maker adds {{added}} (slides {{pages}}): the card's count includes them.",
  row: "{{slide}} {{title}} ✓",
  row_flagged: "{{slide}} {{title}} ✗ {{why}}",
  more: "and {{more}} more ({{read}})",
  counts: "{{slides}} with the cover; waiting: slides {{list}}.",
  changes_head: "{{changes}}:",
  change: "change {{slide}}: {{words}}",
  add: "add after {{slide}}: {{words}}",
  add_ok: "add after {{slide}}: {{words}} ✓",
  add_flagged: "add after {{slide}}: {{words}} ✗ {{why}}",
  change_ok: "change {{slide}}: {{words}} ✓",
  change_flagged: "change {{slide}}: {{words}} ✗ {{why}}",
  remove: "remove {{slide}}",
  move: "move {{slide}} to {{to}}",
  new_title: "new title {{title}}",
  changes_counts: "{{changes}}, to slides {{list}}.",
  changes_waiting: "Waiting: the new slide after {{list}}.",
  changes_waiting_slides: "Waiting: the change to slide {{list}}.",
  // chat-copy-1: a waiting change card shows no button (change-offer.tsx) until it is offered again.
  changes_no_button:
    "This card shows no button until you offer the change again with what it needs.",
  blocked: "Make is held back: {{reason}}",
  sign_off: "Make waits for the analyst to sign off a cap of {{cap}} for {{slides}} slides.",
  edited: "The analyst changed this card; it reads as they left it.",
  joiner: " · ",
  // 28 Nov (live walk S2-S6): what on the card is the analyst's own, said as facts so Moe carries it word for word.
  reader: "For: {{reader}}.",
  reader_theirs:
    "For: {{reader}}, the analyst's own reader: it stays on every card; if they ask in the chat for another, tell them to change it on the card.",
  typed:
    "The analyst wrote the titles of slides {{slides}} themselves: keep them word for word on every card, unless they ask you in the chat to change one. Where a slide's sources state another figure than theirs, the deck shows the sources' figure, and the made deck's card says so: never say the deck keeps their title as written.",
  thesis_theirs:
    "Their own one sentence, kept word for word unless they ask you in the chat to change it: {{thesis}}",
};
const offerRows = defineTable("prompt:briefing.OFFER_ROWS", OFFER_ROWS);
/**
 * 28 Nov (live walk C4): a first outline is open. Its sign-off is the analyst's message, so the turn that researches it
 * is told, on its card in the briefing, that the card comes back from that turn; at its last tool rounds that the card
 * is still to offer; and in a write with no tools that no card came back, so the answer never says it did. Moe judges
 * whether the message is the sign-off; code adds no card (`briefing` is under the card's line, `rounds_left` after the
 * rounds-left nudge, `no_card` in the forced write).
 */
export const SIGNED_OFF = {
  briefing:
    "This is the first outline, not researched yet. When the analyst signs it off ({{sign_off}}, or they say go), research its rows, then offer the card again in that same turn, before you write the answer: the card comes back with its figures and Make slides. The answer's last write has no tools.",
  rounds_left:
    "If this turn researches the first outline {{address}} and you have not offered its card again yet, offer it in your next round, before you write the answer.",
  no_card:
    "No card was offered again this turn: the first outline {{address}} is still the open card. Never say the card is back or updated; say in one line that it comes back with its figures when the analyst asks for it.",
};
const signedOffWords = defineTable("prompt:briefing.SIGNED_OFF", SIGNED_OFF);

/** What the run tells Moe about the open first outline whose card is still to offer again (SIGNED_OFF). */
export function firstOutlineNote(which: "rounds_left" | "no_card", offerId: string): string {
  return fill(signedOffWords()[which], { address: offerUrl(offerId) });
}

/** The chat's open first outline (the newest one the briefing names), by its offer id; null when none is open. */
export function openFirstOutline(offers: readonly BriefingOpenOffer[] | undefined): string | null {
  return (offers ?? []).find((o) => o.card?.first && o.card.rows?.length)?.id ?? null;
}

/**
 * Walk 5 Dec (N-B1, run 3b944110): a researched card has a slide with nothing to draw on, and the analyst asks Moe to
 * write it ("Ask Moe to write it", or in their own words). Its card comes back from the turn that writes it, offered
 * before the answer, because writing the answer ends the turn: the row then names this answer's part by its heading,
 * and the card is kept as Start reads it once the answer is stored. #1349's lines (SIGNED_OFF) are for a first outline
 * only, so this card had none. Moe judges whether the message asks for it; code adds no card (`briefing` is under the
 * card's line, `rounds_left` after the rounds-left nudge, `no_card` in the forced write, on a turn the button started).
 */
export const WAITING_CARD = {
  briefing:
    "When the analyst asks you to write what a waiting slide needs, offer this card again in that same turn, before you write the answer: the slide's row names this answer's part by its heading, and you then write that part under that heading. Writing the answer ends the turn, so a card promised in it never comes. Never say the card is back unless you offered it this turn.",
  rounds_left:
    "If you have not offered the card {{address}} again yet, offer it in your next round, its waiting slide naming the part of this answer you will write for it, before you write the answer.",
  no_card:
    "No card was offered again this turn: the card {{address}} still has the slide with nothing to draw on, and Make slides still waits for it. Never say the card is back or updated; write the material under its heading, and say in one line that the card comes back with it when the analyst asks for it.",
};
const waitingCardWords = defineTable("prompt:briefing.WAITING_CARD", WAITING_CARD);

/** What the run tells Moe about the open card with a waiting slide the analyst asked it to write (WAITING_CARD). */
export function waitingCardNote(which: "rounds_left" | "no_card", offerId: string): string {
  return fill(waitingCardWords()[which], { address: offerUrl(offerId) });
}

/** A card that is not a first outline and has a slide with nothing to draw on yet. */
const waitingCard = (c: BriefingCard | undefined) =>
  !!c && !c.first && !!c.rows?.some((r) => r.flag);

/**
 * The chat's open card with a waiting slide, by its offer id: the one whose waiting row is titled as the button's message
 * names it (`title`), else the newest the briefing names; null when none.
 */
export function openWaitingCard(
  offers: readonly BriefingOpenOffer[] | undefined,
  title?: string
): string | null {
  const waiting = (offers ?? []).filter((o) => waitingCard(o.card));
  const named = title?.trim()
    ? waiting.find((o) => o.card!.rows!.some((r) => r.flag && r.title.trim() === title.trim()))
    : undefined;
  return (named ?? waiting[0])?.id ?? null;
}
/** A row's or a change's title, and why a row waits, in the briefing (at most, in characters). */
const CARD_TITLE_CHARS = 45;
const CARD_WHY_CHARS = 40;

/** The card's contents at a level: one line under the offer's own, or null when it has nothing to say. */
function cardLine(o: BriefingOpenOffer, l: Level): string | null {
  const c = o.card;
  if (!c) return null;
  const w = offerRows();
  const read = offerUrl(o.id);
  const bits: string[] = [];
  const list = (shown: string[], total: number) => {
    const kept = shown.slice(0, l.cardRows);
    if (total > kept.length) kept.push(fill(w.more, { more: String(total - kept.length), read }));
    return kept.join(w.joiner);
  };
  // The analyst's edits are saved on the card (S6): the rows that follow are theirs.
  if (c.edited) bits.push(w.edited);
  // 28 Nov: who it is for, and what on it is the analyst's own (their reader, titles, one sentence).
  if (c.reader)
    bits.push(
      fill(c.reader.theirs ? w.reader_theirs : w.reader, {
        reader: quoted(c.reader.who, CARD_TITLE_CHARS),
      })
    );
  // Slide 1 is the cover: row i is slide i + 2, as the card and the deck number them, but where a long deck's opener
  // takes a page before it (walk 5 Dec).
  const slideOf = (i: number) => c.added?.rows[i] ?? i + 2;
  if (c.added && c.rows?.length)
    bits.push(fill(w.added, { added: c.added.what, pages: c.added.pages.join(", ") }));
  const typed = (c.rows ?? []).flatMap((r, i) => (r.typed ? [String(slideOf(i))] : []));
  if (typed.length) bits.push(fill(w.typed, { slides: typed.join(", ") }));
  if (c.thesisTheirs) bits.push(fill(w.thesis_theirs, { thesis: quoted(c.thesisTheirs, 300) }));
  if (c.rows?.length) {
    const rows = c.rows.map((r, i) => ({ ...r, slide: slideOf(i) }));
    const waiting = rows.filter((r) => r.flag);
    const slides = plural(c.added?.total ?? rows.length + 1, "slide");
    const one = (r: (typeof rows)[number]) =>
      fill(r.flag ? w.row_flagged : w.row, {
        slide: String(r.slide),
        title: quoted(r.title, CARD_TITLE_CHARS),
        why: r.flag ? clipped(r.flag, CARD_WHY_CHARS) : "",
      }).trim();
    const head = waiting.length
      ? fill(w.head, { slides, waiting: String(waiting.length) })
      : fill(w.head_none, { slides });
    if (l.card === "counts")
      bits.push(
        waiting.length
          ? fill(w.counts, { slides, list: waiting.map((r) => r.slide).join(", ") })
          : `${head}.`
      );
    else if (l.card === "flagged")
      bits.push(waiting.length ? `${head} ${list(waiting.map(one), waiting.length)}` : `${head}.`);
    else {
      // The first rows, then any waiting row past them: a row that waits is never left out.
      const kept = rows.filter((r, i) => i < l.cardRows || r.flag);
      const more = rows.length - kept.length;
      const items = kept.map(one);
      if (more > 0) items.push(fill(w.more, { more: String(more), read }));
      bits.push(`${waiting.length ? head : `${head}:`} ${items.join(w.joiner)}`);
    }
  }
  const changes = c.changes ?? [];
  if (changes.length || c.newTitle) {
    const label = plural(changes.length, "change");
    const title = c.newTitle
      ? fill(w.new_title, { title: quoted(c.newTitle, CARD_TITLE_CHARS) })
      : "";
    // A new slide or a change that waits (C3b) is marked as a waiting outline row is, and never left out.
    const waits = (x: (typeof changes)[number]) => x.kind !== "remove" && !!x.from && !!x.flag;
    const waiting = changes.filter((x) => x.kind === "add" && waits(x));
    const held = changes.filter((x) => x.kind === "change" && waits(x));
    if (l.card === "counts")
      bits.push(
        [
          changes.length
            ? fill(w.changes_counts, {
                changes: label,
                list: [...new Set(changes.map((x) => x.slide))].sort((a, z) => a - z).join(", "),
              })
            : "",
          waiting.length
            ? fill(w.changes_waiting, { list: waiting.map((x) => x.slide).join(", ") })
            : "",
          held.length
            ? fill(w.changes_waiting_slides, { list: held.map((x) => x.slide).join(", ") })
            : "",
          title,
        ]
          .filter(Boolean)
          .join(" ")
      );
    else {
      const one = (x: (typeof changes)[number]) => {
        const at = {
          slide: String(x.slide),
          to: String(x.to ?? ""),
          words: quoted(x.words, CARD_TITLE_CHARS),
        };
        if (x.kind !== "remove" && x.kind !== "move" && x.from)
          return fill(
            x.kind === "add"
              ? x.flag
                ? w.add_flagged
                : w.add_ok
              : x.flag
                ? w.change_flagged
                : w.change_ok,
            {
              ...at,
              why: x.flag ? clipped(x.flag, CARD_WHY_CHARS) : "",
            }
          ).trim();
        return fill(w[x.kind], at).trim();
      };
      const kept = changes.filter((x, i) => i < l.cardRows || waits(x));
      const items = kept.map(one);
      const more = changes.length - kept.length;
      if (more > 0) items.push(fill(w.more, { more: String(more), read }));
      const shown = [items.join(w.joiner), title].filter(Boolean).join(w.joiner);
      bits.push(changes.length ? `${fill(w.changes_head, { changes: label })} ${shown}` : shown);
    }
    if (waiting.length || held.length) bits.push(w.changes_no_button);
  }
  if (c.blocked) bits.push(fill(w.blocked, { reason: clipped(c.blocked, 120) }));
  if (c.signOff)
    bits.push(
      fill(w.sign_off, {
        cap: `$${c.signOff.capUsd.toFixed(2)}`,
        slides: String(c.signOff.slides),
      })
    );
  // 28 Nov (live walk C4): a first outline comes back from the turn that researches it.
  if (c.first && c.rows?.length)
    bits.push(fill(signedOffWords().briefing, { sign_off: `“${OUTLINE_SIGN_OFF}”` }));
  // Walk 5 Dec (N-B1): a researched card with a waiting slide comes back from the turn that writes what it needs.
  if (waitingCard(c)) bits.push(waitingCardWords().briefing);
  return bits.length ? bits.join(" ") : null;
}

export function openOffersBlock(input: BriefingInput, l: Level = levels()[0]!): string | null {
  const offers = input.openOffers ?? [];
  if (!offers.length) return null;
  const line = offerLineText();
  const max = nameChars();
  // The offer's address (and a change card's deck) go after the title in code, so a published line keeps them.
  const lines = offers.map((o) => {
    const head = fill(line, {
      kind: o.kind,
      title: `${quoted(o.title, max)} · ${addresses(offerUrl(o.id), o.fileId)}`,
    });
    const card = cardLine(o, l);
    return card ? `${head}\n  ${card}` : head;
  });
  // Each card's own button, as it reads on the card; cards with different buttons are each named.
  const buttons = [...new Set(offers.map(openCardButton))];
  return fill(openOffersText(), { lines: lines.join("\n"), button: buttons.join(" or ") });
}

/**
 * The pictures drawn in this chat, each by its id, so Moe can point to one (H3). Words: prompt:briefing.IMAGES; the
 * label and the ids are code's.
 */
export const IMAGES_WORDS = {
  block:
    "Pictures you drew in this chat, oldest first. Each id is for your tools only: never write an id in your answer; name a picture by what it shows.\n{{images}}",
  line: "- {{id}} · {{alt}} · {{where}} · drawn in answer {{turn}}",
  on_canvas: "on the canvas",
  off_canvas: "not on the canvas",
};
const imagesWords = defineTable("prompt:briefing.IMAGES", IMAGES_WORDS);

export function imagesBlock(input: BriefingInput): string | null {
  const images = input.images ?? [];
  if (!images.length) return null;
  const w = imagesWords();
  const max = nameChars();
  const lines = images.map((i) =>
    fill(w.line, {
      id: i.id,
      alt: quoted(i.alt, max),
      where: i.onCanvas ? w.on_canvas : w.off_canvas,
      turn: String(i.turn),
    })
  );
  return `${BRIEFING_HEADERS.images}\n${fill(w.block, { images: lines.join("\n") })}`;
}

/**
 * K8: who is in a workspace of two or more people, and who holds the simpledoc or a file (K7's check-out). Words:
 * prompt:briefing.ROOM; the label, the names, the titles and the times are code's. Each person is one line under a
 * name unique in the workspace (namesFor), and the asker is marked on their own line and on a check-out they hold (S4,
 * check 17 of the 3 Nov run: two people with one name were read as one). No email address: Moe said them in chat.
 */
const ROOM_WORDS = {
  block:
    "More than one person works in this workspace. Each has their own canvas and their own chats; you see only the analyst's. Each line under People is one person with their own account: two lines are two people, even when their names look alike. Call each person by the name shown. Only a block's author changes its words. Only the person who has a document checked out changes it, and only they can check it in: never tell the analyst to check in something someone else holds; point them to that person, Team, or the canvas. When the analyst asks who is here or who has the simpledoc or a file, answer from these lists.\nPeople:\n{{people}}\nChecked out now:\n{{leases}}",
  person: "- {{name}} · {{role}}{{asking}}",
  asking: " · the analyst asking you",
  role_owner: "owner",
  role_edit: "can edit",
  role_view: "can view",
  lease: "- {{item}}: checked out by {{name}}{{holder_you}} since {{since}}, for {{until}}",
  holder_you: " (the analyst asking you)",
  lease_simpledoc: "the simpledoc {{title}}",
  lease_file: "the file {{title}}",
  leases_none: "- Nothing. Anyone who can edit may check out the simpledoc or a file.",
  // How long ago and how much longer, relative to when the room was read: no clock, so no time zone.
  since: "about {{span}} ago",
  since_now: "a moment ago",
  until: "about {{span}} more",
  until_now: "a moment more",
};
const roomWords = defineTable("prompt:briefing.ROOM", ROOM_WORDS);

/** A span in plain words, rounded: "40 minutes", "3 hours"; null under a minute. */
function spanWords(ms: number): string | null {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return plural(minutes, "minute");
  return plural(Math.round(minutes / 60), "hour");
}

/** "about 40 minutes ago" / "about 3 more hours", relative to `now` (ISO); "" when a time is unreadable. */
function relative(iso: string, now: string, w: ReturnType<typeof roomWords>): string {
  const ms = Date.parse(iso) - Date.parse(now);
  if (Number.isNaN(ms)) return "";
  const span = spanWords(ms);
  if (ms <= 0) return span ? fill(w.since, { span }) : w.since_now;
  return span ? fill(w.until, { span }) : w.until_now;
}

export function roomBlock(input: BriefingInput): string | null {
  const r = input.room;
  if (!r) return null;
  const w = roomWords();
  const max = nameChars();
  const role = { owner: w.role_owner, edit: w.role_edit, view: w.role_view };
  const people = r.people.map((p) =>
    fill(w.person, {
      name: p.name,
      role: role[p.role],
      asking: p.asking ? w.asking : "",
    })
  );
  const leases = r.leases.map((l) =>
    fill(w.lease, {
      item: fill(l.type === "simpledoc" ? w.lease_simpledoc : w.lease_file, {
        title: quoted(l.title, max),
      }),
      name: l.holder,
      holder_you: l.holderId === r.me ? w.holder_you : "",
      since: relative(l.since, r.at, w),
      until: relative(l.until, r.at, w),
    })
  );
  return `${BRIEFING_HEADERS.room}\n${fill(w.block, {
    people: people.join("\n"),
    leases: leases.length ? leases.join("\n") : w.leases_none,
  })}`;
}

function build(input: BriefingInput, l: Level): string {
  return [
    blockWords().header,
    roomBlock(input),
    filesBlock(input, l),
    savedBlock(input, l),
    filesMadeBlock(input, l),
    openOffersBlock(input, l),
    reportBlock(input, l),
    planBlock(input),
    attentionBlock(input, l),
    canvasBlock(input, l),
    imagesBlock(input),
    threadBlock(input, l),
  ]
    .filter((b): b is string => !!b)
    .join("\n\n");
}

/** The briefing as each level writes it, before any cut (level 1 first): what the cap test reads. */
export function briefingAtLevels(input: BriefingInput): string[] {
  return levels().map((l) => build(input, l));
}

/** The briefing text, within BRIEFING_TOKEN_CAP whatever the workspace's size. */
export function formatBriefing(input: BriefingInput): string {
  const cap = briefingCharCap();
  let text = "";
  // The tab names give way first: level 1 with every tab named (up to the setting), then 10, then 5, before any
  // other part of the briefing is squeezed; levels 2 and 3 keep their own (smaller) tab counts.
  const [first, ...rest] = levels();
  const steps = [
    ...[first!.tabs, 10, 5]
      .filter((n, i, all) => n <= first!.tabs && all.indexOf(n) === i)
      .map((tabs) => ({ ...first!, tabs })),
    ...rest,
  ];
  for (const l of steps) {
    text = build(input, l);
    if (text.length <= cap) return text;
  }
  // Still too long (a report with very many parts): keep whole lines while they fit, and say so.
  const end = `\n${blockWords().cut}`;
  const out: string[] = [];
  let used = end.length;
  for (const line of text.split("\n")) {
    if (used + line.length + 1 > cap) break;
    out.push(line);
    used += line.length + 1;
  }
  return out.join("\n") + end;
}

/** A file title's words, its extension left out ("Supplier RFI responses.docx" → supplier rfi responses). */
const titleWords = (title: string) =>
  plainText(title.replace(/\.[a-z0-9]{2,5}$/i, ""))
    .split(" ")
    .filter(Boolean);

/** True when `text` names the title: the whole title, or any run of three or more of its words in a row. */
export function namesFile(text: string, title: string): boolean {
  const t = ` ${plainText(text)} `;
  const w = titleWords(title);
  if (!w.length) return false;
  if (t.includes(` ${w.join(" ")} `)) return true;
  for (let k = 0; k + 3 <= w.length; k++)
    if (t.includes(` ${w.slice(k, k + 3).join(" ")} `)) return true;
  return false;
}

/**
 * Two or three lines for the ack: the files the question or what came with it names (none when it names none, so the
 * start never brings in a file the ask is not about), the report's state, what the question came with.
 */
export function briefingSummary(
  input: BriefingInput,
  attached: string[] = [],
  question = ""
): string {
  const named = input.files
    .filter((f) => f.documentId !== input.report?.documentId)
    .filter((f) => attached.includes(f.name) || namesFile(question, f.name))
    .slice(0, 4)
    .map((f) => quoted(f.name, 60));
  const lines = named.length ? [`Files: ${named.join(", ")}.`] : [];
  const r = input.report;
  if (r) {
    const first = r.parts.find((p) => p.empty);
    lines.push(
      `The simpledoc ${quoted(r.title, 80)}: ${partsWithMaterial(r)} of ${plural(r.parts.length, "part")} have material${first ? `; first empty: ${quoted(first.where, 60)}` : ""}.`
    );
  } else lines.push("No simpledoc yet.");
  if (attached.length)
    lines.push(
      `Given with the question: ${attached
        .slice(0, 4)
        .map((n) => quoted(n, 60))
        .join(", ")}.`
    );
  return lines.join("\n");
}
