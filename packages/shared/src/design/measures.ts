/**
 * What code can count on one laid-out page (Phase 0, slice B; spikes/phase0-plan.md §2). Pure over a `SlideLayout`: it
 * holds no facts and reads no plan. The deck-level measures (apps/api slide-maker/measures.ts) are built from these.
 */
import type { El } from "./elements.js";
import { BODY_BOTTOM, BODY_TOP, FRAME, FURNITURE } from "./geometry.js";
import type { SlideLayout } from "./layout.js";

/** The grid the coverage is counted on, in points. */
export const COVERAGE_GRID_PT = 4;

export type PageMeasures = {
  /** 0 to 1: the share of the body zone's 4-pt cells that an element's box covers. */
  coverage: number;
  /** Points from the lowest body element to the body bottom (the whole body when nothing is in it). */
  emptyBelowPt: number;
  /** Words in the text elements of the body zone and the so-what strip (the furniture's own text left out). */
  words: number;
  /** `layout.overflow.length`. */
  overflow: number;
};

type Rect = { x0: number; y0: number; x1: number; y1: number };

/** An element's bounding box; null for a shape drawn only on screen inside a chart (a path has no box). */
function rectOf(el: El): Rect | null {
  if (el.kind === "line")
    return {
      x0: Math.min(el.x1, el.x2),
      y0: Math.min(el.y1, el.y2),
      x1: Math.max(el.x1, el.x2),
      y1: Math.max(el.y1, el.y2),
    };
  if (el.kind === "path") return null;
  const b = (el as { box?: { x: number; y: number; w: number; h: number } }).box;
  return b ? { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h } : null;
}

/** The words of a text element, as the layout wrapped them. */
const wordsIn = (el: El): number =>
  el.kind === "text"
    ? el.runs
        .map((r) => r.text)
        .join("")
        .split(/\s+/)
        .filter(Boolean).length
    : 0;

/**
 * Coverage, empty space below, words and overflow of one page. The body zone is `BODY_TOP` down to `BODY_BOTTOM`
 * (`withSowhat` when the slide has a so-what strip, else `plain`), across the frame. Coverage samples the centre of each
 * 4-pt cell, so a thin rule counts for what it covers and not for a whole row.
 *
 * `zone` (DeckMeasures version 2): "legacy" (version 1, the default) is the zone above, which is 1.187 times taller
 * without a so-what strip, so the same body scored lower on a slide with no so-what. "common" (version 2) is ONE body
 * zone, `BODY_TOP` down to `BODY_BOTTOM.withSowhat`, whether or not the slide has a so-what line: the same body gives
 * the same coverage, `emptyBelowPt` and half-empty verdict either way.
 */
export function pageMeasures(
  layout: SlideLayout,
  hasSowhat: boolean,
  zone: "legacy" | "common" = "legacy"
): PageMeasures {
  const bottom = zone === "common" || hasSowhat ? BODY_BOTTOM.withSowhat : BODY_BOTTOM.plain;
  const left = FRAME.left;
  const cols = Math.ceil(FRAME.width / COVERAGE_GRID_PT);
  const rows = Math.ceil((bottom - BODY_TOP) / COVERAGE_GRID_PT);
  const boxes = layout.elements.flatMap((el) => {
    const r = rectOf(el);
    return r ? [r] : [];
  });
  // Elements that reach into the body zone.
  const inBody = boxes.filter(
    (r) => r.y1 > BODY_TOP && r.y0 < bottom && r.x1 > left && r.x0 < FRAME.right
  );
  let covered = 0;
  for (let j = 0; j < rows; j++) {
    const cy = BODY_TOP + (j + 0.5) * COVERAGE_GRID_PT;
    if (cy >= bottom) continue;
    const row = inBody.filter((r) => r.y0 <= cy && cy < r.y1);
    if (!row.length) continue;
    for (let i = 0; i < cols; i++) {
      const cx = left + (i + 0.5) * COVERAGE_GRID_PT;
      if (cx >= FRAME.right) continue;
      if (row.some((r) => r.x0 <= cx && cx < r.x1)) covered++;
    }
  }
  // Cells inside the zone: the last row and column may be partial and their centres fall outside it.
  let total = 0;
  for (let j = 0; j < rows; j++)
    if (BODY_TOP + (j + 0.5) * COVERAGE_GRID_PT < bottom)
      for (let i = 0; i < cols; i++) if (left + (i + 0.5) * COVERAGE_GRID_PT < FRAME.right) total++;
  const lowest = inBody.reduce((m, r) => Math.max(m, Math.min(r.y1, bottom)), BODY_TOP);
  // Text from the body's top to the foot of the so-what strip; the strip's own "SO WHAT" label is furniture.
  const textFoot = FURNITURE.sowhat.y + FURNITURE.sowhat.h;
  let words = 0;
  for (const el of layout.elements) {
    if (el.kind !== "text") continue;
    if (el.box.y < BODY_TOP - 0.5 || el.box.y >= textFoot) continue;
    if (el.box.x === FURNITURE.sowhatLabel.x && el.box.y === FURNITURE.sowhat.y) continue;
    words += wordsIn(el);
  }
  return {
    coverage: total ? Math.round((covered / total) * 1e4) / 1e4 : 0,
    emptyBelowPt: Math.round(Math.max(0, bottom - lowest) * 100) / 100,
    words,
    overflow: layout.overflow.length,
  };
}
