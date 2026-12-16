/**
 * What the layout hands the two renderers (HTML on screen, native PptxGenJS): positioned
 * elements in points on the 960 × 540 slide, every text already measured and wrapped, every
 * colour chosen. The renderers decide nothing. Pure types and small helpers.
 */

import type { Box } from "./geometry.js";
import type { IconName } from "./library.js";

export type Color = string;

/** A number the reader can open: the field it is shown as (engine id or worked-out key). */
export interface NumMark {
  key: string | null;
  check: boolean;
}

export interface TextRun {
  text: string;
  bold: boolean;
  color?: Color;
  num?: NumMark;
}

export interface TextLine {
  runs: TextRun[];
  width: number;
}

export interface TextEl {
  kind: "text";
  box: Box;
  size: number;
  /** Exact line pitch in points (both renderers set it). */
  lineHeight: number;
  color: Color;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  italic?: boolean;
  /** Letter spacing in points (caps labels). */
  tracking?: number;
  /** Lab frame only: this text's own typeface (a template's heading font); absent: the slide's font. */
  font?: string;
  /** The paragraph unwrapped: the .pptx lets PowerPoint wrap it in the same width (editable). */
  runs: TextRun[];
  /** The same paragraph as the layout wrapped it: the screen draws exactly these lines. */
  lines: TextLine[];
}

export interface RectEl {
  kind: "rect";
  box: Box;
  fill?: Color;
  stroke?: Color;
  strokeWidth?: number;
  dash?: boolean;
  /** Corner radius in points (0 for square). */
  radius?: number;
  num?: NumMark;
}

export interface LineEl {
  kind: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: Color;
  width: number;
  dash?: boolean;
  arrow?: "end" | "both";
}

export interface EllipseEl {
  kind: "ellipse";
  box: Box;
  fill?: Color;
  stroke?: Color;
  strokeWidth?: number;
  num?: NumMark;
}

/** A preset shape both renderers can draw: PptxGenJS shape names, SVG on screen. */
export interface ShapeEl {
  kind: "shape";
  shape: "chevron" | "homePlate" | "triangle" | "downTriangle" | "diamond";
  box: Box;
  fill: Color;
  /** Degrees, clockwise. */
  rotate?: number;
}

export interface IconEl {
  kind: "icon";
  box: Box;
  name: IconName;
  color: Color;
}

/** A shape drawn only on screen, inside a chart the .pptx draws natively. */
export interface PathEl {
  kind: "path";
  d: string;
  fill?: Color;
  stroke?: Color;
  strokeWidth?: number;
  num?: NumMark;
}

/** A native chart: PptxGenJS draws `spec` in the .pptx; the screen draws `marks`. */
export interface ChartEl {
  kind: "chart";
  box: Box;
  /** The inner plot area, as fractions of `box` go to PptxGenJS's `layout`. */
  plot: Box;
  spec: ChartSpec;
  marks: DrawEl[];
}

export interface ChartSeries {
  name: string;
  labels?: string[];
  values: number[];
  sizes?: number[];
}

export interface ChartXml {
  crossBetween?: "midCat";
  lineWidths?: number[];
  /**
   * The value labels' place on a clustered bar or column chart (`outEnd`: past the bar's end). PptxGenJS drops `outEnd`
   * for clustered bars, so the file named no place and each editor drew the labels at its own default (walk 5 Dec,
   * N-B2: inside the bars and above them).
   */
  labelPos?: "outEnd";
  /**
   * The legend's top-left corner, as fractions of the chart's box (a doughnut's: beside its ring, where the page draws
   * it); its size is left to the editor, so its entries stay one column. Without it each editor puts a right-hand
   * legend at the right edge of the whole chart box, far from the ring (review-1383).
   */
  legend?: { x: number; y: number };
  /**
   * before-live-1 (S1): a scatter's per-point labels (each point's name) drawn in the chart's own label
   * text (its colour, size and face). PptxGenJS writes each point's `<c:dLbl>` with an empty `<a:defRPr/>`, so the
   * chart's `dataLabelColor` never reached them and every editor drew the names black: unreadable on a dark ground
   * (Noir's black page, any Style's dark page).
   */
  pointLabels?: true;
  /**
   * colour-gaps: a bubble chart's point names, by bubble series (the chart's series past its x values) and point ("":
   * a point the series does not name). PptxGenJS writes no per-point label for a bubble at all, so the names the page
   * draws beside each bubble never reached the file; they are written on the part, in the chart's own label text.
   */
  bubbleNames?: string[][];
}

export interface ChartSpec {
  type: "bar" | "line" | "area" | "doughnut" | "scatter" | "bubble";
  data: ChartSeries[];
  /** PptxGenJS chart options (colours as hex without "#"); position and layout are added by the renderer. */
  options: Record<string, unknown>;
  /**
   * A chart of two kinds over the same categories (PptxGenJS's array form): each group its own kind, series and options,
   * a group with `secondaryValAxis` drawn against the second value axis. `data` then holds every group's series.
   */
  groups?: { type: "bar" | "line"; data: ChartSeries[]; options: Record<string, unknown> }[];
  /**
   * What PptxGenJS cannot write, set on the written chart part: the first and last categories on the plot's edges
   * (`midCat`), each series' own line width (pt, in data order), and a clustered bar's value labels past its end.
   */
  xml?: ChartXml;
}

export interface TableCellEl {
  runs: TextRun[];
  lines: TextLine[];
  size: number;
  color: Color;
  align: "left" | "center" | "right";
  fill?: Color;
}

export interface TableEl {
  kind: "table";
  box: Box;
  /** Column widths in points. */
  cols: number[];
  /** Row heights in points; row 0 is the header. */
  rows: { h: number; cells: TableCellEl[]; rule: { color: Color; width: number } }[];
  pad: number;
}

export type DrawEl = TextEl | RectEl | LineEl | EllipseEl | ShapeEl | IconEl | PathEl;
export type El = DrawEl | ChartEl | TableEl;

/* ── Colour helpers (pure) ─────────────────────────────────────────── */

function rgb(hex: string): [number, number, number] {
  const m = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16)) as [number, number, number];
}

const toHex = (c: [number, number, number]) =>
  `#${c
    .map((v) =>
      Math.round(Math.max(0, Math.min(255, v)))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")
    .toUpperCase()}`;

/** `a` moved toward `b` by `t` (0 = a, 1 = b). */
export function mix(a: Color, b: Color, t: number): Color {
  const x = rgb(a);
  const y = rgb(b);
  return toHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as [number, number, number]);
}

function luminance(hex: string): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: Color, b: Color): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** White or near-black on a fill, whichever reads better (themes.ts `inkOn`). */
export function inkOn(fill: Color): Color {
  return luminance(fill) > 0.179 ? "#1A1A1A" : "#FFFFFF";
}

/** One label colour for every fill in `fills` (a native chart takes one): the better worst case. */
export function inkOnAll(fills: readonly Color[]): Color {
  const worst = (ink: Color) => Math.min(...fills.map((f) => contrast(ink, f)));
  return worst("#FFFFFF") >= worst("#1A1A1A") ? "#FFFFFF" : "#1A1A1A";
}

export const hex = (c: Color) => c.replace("#", "").toUpperCase();
