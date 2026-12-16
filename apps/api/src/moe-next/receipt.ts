/**
 * The turn's receipt (H5, 29 Oct): what Moe did, said under its answer by code from the turn's ledger (H1), never by
 * Moe's prose. Built at the end of every turn (answered, stopped, failed) and whenever the ledger changes during it;
 * saved on the answer as a tool call record (`moe_receipt`, shared moe/receipt.ts) and sent live as the same record.
 *
 * Every word is Bench content, one key per kind (copy:receipt.*). The strip's canvas line (C6) and its file offer and
 * "not made" lines are the same keys: one wording for one fact. Only what is done is said: a block sent and not
 * confirmed by the analyst's page (pending) is never claimed (H4).
 */
import {
  RECEIPT_CALL,
  RECEIPT_CANVAS,
  RECEIPT_CANVAS_SKIPPED,
  RECEIPT_FILE_OFFERED,
  RECEIPT_FILED,
  RECEIPT_PICTURE,
  RECEIPT_SIMPLEDOC_EDITED,
  RECEIPT_STOPPED,
  RECEIPT_WORKFLOW_RUN,
  canvasKindWords,
  canvasSentence,
  inEffect,
  isDone,
  type LedgerEntry,
  type ReceiptEnd,
  type ReceiptLine,
  type TurnReceipt,
} from "@simplesurface/shared";
import { defineTable, defineText, fill } from "../moe-content/store.js";
import type { ToolCallRecord } from "../routes/moe/persistence.js";
import { IMAGE_TOOL } from "./image.js";

const canvasWords = defineTable("copy:receipt.CANVAS", RECEIPT_CANVAS);
/** H4: a block the analyst's page did not make (the block was gone, it changed since Moe read it, the page refused). */
const skippedWords = defineTable("copy:receipt.CANVAS_SKIPPED", RECEIPT_CANVAS_SKIPPED);
const filedWords = defineTable("copy:receipt.FILED", RECEIPT_FILED);
const simpledocWords = defineText("copy:receipt.SIMPLEDOC_EDITED", RECEIPT_SIMPLEDOC_EDITED);
const pictureWords = defineTable("copy:receipt.PICTURE", RECEIPT_PICTURE);
const offeredWords = defineText("copy:receipt.FILE_OFFERED", RECEIPT_FILE_OFFERED);
const workflowWords = defineText("copy:receipt.WORKFLOW_RUN", RECEIPT_WORKFLOW_RUN);
/** H4: a stopped turn's line: what landed before the Stop, or that nothing did. */
const stoppedWords = defineTable("copy:receipt.STOPPED", RECEIPT_STOPPED);

/** The kinds of the blocks an answer placed, changed and removed on the canvas, in order: what the canvas line names. */
type CanvasLog = { placed: string[]; changed: string[]; removed: string[] };

/**
 * The canvas line's record, read from the turn ledger: every block placed (and every picture drawn onto the canvas),
 * changed and removed, by kind and in call order, across the first run, a fallback and the correction. Refused and
 * failed calls are not in it.
 */
export function canvasLogOf(
  entries: readonly LedgerEntry[],
  /** Which entries count: in effect (default), or done only (H4: the receipts, which never claim a pending one). */
  counts: (e: LedgerEntry) => boolean = inEffect
): CanvasLog {
  const log: CanvasLog = { placed: [], changed: [], removed: [] };
  const seen = new Set<string>();
  for (const e of entries) {
    if (!counts(e) || !e.kind) continue;
    if (e.tool === "place_on_canvas") log.placed.push(e.kind);
    else if (e.tool === IMAGE_TOOL && e.onCanvas) log.placed.push("image");
    else if (e.tool === "change_on_canvas") {
      // A block changed twice in one answer is one block changed.
      const block = e.ids.block;
      if (block && seen.has(`${e.action === "remove"}:${block}`)) continue;
      if (block) seen.add(`${e.action === "remove"}:${block}`);
      (e.action === "remove" ? log.removed : log.changed).push(e.kind);
    }
  }
  return log;
}

/** The receipt's words, as the content store has them. */
export const receiptLines = {
  /** The canvas line for what the answer did there so far; "" when nothing landed. */
  canvas: (log: Pick<CanvasLog, "placed" | "changed"> & { removed?: string[] }) =>
    canvasSentence(canvasWords(), log),
  /** A block the page did not make, by kind: placed or changed. */
  skipped: (tool: string, kind: string) =>
    fill(tool === "change_on_canvas" ? skippedWords().changed : skippedWords().placed, {
      kind: canvasKindWords(canvasWords(), [kind]),
    }),
  offered: () => offeredWords(),
};

/** The tools the receipt words by name; any other acting tool is a published workflow. */
const KNOWN = new Set([
  "place_on_canvas",
  "change_on_canvas",
  "make_file",
  "put_in_report",
  "edit_simpledoc",
  IMAGE_TOOL,
  "edit_file",
  // 3.5.11: a rename is read back in Moe's own reply, from the name as saved; it adds no line of its own.
  "rename_file",
]);

const isCanvas = (e: LedgerEntry) =>
  e.tool === "place_on_canvas" ||
  e.tool === "change_on_canvas" ||
  (e.tool === IMAGE_TOOL && e.onCanvas === true);

/** One line per kind of what the turn did (done only), in the order a reader takes them. */
function doneLines(entries: readonly LedgerEntry[]): ReceiptLine[] {
  const done = entries.filter(isDone);
  const lines: ReceiptLine[] = [];
  const ids = (es: readonly LedgerEntry[], pick: (e: LedgerEntry) => string | undefined) =>
    es.flatMap((e) => {
      const id = pick(e);
      return id ? [id] : [];
    });
  const counted = (text: string, n: number) => (n > 1 ? `${text} (×${n})` : text);

  const canvas = receiptLines.canvas(canvasLogOf(done, isDone));
  if (canvas)
    lines.push({
      kind: "canvas",
      text: canvas,
      ids: ids(done.filter(isCanvas), (e) => e.ids.block ?? e.ids.image),
    });
  for (const e of entries)
    if (e.outcome === "skipped" && (e.tool === "place_on_canvas" || e.tool === "change_on_canvas"))
      lines.push({
        kind: "canvas_skipped",
        text: receiptLines.skipped(e.tool, e.kind ?? "block"),
        ...(e.ids.block ? { ids: [e.ids.block] } : {}),
      });
  const filed = done.filter((e) => e.tool === "put_in_report");
  if (filed.length)
    lines.push({
      kind: "filed",
      text: counted(filedWords().line, filed.length),
      ids: ids(filed, (e) => e.ids.filing),
    });
  const edited = done.filter((e) => e.tool === "edit_simpledoc");
  if (edited.length)
    lines.push({
      kind: "simpledoc_edited",
      text: counted(simpledocWords(), edited.length),
      ids: ids(edited, (e) => e.ids.filing),
    });
  const drawn = done.filter((e) => e.tool === IMAGE_TOOL);
  if (drawn.length) {
    const w = pictureWords();
    lines.push({
      kind: "picture_drawn",
      text: drawn.length === 1 ? w.drawn : fill(w.drawn_many, { count: String(drawn.length) }),
      ids: ids(drawn, (e) => e.ids.image),
    });
  }
  const offered = done.filter((e) => e.tool === "make_file");
  if (offered.length)
    lines.push({
      kind: "file_offered",
      text: counted(offeredWords(), offered.length),
      ids: ids(offered, (e) => e.ids.offer),
    });
  for (const e of done.filter((x) => !KNOWN.has(x.tool)))
    lines.push({ kind: "workflow_run", text: fill(workflowWords(), { name: e.what || e.tool }) });
  return lines;
}

/** H4: the stopped turn's line, from its ledger: what landed before the Stop, or that nothing did. */
export function stoppedReceipt(entries: readonly LedgerEntry[]): string {
  const w = stoppedWords();
  const did = doneLines(entries)
    .filter((l) => l.kind !== "canvas_skipped")
    .map((l) => l.text);
  return did.length ? fill(w.line, { did: did.join(w.joiner) }) : w.none;
}

/**
 * The turn's receipt: one line per kind of what it did, a stopped turn's line first, and the words the web fills
 * itself (the filed line from the filing's parts, a picture's badge, the canvas line of an ask made from the canvas).
 */
export function buildReceipt(entries: readonly LedgerEntry[], ended: ReceiptEnd): TurnReceipt {
  const lines = doneLines(entries);
  if (ended === "stopped") lines.unshift({ kind: "stopped", text: stoppedReceipt(entries) });
  return {
    ended,
    lines,
    words: {
      canvas: canvasWords(),
      skipped: skippedWords(),
      filed: filedWords(),
      picture: pictureWords(),
    },
  };
}

/** The record that keeps a turn's receipt on its answer (and the live frame's output). */
export const receiptCallRecord = (roundId: string, receipt: TurnReceipt): ToolCallRecord => ({
  tool_use_id: `receipt-${roundId}`,
  name: RECEIPT_CALL,
  status: "completed",
  output: receipt,
});
