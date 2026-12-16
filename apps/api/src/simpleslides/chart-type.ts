/**
 * The type a chart code draws sets its words in (19 Nov staging: bar rows set their own 34px values, 10px labels and a
 * letter-spaced mono caption in capitals). Every word on a chart is the kit's: its text face, inherited from the page
 * (an inline SVG names no face of its own), and a step of its size scale, read from the page's custom properties with
 * the default as fallback, so a renderer with no stylesheet still draws the kit's default. No letter-spacing, no mono,
 * no capitals.
 *
 * The scale's names: the published kit's `--ss-size-xs … -xxl` (12, 14, 16, 20, 36, 56 px), then the px. Code measures
 * at the step's default.
 */

import { BLOCK_SIZES, type BlockSizes } from "@simplesurface/shared/design";

export type Step = "xs" | "s" | "m" | "l" | "xl" | "xxl";

const STEPS: Record<Step, { px: number }> = {
  xs: { px: 12 },
  s: { px: 14 },
  m: { px: 16 },
  l: { px: 20 },
  xl: { px: 36 },
  xxl: { px: 56 },
};

/** A step's default size, in px: what code measures with. */
export const stepPx = (s: Step): number => STEPS[s].px;

/** A step's CSS size: the kit's token, else its px; `k` scales it (a pt viewBox). */
export function sizeCss(s: Step, k = 1): string {
  const v = `var(--ss-size-${s},${STEPS[s].px}px)`;
  return k === 1 ? v : `calc(${v} * ${k})`;
}

/**
 * A text element's size, as attributes: the default as the attribute (a renderer with no CSS), the kit's token as the
 * style (which wins wherever CSS applies). `style` is more of the element's style (a fill), `k` as for sizeCss.
 */
export const sized = (s: Step, style = "", k = 1): string =>
  `font-size="${Math.round(stepPx(s) * k * 100) / 100}" style="font-size:${sizeCss(s, k)}${style ? `;${style}` : ""}"`;

/** The nearest step to a size in px (a drawing laid out at a size of its own, in the design library). */
export function stepOf(px: number): Step {
  let best: Step = "m";
  for (const s of Object.keys(STEPS) as Step[])
    if (Math.abs(STEPS[s].px - px) < Math.abs(STEPS[best].px - px)) best = s;
  return best;
}

/**
 * The sizes the design library lays a chart's words out at on a simpleslides page, in points (its drawing's viewBox, 0.75
 * pt a px): each of the library's own sizes (BLOCK_SIZES) at the nearest step of this scale. A text drawn at a step
 * (assemble.ts drawChart's kit) is then drawn at the size it was measured at (19 Nov review: labels measured at 10 pt
 * were drawn at the 14 px step, 5% wider).
 */
export const KIT_BLOCK_SIZES: BlockSizes = Object.fromEntries(
  Object.entries(BLOCK_SIZES).map(([k, pt]) => [k, stepPx(stepOf(pt / 0.75)) * 0.75])
) as unknown as BlockSizes;
