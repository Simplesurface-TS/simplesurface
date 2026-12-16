/** The bar's height, used when it would otherwise cover the line above the mark. */
export const HOVER_BAR_OFFSET_PX = 26;

/**
 * Where the hover bar sits in the overlay. Lifting it by a full line covers the line above, so when the block is
 * not flush with the top the bar sits just under this line instead.
 */
export function hoverBarTop(
  blockTop: number,
  blockHeight: number,
  offsetPx = HOVER_BAR_OFFSET_PX
): number {
  const above = blockTop - offsetPx;
  if (blockTop > 0 && above < blockTop) return blockTop + Math.max(0, blockHeight);
  return Math.max(0, above);
}
