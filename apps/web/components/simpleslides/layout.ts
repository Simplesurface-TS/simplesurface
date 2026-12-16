/**
 * The deck viewer's sizes, worked out from the space it has (no fixed sizes that can overflow it).
 *
 * The bug the founder saw on staging (17 Nov): the thumbnail column was 184px with 12px padding, and each row put a
 * 16px number, a 6px gap and a fixed 152px thumbnail in it (174px in 160px, less the column's own scrollbar once the
 * deck is long), so thumbnails were cut on the right and the column scrolled sideways under its vertical bar. The large
 * slide had a 240px floor and was centred in its stage, so a stage narrower than that (a docs panel of about 400px
 * leaves 216px) pushed it off to the right, with only its left edge showing.
 *
 * Now the column's width follows the viewer's, each thumbnail is the column's width less the number and a fixed room
 * for its scrollbar (shown or not: stripThumbWidth), and the large slide is never wider or taller than its stage.
 */

/** The thumbnail column's padding (each side), its page number's width and the gap after it, in px. */
export const STRIP_PAD = 8;
export const NUM_W = 16;
export const NUM_GAP = 6;

/** The column's width for a viewer this wide: about a fifth, between 112 and 196px. */
export function stripWidth(viewerW: number): number {
  return Math.round(Math.max(112, Math.min(196, viewerW * 0.2)));
}

/** A thumbnail's width in a column whose inner width (its scrollbar taken off) is `innerW`. */
export function thumbWidth(innerW: number): number {
  return Math.max(48, Math.floor(innerW - 2 * STRIP_PAD - NUM_W - NUM_GAP));
}

/**
 * The room kept for the column's vertical scrollbar whether or not one is shown, in px (Windows' classic bar is 17px,
 * the widest of the common ones), and the column's right border.
 */
export const SCROLLBAR_ROOM = 17;
export const STRIP_BORDER = 1;

/**
 * A thumbnail's width in a column `colW` wide: always as if its scrollbar were there (the column keeps a stable gutter
 * for it too, `scrollbar-gutter: stable`).
 *
 * The bug (Windows, 25 Nov): the thumbnails were sized from the column's measured inner width. At some window widths the
 * deck just overflowed, the scrollbar appeared and took 17px, the thumbnails shrank, the deck then fit, the scrollbar
 * went, the thumbnails grew back, and round again: the strip flickered for as long as the window stayed that wide. The
 * width now never depends on whether a scrollbar is shown, so there is nothing to loop on.
 */
export function stripThumbWidth(colW: number): number {
  return thumbWidth(colW - STRIP_BORDER - SCROLLBAR_ROOM);
}

/** The stage's padding (each side), in px. */
export const STAGE_PAD = 16;

/** The large slide's width in a stage this size: the widest 16:9 page that fits inside its padding. */
export function slideWidth(stageW: number, stageH: number): number {
  const w = stageW - 2 * STAGE_PAD;
  const h = stageH - 2 * STAGE_PAD;
  return Math.max(0, Math.floor(Math.min(w, (h * 16) / 9)));
}
