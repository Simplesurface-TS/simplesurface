"use client";

/**
 * "Put on canvas" on Moe's byline, as a link (release #73: the row of buttons under answers is gone). Once the
 * answer's blocks are on the canvas it reads "On canvas", and a click shows them again instead of adding a second
 * copy.
 *
 * Whether the blocks are still there is read from the canvas store (not remembered in the chat), so deleting them on
 * the canvas puts the link back to "Put on canvas". The selector returns a string, so only a change to THIS
 * answer's blocks re-renders it — not every edit anywhere on the canvas.
 */
import { useCanvasStore } from "@/lib/canvas-store";
import { findAnswerBlocks } from "@/lib/moe-canvas";

interface Props {
  /** Ids this chat put on the canvas for the answer, if it did. */
  blockIds?: readonly string[];
  /** The answer's run and message number, for blocks put there before a reload. */
  sessionId?: string | null;
  sequenceNum?: number;
  /** Place the answer on the canvas. */
  onPut: () => void;
  /** Show the canvas and centre on the blocks that are already there. */
  onShow: (blockIds: string[]) => void;
  /** The link's look (the byline's). */
  className: string;
}

export function MoePutOnCanvasButton({
  blockIds,
  sessionId,
  sequenceNum,
  onPut,
  onShow,
  className,
}: Props) {
  const present = useCanvasStore((s) =>
    findAnswerBlocks(s.blocks, {
      ...(blockIds ? { blockIds } : {}),
      sessionId,
      ...(sequenceNum !== undefined ? { sequenceNum } : {}),
    }).join(",")
  );
  const ids = present ? present.split(",") : [];

  if (ids.length > 0) {
    return (
      <button
        type="button"
        onClick={() => onShow(ids)}
        title="Show this answer on the canvas"
        data-testid="moe-on-canvas"
        className={className}
      >
        On canvas
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onPut}
      title="Put this answer on the canvas as a text block and table blocks"
      data-testid="moe-put-on-canvas"
      className={className}
    >
      Put on canvas
    </button>
  );
}
