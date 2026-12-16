/**
 * A deck's slide placed from the browser's own layout of its page (the slide renderer's POST /layout): every box, block
 * of words, table and chart sits where the PDF has it, in the faces, sizes and colours the browser computed. Words are
 * text, tables are tables, a chart is a native chart when code has its values (its picture, or its words, when not).
 *
 *   boxes   a fill (a gradient's colours too) and its edges: a hairline is a thin filled rectangle, a box drawn all
 *           round in one colour is the shape's own outline;
 *   words   one text box per block, at its content box, with its line height exact; lines the browser balanced (a
 *           title) keep the browser's breaks, so they break where the page does whatever face stands in;
 *   title   the page's title goes in the layout's title placeholder (the outline, "Go to slide", a screen reader);
 *   page    the page mark's number is PowerPoint's slide number field, so it follows the slide when it moves;
 *   shapes  a drawn shape is a preset shape: a ball a ring and a pie (a full one a disc), a step a chevron or a
 *           pentagon with the page's point depth, a circle an ellipse, a hairline grid its column lines. Never a picture.
 *
 * Nothing on the page runs: the layout is data the renderer measured, read by lib/slide-layout.ts.
 */
import type {
  DrawnPage,
  LayoutBox,
  LayoutCell,
  LayoutEdge,
  LayoutFont,
  LayoutRun,
  LayoutShape,
  LayoutText,
  SlideRect,
} from "@simplesurface/shared";
import type pptxgenModule from "pptxgenjs";

type Slide = pptxgenModule.Slide;
type TextProps = pptxgenModule.TextProps;

const PX_PER_IN = 96;
export const inch = (px: number) => Math.round((px / PX_PER_IN) * 10000) / 10000;
export const pt = (px: number) => Math.round(px * 0.75 * 100) / 100;

/** A colour as PowerPoint takes it ("1A2B3C") and its transparency (0–100), from the browser's rgb()/rgba(). */
export function colourOf(c: string): { hex: string; transparency: number } {
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i.exec(c);
  if (!m) return { hex: "000000", transparency: 0 };
  const hex = [m[1], m[2], m[3]]
    .map((n) =>
      Math.max(0, Math.min(255, Math.round(Number(n))))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")
    .toUpperCase();
  const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
  return { hex, transparency: Math.round((1 - a) * 100) };
}

/** What the slide drawer keeps across a deck: gradients to write after pptxgenjs, by the shape's name. */
export type PlacedDeck = {
  gradients: Map<string, { angle: number; stops: string[] }>;
  /** Each slide's title line height (pt), by slide number: pptxgenjs drops it from a placeholder's paragraph. */
  titleSpacing: Map<number, number>;
  /**
   * Each slide's title box and wrap, by slide number (textFrame): pptxgenjs gives every title on a master the master's
   * box (as tall as its tallest title) and one body (the last slide's wrap wins), so the file sets each slide's own.
   */
  titleFrames: Map<number, { box: SlideRect; wrap: boolean }>;
};

/** The text in the case the page draws it. */
function cased(text: string, t: LayoutFont["transform"]): string {
  if (t === "uppercase") return text.toUpperCase();
  if (t === "lowercase") return text.toLowerCase();
  if (t === "capitalize")
    return text.replace(/(^|\s)(\p{L})/gu, (_, s: string, c: string) => s + c.toUpperCase());
  return text;
}

/** The marker the page number's run carries until the file is written (export-pptx.ts turns it into a field). */
export const SLIDE_NUMBER_MARK = "⁣#⁣";

function runProps(r: LayoutRun, slideNumber: number | null): TextProps {
  const c = colourOf(r.font.color);
  let text = cased(r.text, r.font.transform);
  // The page's own number, in the page mark ("03" of "03 / 11") and the label row ("03"), and nowhere else (a figure
  // that happens to equal it stays a figure): the slide number field.
  const own = slideNumber !== null ? /^(\s*)0*(\d{1,3})(?=\s*(?:\/|$))/.exec(text) : null;
  if (own && Number(own[2]) === slideNumber)
    text = `${own[1]}${SLIDE_NUMBER_MARK}${text.slice(own[0].length)}`;
  return {
    text,
    options: {
      fontFace: r.font.family,
      fontSize: pt(r.font.size),
      bold: r.font.weight >= 600,
      italic: r.font.italic,
      color: c.hex,
      ...(c.transparency ? { transparency: c.transparency } : {}),
      ...(r.font.letterSpacing ? { charSpacing: pt(r.font.letterSpacing) } : {}),
      ...(r.font.underline ? { underline: { style: "sng" as const } } : {}),
      ...(r.font.shift === "super" ? { superscript: true } : {}),
      ...(r.font.shift === "sub" ? { subscript: true } : {}),
      ...(r.br ? { softBreakBefore: true } : {}),
    } as TextProps["options"],
  };
}

/** A block's runs as pptxgenjs text: one paragraph, its breaks soft (a <br>, or a line the browser balanced). */
function textRuns(runs: LayoutRun[], slideNumber: number | null): TextProps[] {
  const kept = runs.filter((r) => r.text || r.br);
  // Only the block's first run can be the page's number ("03" before the label, "03 / 11" in the foot).
  const out = kept.map((r, i) => runProps(r, i === 0 ? slideNumber : null));
  // A soft break needs words after it on the same run; a first run never breaks.
  if (out[0]?.options) delete (out[0].options as { softBreakBefore?: boolean }).softBreakBefore;
  return out;
}

/** The box a block's words are set in: its content box, at least as tall as its lines. */
function textRect(t: LayoutText): SlideRect {
  const bottom = Math.max(t.box.y + t.box.h, ...t.lines.map((l) => l.y + l.h));
  const right = Math.max(t.box.x + t.box.w, ...t.lines.map((l) => l.x + l.w));
  let x = t.box.x;
  let w = right - x;
  // Words that never wrap: room on the side away from their alignment, so a face a little wider never cuts them.
  if (t.nowrap) {
    const spare = Math.max(8, w * 0.25);
    if (t.align === "right") x -= spare;
    else if (t.align === "center") x -= spare / 2;
    w += spare;
  } else w += 1;
  return { x, y: t.box.y, w, h: bottom - t.box.y };
}

const valignOf = (v: LayoutCell["valign"]) => (v === "middle" ? "middle" : v);

/** How many lines the browser set a block's words on: its line boxes, a raised or smaller run's in its line's. */
function lineCount(t: LayoutText): number {
  const mids = t.lines.map((l) => l.y + l.h / 2).sort((a, z) => a - z);
  let n = 0;
  let row = -Infinity;
  for (const m of mids)
    if (m > row + t.lineHeight / 2) {
      n++;
      row = m;
    }
  return n;
}

/** The most room (px) a wrapping body block gains past the browser's width (textFrame, M1). */
const BODY_SPARE = 6;

/**
 * How a block of words sits in the file: its box, and whether it wraps there and shrinks when it overflows. A body
 * block wraps in a box a little wider than the browser's (M1, below). A balanced
 * block (a title) keeps the lines the browser set it on, in a box as tall as they are (S6: a title that wrapped once
 * more in PowerPoint or LibreOffice ran into the body under it):
 *   - its runs carry the browser's breaks; when all of them are there (one fewer than its lines) the box never wraps
 *     again, and has a twentieth more room on the side away from its alignment, for a face a little wider;
 *   - LibreOffice wraps a title placeholder whatever it says, so the box also shrinks its words when they overflow it;
 *   - when the breaks disagree with the lines (a renderer from before a superscript was read on its line, a break
 *     inside a word), the words wrap in the box, and shrink.
 */
export function textFrame(t: LayoutText): { box: SlideRect; wrap: boolean; shrink: boolean } {
  const r = textRect(t);
  const box = { x: r.x, y: r.y, w: Math.max(4, r.w), h: Math.max(4, r.h) };
  if (t.nowrap) return { box, wrap: false, shrink: false };
  // Justified words keep the browser's width: every full line would stretch to the wider box.
  if (!t.balanced && t.align === "justify") return { box, wrap: true, shrink: false };
  if (!t.balanced) {
    // before-live-1 (M1): a body block's box was exactly the browser's width, so a line the browser set with under a
    // pixel to spare wrapped in LibreOffice or PowerPoint (their metrics round a little wider) and ran into the line
    // under it. A fiftieth more room, at most BODY_SPARE px, on the side away from its alignment: a wider box never
    // breaks a line earlier, so no block gains a line (no new overflow down the page; one with narrower metrics may
    // lose one), and the words reach at most
    // BODY_SPARE past the browser's box, less than the narrowest gap between two blocks side by side (12px).
    const spare = Math.min(BODY_SPARE, box.w * 0.02);
    if (t.align === "right") box.x -= spare;
    else if (t.align === "center") box.x -= spare / 2;
    box.w += spare;
    return { box, wrap: true, shrink: false };
  }
  // Two px more than its lines, as the master's box had: rounding never shrinks a title that fits.
  box.h += 2;
  // The breaks the file writes (textRuns): a first run never breaks.
  const breaks = t.runs
    .filter((x) => x.text || x.br)
    .slice(1)
    .filter((x) => x.br).length;
  if (breaks + 1 !== lineCount(t)) return { box, wrap: true, shrink: true };
  const spare = box.w * 0.05;
  if (t.align === "right") box.x -= spare;
  else if (t.align === "center") box.x -= spare / 2;
  box.w += spare;
  return { box, wrap: false, shrink: true };
}

/** One block of words as a text box (or the title placeholder). */
export function drawText(
  slide: Slide,
  t: LayoutText,
  opts: { slideNumber: number | null; placeholder?: string }
): void {
  const numbered = t.role === "page" || t.role === "label";
  const runs = textRuns(t.runs, numbered ? opts.slideNumber : null);
  if (!runs.length || !runs.some((r) => (r.text ?? "").trim())) return;
  const f = textFrame(t);
  slide.addText(runs, {
    x: inch(f.box.x),
    y: inch(f.box.y),
    w: inch(f.box.w),
    h: inch(f.box.h),
    margin: 0,
    valign: "top",
    align: t.align,
    wrap: f.wrap,
    fit: f.shrink ? "shrink" : "none",
    lineSpacing: pt(t.lineHeight),
    paraSpaceBefore: 0,
    paraSpaceAfter: 0,
    ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
  });
}

/** The same colour and width on every side. */
const sameAround = (e: LayoutBox["edges"]) =>
  !!e.t && [e.r, e.b, e.l].every((x) => x && x.w === e.t!.w && x.color === e.t!.color);

/** A painted box: its fill (or gradient), then each edge it draws. */
export function drawBox(slide: Slide, b: LayoutBox, deck: PlacedDeck): void {
  const { x, y, w, h } = b.box;
  const round = b.radius > 0.5;
  const outline = sameAround(b.edges) ? b.edges.t : null;
  if (b.fill || b.gradient || outline) {
    const fill = b.gradient ? colourOf(b.gradient.stops[0]!) : b.fill ? colourOf(b.fill) : null;
    const name = b.gradient ? `ss-grad-${deck.gradients.size + 1}` : undefined;
    if (name && b.gradient) deck.gradients.set(name, b.gradient);
    const line = outline ? colourOf(outline.color) : null;
    slide.addShape(round ? "roundRect" : "rect", {
      x: inch(x),
      y: inch(y),
      w: inch(Math.max(0.5, w)),
      h: inch(Math.max(0.5, h)),
      fill: fill
        ? { color: fill.hex, ...(fill.transparency ? { transparency: fill.transparency } : {}) }
        : { type: "none" },
      line: line ? { color: line.hex, width: pt(outline!.w) } : { type: "none" },
      ...(round ? { rectRadius: Math.min(0.5, b.radius / Math.max(1, Math.min(w, h))) } : {}),
      ...(name ? { objectName: name } : {}),
    } as never);
  }
  if (outline) return;
  const edge = (e: LayoutEdge, r: SlideRect) => {
    if (!e) return;
    const c = colourOf(e.color);
    slide.addShape("rect", {
      x: inch(r.x),
      y: inch(r.y),
      w: inch(Math.max(0.5, r.w)),
      h: inch(Math.max(0.5, r.h)),
      fill: { color: c.hex, ...(c.transparency ? { transparency: c.transparency } : {}) },
      line: { type: "none" },
    } as never);
  };
  const e = b.edges;
  edge(e.t, { x, y, w, h: e.t?.w ?? 0 });
  edge(e.b, { x, y: y + h - (e.b?.w ?? 0), w, h: e.b?.w ?? 0 });
  edge(e.l, { x, y, w: e.l?.w ?? 0, h });
  edge(e.r, { x: x + w - (e.r?.w ?? 0), y, w: e.r?.w ?? 0, h });
}

/** A harvey ball's filled part, clockwise from twelve o'clock (PowerPoint's pie: degrees clockwise from three). */
const BALL_PIE: Record<number, [number, number]> = { 1: [270, 0], 2: [270, 90], 3: [270, 180] };

/**
 * A drawn shape (W2-C) as PowerPoint's own preset geometry, never a picture: a ball is a ring (`ellipse`) with its
 * filled part a `pie` (a full ball a filled `ellipse`), a step a `chevron` or `homePlate`, a disc an `ellipse`, a grid
 * its hairlines (`line`) at each column's edge.
 */
export function drawShape(slide: Slide, s: LayoutShape): void {
  const { x, y, w, h } = s.box;
  const at = { x: inch(x), y: inch(y), w: inch(Math.max(0.5, w)), h: inch(Math.max(0.5, h)) };
  const fillOf = (c: string | null) => {
    if (!c) return { type: "none" as const };
    const f = colourOf(c);
    return { color: f.hex, ...(f.transparency ? { transparency: f.transparency } : {}) };
  };
  // An outline is drawn on the shape's edge, half inside it: a ring's box is the border's middle, as the page draws it.
  const ringed = (e: LayoutEdge) => {
    const i = e ? e.w / 2 : 0;
    return {
      x: inch(x + i),
      y: inch(y + i),
      w: inch(Math.max(0.5, w - 2 * i)),
      h: inch(Math.max(0.5, h - 2 * i)),
    };
  };
  const lineOf = (e: LayoutEdge) => {
    if (!e) return { type: "none" as const };
    const c = colourOf(e.color);
    return {
      color: c.hex,
      width: pt(e.w),
      ...(c.transparency ? { transparency: c.transparency } : {}),
    };
  };
  switch (s.form) {
    case "ball": {
      // The ring's inside: the filled part sits within the line, as the page's border box holds it.
      const inset = s.line ? s.line.w : 0;
      const inner = {
        x: inch(x + inset),
        y: inch(y + inset),
        w: inch(Math.max(0.5, w - 2 * inset)),
        h: inch(Math.max(0.5, h - 2 * inset)),
      };
      const pie = BALL_PIE[s.n];
      if (s.n >= 4)
        slide.addShape("ellipse", {
          ...inner,
          fill: fillOf(s.fill),
          line: { type: "none" },
        } as never);
      else if (pie)
        slide.addShape("pie", {
          ...inner,
          fill: fillOf(s.fill),
          line: { type: "none" },
          angleRange: pie,
        } as never);
      slide.addShape("ellipse", {
        ...ringed(s.line),
        fill: { type: "none" },
        line: lineOf(s.line),
      } as never);
      return;
    }
    case "chevron":
    case "pentagon":
      // The point's depth (`n`, px) is the preset's one adjustment, as pptxgenjs writes it from rectRadius.
      slide.addShape(s.form === "chevron" ? "chevron" : "homePlate", {
        ...at,
        fill: fillOf(s.fill),
        line: { type: "none" },
        ...(s.n > 0 ? { rectRadius: inch(s.n) } : {}),
      } as never);
      return;
    case "circle":
      slide.addShape("ellipse", {
        ...ringed(s.line),
        fill: fillOf(s.fill),
        line: lineOf(s.line),
      } as never);
      return;
    case "grid": {
      const n = Math.max(1, s.n);
      for (let i = 0; i <= n; i++)
        slide.addShape("line", {
          x: inch(x + Math.min(w - (s.line?.w ?? 1), (w * i) / n)),
          y: inch(y),
          w: 0,
          h: inch(h),
          line: lineOf(s.line),
        } as never);
      return;
    }
  }
}

type Border = pptxgenModule.BorderProps;
const border = (e: LayoutEdge): Border =>
  e ? { type: "solid", pt: pt(e.w), color: colourOf(e.color).hex } : { type: "none" };

/**
 * A cell's padding (t, r, b, l) as the file sets it (M1, as textFrame's body spare): the cell's width is the table's
 * grid, so its words get their room from the padding on the side away from their alignment, a fiftieth of the cell's
 * width and at most 4px (never more than that padding). A word the browser set in a cell with under a pixel to spare
 * ("Competition" in Ledger's scorecard) broke inside itself in LibreOffice. The words stay inside the cell; no rule
 * or column moves. Justified words keep the browser's padding.
 */
export function cellPad(
  c: Pick<LayoutCell, "pad" | "align" | "box">
): [number, number, number, number] {
  const [t, r, b, l] = c.pad;
  if (c.align === "justify") return [t, r, b, l];
  const room = Math.min(CELL_SPARE, c.box.w * 0.02);
  if (c.align === "right") return [t, r, b, l - Math.min(l, room)];
  if (c.align === "center") return [t, r - Math.min(r, room / 2), b, l - Math.min(l, room / 2)];
  return [t, r - Math.min(r, room), b, l];
}

/** The most room (px) a table cell's words gain from its padding (cellPad, M1). */
const CELL_SPARE = 4;

/** A table where the browser drew it: its columns' widths, each row's height, each cell's padding, fill and rules. */
export function drawTable(
  slide: Slide,
  t: Extract<DrawnPage["items"][number], { k: "table" }>
): void {
  const edges = t.cols.map((c) => c.x);
  const colOf = (x: number) => {
    let best = 0;
    for (let i = 0; i < edges.length; i++)
      if (Math.abs(edges[i]! - x) < Math.abs(edges[best]! - x)) best = i;
    return best;
  };
  const rows: pptxgenModule.TableRow[] = t.rows.map((row) =>
    row.cells.map((c) => {
      const runs = textRuns(c.runs, null);
      const span = Math.max(1, Math.min(c.colspan, t.cols.length - colOf(c.box.x)));
      return {
        text: runs.length ? runs : "",
        options: {
          align: c.align,
          valign: valignOf(c.valign),
          margin: cellPad(c).map(inch) as [number, number, number, number],
          lineSpacing: pt(c.lineHeight),
          ...(span > 1 ? { colspan: span } : {}),
          ...(c.rowspan > 1 ? { rowspan: c.rowspan } : {}),
          ...(c.fill ? { fill: { color: colourOf(c.fill).hex } } : {}),
          border: [border(c.edges.t), border(c.edges.r), border(c.edges.b), border(c.edges.l)] as [
            Border,
            Border,
            Border,
            Border,
          ],
          // A cell with no words still sets its size.
          ...(runs.length
            ? {}
            : { fontSize: pt(c.lineHeight / 1.4), fontFace: c.runs[0]?.font.family }),
        },
      } as pptxgenModule.TableCell;
    })
  );
  slide.addTable(rows, {
    x: inch(t.box.x),
    y: inch(t.box.y),
    w: inch(t.cols.reduce((a, c) => a + c.w, 0)),
    colW: t.cols.map((c) => inch(c.w)),
    rowH: t.rows.map((r) => inch(r.box.h)),
    autoPage: false,
  });
}

/** The page's title: the browser's title block (the label row's and the title's words never mix). */
export const titleOf = (page: DrawnPage): LayoutText | null =>
  (page.items.find((i) => i.k === "text" && i.role === "title") as LayoutText | undefined) ?? null;

/** Every word the page shows, in order: what the file must hold, no more and no less (the fidelity check). */
export function pageWords(page: DrawnPage): string[] {
  const out: string[] = [];
  const add = (runs: LayoutRun[]) =>
    out.push(
      ...runs
        .map((r) => (r.br ? " " : "") + cased(r.text, r.font.transform))
        .join("")
        .split(/\s+/)
        .filter(Boolean)
    );
  for (const it of page.items) {
    if (it.k === "text") add(it.runs);
    else if (it.k === "table") for (const row of it.rows) for (const c of row.cells) add(c.runs);
  }
  return out;
}
