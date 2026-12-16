"use client";

/**
 * C3 — a question asked from the canvas ("Ask Moe" beside the selected blocks) is saved in the chat with the blocks it
 * was about (`canvas_ask` segment). The thread shows that above the question: "Asked on the canvas about “Pricing”,
 * “Risks”". Who asked is stored too, for a shared board, and not shown.
 */
import { LayoutGrid } from "lucide-react";

export type CanvasAskOf = { blocks: { id: string; title: string }[] };

/** The `canvas_ask` segment of a stored message, taken out before the rest is read as text. */
export function splitCanvasAskSegments(segments: unknown): {
  rest: unknown[];
  canvasAsk: CanvasAskOf | null;
} {
  const all = Array.isArray(segments) ? (segments as unknown[]) : [];
  let canvasAsk: CanvasAskOf | null = null;
  const rest = all.filter((s) => {
    const seg = s as { type?: unknown; blocks?: unknown } | null;
    if (seg?.type !== "canvas_ask") return true;
    const blocks = Array.isArray(seg.blocks)
      ? seg.blocks.flatMap((b) => {
          const block = b as { id?: unknown; title?: unknown } | null;
          return typeof block?.id === "string"
            ? [{ id: block.id, title: typeof block.title === "string" ? block.title : "" }]
            : [];
        })
      : [];
    canvasAsk = { blocks };
    return false;
  });
  return { rest, canvasAsk };
}

/** "Asked on the canvas about “A”, “B” and 1 more block". Blocks with no title are counted. */
export function canvasAskWords(ask: CanvasAskOf): string {
  const titled = ask.blocks.map((b) => b.title.trim()).filter(Boolean);
  const untitled = ask.blocks.length - titled.length;
  const named = titled.map((t) => `“${t}”`);
  const more = titled.length ? " more" : "";
  if (untitled) named.push(untitled === 1 ? `1${more} block` : `${untitled}${more} blocks`);
  if (!named.length) return "Asked on the canvas";
  const list =
    named.length === 1
      ? named[0]
      : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
  return `Asked on the canvas about ${list}`;
}

export function CanvasAskLine({ ask, testId }: { ask: CanvasAskOf; testId?: string }) {
  return (
    <p
      data-testid={testId}
      className="mb-1 flex items-center gap-1 text-[11px] font-medium text-ink-light"
    >
      <LayoutGrid size={10} aria-hidden className="flex-shrink-0" />
      <span className="truncate">{canvasAskWords(ask)}</span>
    </p>
  );
}
