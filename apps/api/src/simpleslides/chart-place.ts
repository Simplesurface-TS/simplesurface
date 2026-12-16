/**
 * A chart code laid out for the page (bars.ts, lines.ts), placed on a .pptx slide: the same layout, in the same box, as
 * elements the shared drawer (pptx-draw.ts) draws. The page's drawing is an SVG in px with its colours as the frame's
 * CSS properties; here each length is in points at the slot's place on the slide, each colour the one the deck's
 * stylesheet gives that property, and every word the kit's face (the slide's). One layout, two renderers: the screen and
 * the file cannot differ in what they show. Pure.
 */
import {
  hex,
  lineHeight,
  measureIn,
  type ChartEl,
  type Color,
  type El,
  type TextEl,
} from "@simplesurface/shared/design";

/** Where the drawing goes: its slot's top left on the slide (pt), and the colour each CSS property names there. */
export type Placing = {
  x: number;
  y: number;
  /** pt per px of the drawing: its viewBox fitted into the slot, as the page's SVG is ("meet"). */
  scale: number;
  /** A CSS property's colour on this chart's ground ("lead" → "#1F4E79"). */
  colour: (name: string) => Color;
  /** The face the words are measured in (the kit's). */
  font: string;
};

/** A drawing's elements, in the order they are drawn: what is behind first. */
export class Placer {
  readonly els: El[] = [];
  private readonly k: number;
  constructor(private readonly at: Placing) {
    this.k = at.scale;
  }

  x = (px: number) => this.at.x + px * this.k;
  /** A length of the drawing (px) on the slide (pt): a stroke's width, a marker's size. */
  size = (px: number) => px * this.k;
  y = (px: number) => this.at.y + px * this.k;
  colour = (name: string) => this.at.colour(name);

  /** A rectangle, as `<rect x y width height style="fill:var(--name)">`. */
  rect(x: number, y: number, w: number, h: number, fill: Color): void {
    if (w <= 0 || h <= 0) return;
    this.els.push({
      kind: "rect",
      box: { x: this.x(x), y: this.y(y), w: w * this.k, h: h * this.k },
      fill,
    });
  }

  /** A straight line, as `<line … stroke-width>`. */
  line(x1: number, y1: number, x2: number, y2: number, color: Color, width: number): void {
    this.els.push({
      kind: "line",
      x1: this.x(x1),
      y1: this.y(y1),
      x2: this.x(x2),
      y2: this.y(y2),
      color,
      width: width * this.k,
    });
  }

  /**
   * One line of words as an SVG `<text>` sets it: `x` its start, end or middle (`anchor`), `baseline` its baseline, at
   * `size` px. The box is a little wider than the words measure (PowerPoint's metrics are not the browser's), so they
   * never wrap; its side follows the anchor, so the words sit where the page has them.
   */
  text(
    words: string,
    x: number,
    baseline: number,
    size: number,
    o: { anchor?: "start" | "middle" | "end"; bold?: boolean; color: Color }
  ): void {
    if (!words.trim()) return;
    const measured = measureIn(this.at.font, words, size, o.bold ? 600 : 400);
    const w = measured * 1.15 + 4;
    const anchor = o.anchor ?? "start";
    const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    const pt = size * this.k;
    const lh = lineHeight(pt);
    const runs = [{ text: words, bold: !!o.bold }];
    const el: TextEl = {
      kind: "text",
      // The box centred on the words' middle, which an SVG baseline puts 0.35 of the size above it.
      box: { x: this.x(left), y: this.y(baseline - size * 0.35) - lh / 2, w: w * this.k, h: lh },
      size: pt,
      lineHeight: lh,
      color: o.color,
      align: anchor === "start" ? "left" : anchor === "end" ? "right" : "center",
      valign: "middle",
      runs,
      lines: [{ runs, width: measured * this.k }],
    };
    this.els.push(el);
  }

  /** The native chart: its plot area (px) is where the page draws the marks it stands for. */
  chart(
    plot: { x: number; y: number; w: number; h: number },
    spec: ChartEl["spec"],
    box = plot
  ): void {
    const b = { x: this.x(box.x), y: this.y(box.y), w: box.w * this.k, h: box.h * this.k };
    this.els.push({
      kind: "chart",
      box: b,
      plot: { x: this.x(plot.x), y: this.y(plot.y), w: plot.w * this.k, h: plot.h * this.k },
      spec,
      marks: [],
    });
  }
}

/**
 * The ink of a native chart's words that the page draws itself (its axes hidden, its values off): the page's, so the
 * file names no colour of its own (pptxgenjs writes black) even where nothing shows, and a reader who turns them on
 * reads them on the ground.
 */
export const hiddenInk = (ink: Color) => ({
  dataLabelColor: hex(ink),
  catAxisLabelColor: hex(ink),
  valAxisLabelColor: hex(ink),
});
