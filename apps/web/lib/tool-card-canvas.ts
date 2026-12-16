/**
 * PR-B2 — promote a chat tool-result to the canvas.
 *
 * The chat panel renders OUTSIDE the React Flow provider, so we can't use
 * `screenToFlowPosition` for placement (it throws without the provider). This
 * helper computes a collision-avoided position from the canvas store directly
 * — the same approach the skill-spawn handler uses — and appends a text block
 * via the store's `addBlock` (which marks the canvas dirty → autosave).
 *
 * Used by the "Send to canvas" action on the readable tool-result card.
 */

import { useCanvasStore } from "./canvas-store";
import type { CanvasBlock, BlockType, BlockData } from "@simplesurface/shared";

const BLOCK_W = 380;
const BLOCK_H = 220;

/**
 * A free-ish slot for a new block: start near the origin and step diagonally
 * until the bounding box doesn't overlap an existing block (bounded retries so
 * a dense canvas still lands somewhere rather than looping). Mirrors the
 * skill-spawn collision avoidance; kept local so the tool card doesn't depend
 * on the skill-handler module.
 */
function spawnPosition(): { x: number; y: number } {
  const blocks = useCanvasStore.getState().blocks;
  const STEP = 40;
  const MAX_TRIES = 14;
  let x = 200;
  let y = 200;
  for (let i = 0; i < MAX_TRIES; i++) {
    const sx2 = x + BLOCK_W;
    const sy2 = y + BLOCK_H;
    const collides = blocks.some((b) => {
      const bx2 = b.x + b.width;
      const by2 = b.y + b.height;
      return !(b.x >= sx2 || bx2 <= x || b.y >= sy2 || by2 <= y);
    });
    if (!collides) break;
    x += STEP;
    y += STEP;
  }
  return { x, y };
}

/** Escape a string for safe insertion into Tiptap text-block HTML. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Build the text block's HTML content: a bold title line + the body, with
 *  blank-line-separated paragraphs and single newlines as <br>. */
export function buildToolCanvasHtml(title: string, text: string): string {
  const heading = title.trim() ? `<p><strong>${escapeHtml(title.trim())}</strong></p>` : "";
  const body = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `${heading}${body || "<p></p>"}`;
}

/**
 * Append a text block carrying a tool's output to the canvas. Returns the new
 * block id so the caller can mark the card as sent.
 */
export function sendToolOutputToCanvas(title: string, text: string): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const { x, y } = spawnPosition();
  const block: CanvasBlock = {
    id,
    type: "text" as BlockType,
    x,
    y,
    width: BLOCK_W,
    height: BLOCK_H,
    data: { type: "text", content: buildToolCanvasHtml(title, text) } as unknown as BlockData,
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
  useCanvasStore.getState().addBlock(block);
  return id;
}
