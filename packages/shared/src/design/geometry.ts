/**
 * Page geometry for the design pass (DESIGN-LIBRARY §3), standard theme. Pure.
 *
 * Everything is in points on the 960 × 540 slide: one design pixel on screen is one point in the
 * .pptx (13.333 × 7.5 in), so both renderers place from the same numbers. The spec gives inches;
 * each value here is that inch value × 72 (the existing theme frame: left 48, right 912).
 */

export const SLIDE_W = 960;
export const SLIDE_H = 540;
/** Points per inch. */
export const PT_PER_IN = 72;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FRAME = { left: 48, right: 912, width: 864 } as const;

/** Every line of slide text sits on this multiple of its size (both renderers set it exactly). */
export const LINE = 1.2;
export const lineHeight = (size: number) => +(size * LINE).toFixed(2);

/** The type scale (§2.3). A KPI value may step down to 24 or 20 to fit; nothing else shrinks. */
export const TYPE = {
  cover: 36,
  kpi: 28,
  kpiSteps: [28, 24, 20],
  headline: 22,
  lede: 16,
  sowhat: 14,
  exhibitTitle: 12,
  body: 11,
  label: 10,
  eyebrow: 10,
  unit: 10,
  panelLabel: 9,
  source: 8,
} as const;

/** Furniture on every content slide (§3.1). */
export const FURNITURE = {
  accentRule: { x: 48, y: 30, w: 28, h: 3 },
  eyebrow: { x: 48, y: 40, w: 780, h: 16 },
  headline: { x: 48, y: 58, w: 864, h: 57.6 },
  sowhat: { x: 48, y: 426.24, w: 864, h: 36 },
  sowhatBar: 4.32,
  sowhatLabel: { x: 61.2, w: 72 },
  sowhatText: { x: 140.4, w: 756 },
  source: { x: 48, y: 472, w: 864, h: 24 },
  footerRule: 500,
  footer: { y: 508, h: 16 },
} as const;

/** The body zone: its top, and its bottom with and without a so-what strip (§3.2). */
export const BODY_TOP = 133.2;
export const BODY_BOTTOM = { withSowhat: 410.4, plain: 462.24 } as const;

export type RegionId = "full" | "two_thirds" | "one_third" | "half";

export const REGION_W: Record<RegionId, number> = {
  full: 864,
  two_thirds: 568.8,
  one_third: 270,
  half: 419.76,
};

/** Left edges: the one-third column and the right half sit against the frame's right edge. */
export const REGION_X = {
  full: 48,
  two_thirds: 48,
  one_third: 642,
  half_left: 48,
  half_right: 492.24,
} as const;

/** The exhibit header inside a block's region (§3.2): title, unit line, then the plot. */
export const EXHIBIT_HEADER = {
  titleH: 18,
  unitY: 19.44,
  unitH: 14.4,
  /** The plot starts here under a title and a unit line. */
  plotY: 39.6,
  /** … and here under a title with no unit line. */
  titleOnlyY: 26,
} as const;

/** The takeaway panel (§3.3). */
export const PANEL = {
  rule: 2.88,
  pad: 14.4,
  labelH: 15.84,
  gap: 10.08,
} as const;

/** The opener (§3.3): picture band, number, title, lede, "In this section". */
export const OPENER = {
  picture: { x: 0, y: 0, w: 352.8, h: 540 },
  number: { x: 403.2, y: 108, w: 509, h: 44 },
  title: { x: 403.2, y: 154.8, w: 509, h: 93.6 },
  lede: { x: 403.2, y: 259.2, w: 509, h: 43.2 },
  list: { x: 403.2, y: 320.4, w: 509, h: 158.4 },
} as const;

export function regionBox(
  id: RegionId | "half_left" | "half_right",
  top: number,
  bottom: number
): Box {
  const w = id === "half_left" || id === "half_right" ? REGION_W.half : REGION_W[id];
  const x = REGION_X[id === "half" ? "half_left" : id];
  return { x, y: top, w, h: +(bottom - top).toFixed(2) };
}

/** Inches for a point value (the .pptx takes inches). */
export const inches = (pt: number) => pt / PT_PER_IN;
