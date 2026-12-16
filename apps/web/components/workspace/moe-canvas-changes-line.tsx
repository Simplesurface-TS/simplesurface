"use client";

/**
 * The line under an answer in which Moe changed blocks already on the canvas (C2): what it did, then Keep or Undo.
 * Undo puts every block the answer changed back as it was. Blocks Moe placed new are not counted here (they are not
 * changes, and the canvas's own delete removes them), except a chart Moe drew from a table (C4): Undo takes it away.
 *
 * H5: the words are the receipt's. Under a chat answer the line is the receipt's canvas line (`text`, written by code
 * from the turn's record), with Keep · Undo while the changes can still be undone. In the canvas's Ask Moe box, whose
 * changes the page makes after the answer, the line is written here from what the page did, in the receipt's words.
 */
import {
  canvasKindWords,
  canvasSentence,
  fillReceipt,
  RECEIPT_WORDS_DEFAULT,
  type ReceiptWords,
} from "@simplesurface/shared";
import {
  keepMoeCanvasChanges,
  undoMoeCanvasChanges,
  useMoeCanvasChanges,
} from "@/lib/moe-canvas-changes";
import { DOT_CLASS, LINK, QUIET } from "@/components/moe/lead/styles";

/** Counted in blocks, as the line above it is: blocks changed plus charts added (two edits to one block are one). */
const undoLabel = (blocks: number) =>
  blocks === 1 ? "Undo Moe's change" : `Undo Moe's ${blocks} changes`;

export function MoeCanvasChangesLine({
  batchKey,
  words = RECEIPT_WORDS_DEFAULT,
  text,
}: {
  batchKey: string;
  words?: ReceiptWords;
  /** The receipt's line for the answer (a chat answer); absent, the line is written from the page's changes. */
  text?: string;
}) {
  const batch = useMoeCanvasChanges((s) => s.batches[batchKey]);
  const total = batch ? batch.applied + batch.placed.length : 0;
  // Under a chat answer the receipt says what the page did not make (its own lines); in the box, the page says it.
  const skipped =
    !text && batch && batch.skipped > 0
      ? fillReceipt(words.skipped.changed, {
          kind: canvasKindWords(words.canvas, Array<string>(batch.skipped).fill("block")),
        })
      : "";
  const did =
    text ??
    (batch
      ? canvasSentence(words.canvas, {
          placed: batch.placed.map(() => "chart"),
          changed: batch.before.map((b) => b.type),
        })
      : "");
  if (!batch || total === 0) {
    const line = [text, skipped].filter(Boolean).join(". ");
    return line ? (
      <p data-testid="moe-canvas-changes" role="status" className={QUIET}>
        {line}
      </p>
    ) : null;
  }
  if (batch.state === "undone")
    return (
      <p data-testid="moe-canvas-changes" role="status" className={QUIET}>
        Undone: the canvas is back as it was before Moe{" "}
        {batch.placed.length ? "answered" : "changed it"}.
      </p>
    );
  return (
    <p data-testid="moe-canvas-changes" role="status" className={QUIET}>
      {[did, skipped].filter(Boolean).join(". ")}
      {batch.state === "open" ? (
        <>
          {" "}
          <button
            type="button"
            className={LINK}
            data-testid="moe-canvas-changes-keep"
            onClick={() => keepMoeCanvasChanges(batchKey)}
          >
            Keep
          </button>
          <span aria-hidden className={DOT_CLASS}>
            ·
          </span>
          <button
            type="button"
            className={LINK}
            data-testid="moe-canvas-changes-undo"
            onClick={() => undoMoeCanvasChanges(batchKey)}
          >
            {undoLabel(batch.before.length + batch.placed.length)}
          </button>
        </>
      ) : null}
    </p>
  );
}
