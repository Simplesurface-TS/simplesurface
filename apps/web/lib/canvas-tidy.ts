/**
 * Tidy (C3): selected blocks lined up into one neat row or one neat column, in the order they already read (a row
 * left to right, a column top to bottom), starting where the top-left of the selection was. Pure arithmetic: no
 * model call and no layout engine. The caller snapshots the canvas first, so one Undo puts them back.
 */
export type TidyLayout = "row" | "column";

/** The space left between tidied blocks. */
const TIDY_GAP = 24;

type Rect = { id: string; x: number; y: number; width: number; height: number };

/** Where each block goes, in absolute canvas coordinates. */
export function tidyPositions(
  rects: readonly Rect[],
  layout: TidyLayout
): { id: string; x: number; y: number }[] {
  if (rects.length === 0) return [];
  const startX = Math.min(...rects.map((r) => r.x));
  const startY = Math.min(...rects.map((r) => r.y));
  const ordered = [...rects].sort((a, b) =>
    layout === "row" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x
  );
  let at = layout === "row" ? startX : startY;
  return ordered.map((r) => {
    const placed =
      layout === "row"
        ? { id: r.id, x: Math.round(at), y: Math.round(startY) }
        : { id: r.id, x: Math.round(startX), y: Math.round(at) };
    at += (layout === "row" ? r.width : r.height) + TIDY_GAP;
    return placed;
  });
}
