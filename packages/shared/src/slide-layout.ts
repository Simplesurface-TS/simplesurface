/**
 * A drawn simpleslides page as its parts, where the browser put them (the slide renderer's POST /layout): every painted
 * box (a card's fill, a rule, a border), every block of words with its runs in the faces, sizes and colours the browser
 * computed and the lines it broke them into, every table cell by cell, and every chart's slot. The deck's PowerPoint
 * download places its shapes from this, so a box sits where the PDF has it (simpleslides/export-pptx.ts).
 *
 * All lengths are CSS px on the 1280 x 720 page, a smaller-drawn body's scale already applied; colours are what the
 * browser computed ("rgb(…)" / "rgba(…)").
 */
import type { SlideRect } from "./simpleslides.js";

/** How a run of words is drawn. */
export type LayoutFont = {
  /** The first face the stack names ("Geist"). */
  family: string;
  /** px, scaled. */
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  /** px, scaled. */
  letterSpacing: number;
  transform: "none" | "uppercase" | "lowercase" | "capitalize";
  underline: boolean;
  /** Raised or lowered (sup / sub). */
  shift: "none" | "super" | "sub";
};

/** A run of words in one font; `br` starts a new line before it (a <br>). */
export type LayoutRun = { text: string; font: LayoutFont; br?: boolean };

/** One side of a box's border, or null when it draws none. */
export type LayoutEdge = { w: number; color: string } | null;

/** A painted box: its fill (a colour, or a gradient's angle and colours) and its four edges. */
export type LayoutBox = {
  k: "box";
  box: SlideRect;
  fill: string | null;
  gradient: { angle: number; stops: string[] } | null;
  edges: { t: LayoutEdge; r: LayoutEdge; b: LayoutEdge; l: LayoutEdge };
  radius: number;
  /** The element's classes, for the reader ("ss-card ss-accent"). */
  cls: string;
};

/**
 * A block of words: the box its words are laid in (the element's content box, or its lines' box for words between
 * blocks), the lines the browser broke them into, the paragraph's alignment and line height, and its runs. `clipped`:
 * the page shows only part of the words (an ellipsis, a box that hides its overflow); `runs` then hold what it shows.
 * `role` names the frame's parts code places on the slide master ("title", "label", "marker", "source", "page").
 */
export type LayoutText = {
  k: "text";
  box: SlideRect;
  lines: SlideRect[];
  align: "left" | "center" | "right" | "justify";
  /** px, scaled. */
  lineHeight: number;
  /** The words never wrap (white-space: nowrap). */
  nowrap: boolean;
  /** The browser balanced its lines (text-wrap: balance): the box is its lines' width. */
  balanced: boolean;
  clipped: boolean;
  runs: LayoutRun[];
  role: "title" | "label" | "marker" | "source" | "page" | "lead" | null;
  cls: string;
};

/** A table cell: its box, its words, its padding (t, r, b, l), its fill and its edges. */
export type LayoutCell = {
  box: SlideRect;
  colspan: number;
  rowspan: number;
  runs: LayoutRun[];
  align: "left" | "center" | "right" | "justify";
  valign: "top" | "middle" | "bottom";
  pad: [number, number, number, number];
  lineHeight: number;
  fill: string | null;
  edges: { t: LayoutEdge; r: LayoutEdge; b: LayoutEdge; l: LayoutEdge };
  head: boolean;
};

export type LayoutTable = {
  k: "table";
  box: SlideRect;
  /** Each column's left edge and width, left to right. */
  cols: { x: number; w: number }[];
  rows: { box: SlideRect; cells: LayoutCell[] }[];
};

/** A chart's slot (`data-chart`), by its id. */
export type LayoutChart = { k: "chart"; id: string; box: SlideRect };

/**
/**
 * The drawn shapes a page can hold (W2-C): the house's shape markup (frame.ts SHAPES_CSS) and any kit rule that sets
 * `--ss-shape` on an element. `ball` is a harvey ball (`n` quarters filled, 0–4), `chevron` and `pentagon` a step (the
 * first of a row is the pentagon, flat at its back), `circle` a disc, `grid` a hairline column grid (`n` columns).
 */
export const LAYOUT_SHAPES = ["ball", "chevron", "pentagon", "circle", "grid"] as const;
export type LayoutShapeForm = (typeof LAYOUT_SHAPES)[number];

/**
 * A drawn shape: its form, its border box, its fill (a ball's: the filled part's colour; a grid's: none) and its line
 * (a ball's and a circle's ring, a grid's hairlines). `n`: a ball's quarters filled, a grid's columns, a
 * chevron's or pentagon's point depth (px); else 0.
 */
export type LayoutShape = {
  k: "shape";
  form: LayoutShapeForm;
  box: SlideRect;
  fill: string | null;
  line: LayoutEdge;
  n: number;
  cls: string;
};

/**
 * An icon (W2-B, `span.ss-icon`): the box its SVG is drawn in, its name, the colour and line width (in the icon's 24-unit
 * grid) it is drawn with. A container a Style gives it is the span's own box item, before it. The renderer reports
 * icons only when the request asks for them (`icons: true`), so an API from before this kind never meets one.
 */
export type LayoutIcon = { k: "icon"; name: string; box: SlideRect; color: string; stroke: number };

export type LayoutItem =
  | LayoutBox
  | LayoutText
  | LayoutTable
  | LayoutChart
  | LayoutShape
  | LayoutIcon;

/** One page: its ground (a colour or a gradient), whether it is the cover, and its parts in the order they paint. */
export type DrawnPage = {
  ground: string;
  groundGradient: { angle: number; stops: string[] } | null;
  cover: boolean;
  dark: boolean;
  items: LayoutItem[];
};
