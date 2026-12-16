/**
 * The drawing frame the layout fills: the palette, the elements placed so far, what did not fit
 * (check V6), and the text helpers every block uses. Pure.
 */

import { EXHIBIT_HEADER, TYPE, lineHeight, type Box } from "./geometry.js";
import type { Color, El, NumMark, TextEl, TextRun } from "./elements.js";
import { measure, withFont, wrapRuns, type RunIn } from "./metrics.js";
import type { DeckFrame } from "./deck-frame.js";
import type { Resolved } from "./numbers.js";
import { wordCount, type RText } from "./resolve.js";
import { reconcileHeader } from "./units.js";

export interface DesignPalette {
  paper: Color;
  ink: Color;
  inkMuted: Color;
  inkFaint: Color;
  rule: Color;
  gridline: Color;
  titleInk: Color;
  eyebrowInk: Color;
  accent: Color;
  band: Color;
  bandInk: Color;
  /** Light fill for the takeaway panel and the so-what strip. */
  tint: Color;
  /** Marks that are not the focus. */
  grey: Color;
  series: readonly Color[];
  /**
   * colour-gaps: the chart series from the second on, as a chart on the dark ground draws them (simpleslides
   * assemble.ts darkPalette; the first is the dark lead, the `darkSeriesLead` token), each at least 3:1 on that ground.
   * Absent: the dark ground draws `series` from the second on, as before.
   */
  darkSeries?: readonly Color[];
  forecast: Color;
  rating: Record<"Low" | "Medium" | "High", { bg: Color; fg: Color; mark: Color }>;
  tableRule: Color;
  tableHeadRule: Color;
  tableHeadInk: Color;
  /**
   * The font every text on the slide is set in (the slide theme's). Absent means Arial (DEFAULT_SLIDE_FONT). Text is
   * measured with this font's width table (metrics.ts), Arial's when it has none.
   */
  font?: string;
  /**
   * Lab template-reader only: the width table text is measured with when `font` has none of its own (a template's
   * "Calibri Light" measured as Calibri). Absent on every palette the slide theme gives: measured with `font`'s table.
   */
  measureFont?: string;
  /**
   * Lab template-reader only: the template's own frame (title, eyebrow, rules, footer, cover; deck-frame.ts), drawn in
   * place of classic's furniture. Absent on every palette the slide theme gives: classic furniture, as before.
   */
  frame?: DeckFrame;
  /**
   * The simpleslides (HTML deck) tokens, light and dark grounds: colours by name ("ground", "accentInk",
   * "darkGround" …). The .pptx path ignores them; simpleslides/frame.ts reads them, each falling back to its own.
   */
  slides?: Record<string, Color>;
}

export interface RunData {
  color?: Color;
  num?: NumMark;
}

/**
 * The sizes a block's words are laid out at, in points: its title, its labels (category, value, legend, tick), its unit
 * line, and a chart's one display figure (a donut's centre). What is measured is what is drawn: a page that sets the
 * words in a type of its own (simpleslides' kit steps) lays the block out at those sizes.
 */
export interface BlockSizes {
  title: number;
  label: number;
  unit: number;
  display: number;
}

/** The design library's own sizes (TYPE). */
export const BLOCK_SIZES: BlockSizes = {
  title: TYPE.exhibitTitle,
  label: TYPE.label,
  unit: TYPE.unit,
  display: 16,
};

export class Frame {
  readonly els: El[] = [];
  readonly over: string[] = [];
  readonly notes: string[] = [];
  /** Worked-out figures a drawing adds (a CAGR arrow, growth between bars). */
  readonly calcs: Resolved[] = [];
  /**
   * `marks`: a figure to check prints its "*" (LayoutContext.marks; off for the downloaded file). `type`: the sizes the
   * blocks drawn into it lay their words out at (BlockSizes).
   */
  constructor(
    readonly p: DesignPalette,
    readonly marks = true,
    readonly type: BlockSizes = BLOCK_SIZES
  ) {}
  /** Resolved text as runs, marked as this frame marks (runsOf). */
  runs(t: RText, bold = false, color?: Color): RunIn<RunData>[] {
    return runsOf(t, bold, color, this.marks);
  }
  add<T extends El>(e: T): T {
    this.els.push(e);
    return e;
  }
  overflow(reason: string) {
    if (!this.over.includes(reason)) this.over.push(reason);
  }
  note(text: string) {
    if (!this.notes.includes(text)) this.notes.push(text);
  }
}

export interface TextOpts {
  size: number;
  bold?: boolean;
  color: Color;
  align?: TextEl["align"];
  valign?: TextEl["valign"];
  italic?: boolean;
  tracking?: number;
  /** Most lines allowed (V6); omitted: as many as the box holds. */
  maxLines?: number;
  /** What the text is, for the reason when it does not fit ("Headline"). */
  what?: string;
  /** Code-made text: trimmed to fit instead of reported. */
  trim?: boolean;
  /** Lab frame only: this text's own typeface (a template's heading font); absent: the slide's font. */
  font?: string;
  /** Lab frame only: the width table `font` is measured with; absent: the slide's. */
  measureFont?: string;
}

/** Resolved text as runs: each number kept whole and marked, so the screen can open its source.
 *  `marks` off leaves the "*" off a figure to check (its mark stays in the run's data). */
export function runsOf(t: RText, bold = false, color?: Color, marks = true): RunIn<RunData>[] {
  return t.map((s) =>
    s.kind === "text"
      ? { text: s.text, bold, ...(color ? { data: { color } } : {}) }
      : {
          text: s.num.check && marks ? `${s.num.text}*` : s.num.text,
          bold,
          keep: true,
          data: { ...(color ? { color } : {}), num: { key: s.num.key, check: s.num.check } },
        }
  );
}

export const plainRuns = (text: string, bold = false): RunIn<RunData>[] => [{ text, bold }];

/** One value as a run (a chart label, a table cell, a KPI value). */
export function numRun(r: Resolved, text: string, bold = false, color?: Color): RunIn<RunData> {
  return {
    text,
    bold,
    keep: true,
    data: { ...(color ? { color } : {}), num: { key: r.key, check: r.check } },
  };
}

function toRuns(runs: readonly { text: string; bold?: boolean; data?: RunData }[]): TextRun[] {
  return runs.map((r) => ({
    text: r.text,
    bold: !!r.bold,
    ...(r.data?.color ? { color: r.data.color } : {}),
    ...(r.data?.num ? { num: r.data.num } : {}),
  }));
}

/** Code's own text cut to `max` lines, the last ending in an ellipsis. */
function trimmed(text: string, w: number, size: number, bold: boolean, max: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i]!;
    if (measure(next, size, bold) <= w) {
      cur = next;
      continue;
    }
    if (lines.length === max - 1) {
      let last = cur || words[i]!;
      while (last.length > 1 && measure(`${last}…`, size, bold) > w) last = last.slice(0, -1);
      lines.push(`${last.trimEnd()}…`);
      return lines.join(" ");
    }
    lines.push(cur || words[i]!);
    cur = cur ? words[i]! : "";
  }
  if (cur) lines.push(cur);
  return lines.join(" ");
}

/** A text box: wrapped at the box's width; reports (or, for code's own text, trims) what does not fit. */
export function textBox(f: Frame, box: Box, runsIn: RunIn<RunData>[], o: TextOpts): TextEl {
  if (o.measureFont) {
    const { measureFont, ...rest } = o;
    return withFont(measureFont, () => textBox(f, box, runsIn, rest));
  }
  const lh = lineHeight(o.size);
  let runs = runsIn;
  let lines = wrapRuns(runs, box.w, o.size);
  const room = Math.max(1, Math.floor((box.h + 0.5) / lh));
  const max = Math.min(o.maxLines ?? room, room);
  const tooWide = lines.some((l) => l.width > box.w + 0.5);
  if (lines.length > max || tooWide) {
    if (o.trim) {
      runs = [
        {
          text: trimmed(runs.map((r) => r.text).join(""), box.w, o.size, !!o.bold, max),
          bold: !!o.bold,
        },
      ];
      lines = wrapRuns(runs, box.w, o.size);
    } else {
      const what = o.what ?? "Text";
      if (lines.length > max)
        f.overflow(
          o.maxLines && lines.length > o.maxLines
            ? `${what} runs to ${lines.length} lines (at most ${o.maxLines})`
            : `${what} does not fit its space (${lines.length} lines, room for ${room})`
        );
      else f.overflow(`${what}: a word is wider than its space`);
    }
  }
  return f.add({
    kind: "text",
    box,
    size: o.size,
    lineHeight: lh,
    color: o.color,
    align: o.align ?? "left",
    valign: o.valign ?? "top",
    ...(o.italic ? { italic: true } : {}),
    ...(o.tracking ? { tracking: o.tracking } : {}),
    ...(o.font ? { font: o.font } : {}),
    runs: toRuns(runs.map((r) => (r.keep ? { ...r, text: r.text.replace(/ /g, " ") } : r))),
    lines: lines.map((l) => ({ runs: toRuns(l.runs), width: l.width })),
  });
}

/** Lines `runs` take at `size` in width `w` (to size a box before placing it). */
export function linesFor(runs: RunIn<RunData>[], w: number, size: number): number {
  return wrapRuns(runs, w, size).length;
}

/** The widest line of `runs` unwrapped (a label's natural width). */
export function widthOf(runs: RunIn<RunData>[], size: number): number {
  return wrapRuns(runs, 1e6, size)[0]?.width ?? 0;
}

export function rect(
  f: Frame,
  box: Box,
  fill: Color | undefined,
  extra: Partial<Omit<Extract<El, { kind: "rect" }>, "kind" | "box">> = {}
) {
  return f.add({ kind: "rect", box, ...(fill ? { fill } : {}), ...extra });
}

export function hline(
  f: Frame,
  x1: number,
  x2: number,
  y: number,
  color: Color,
  width = 0.75,
  dash = false
) {
  return f.add({ kind: "line", x1, y1: y, x2, y2: y, color, width, ...(dash ? { dash } : {}) });
}

/** Words over a limit: a V6 reason. */
export function wordLimit(f: Frame, what: string, t: RText | string, max: number) {
  const n = wordCount(t);
  if (n > max) f.overflow(`${what} has ${n} words (at most ${max})`);
}

/** Title and unit line at the top of a block's region; returns where the block's body starts.
 *  The unit is stated once, on the unit line (units.ts): a title that ends with it loses it. */
export function exhibitHeader(
  f: Frame,
  R: Box,
  titleIn: string | undefined,
  unitIn: string | null
): number {
  const p = f.p;
  const { title, unit } =
    titleIn && unitIn ? reconcileHeader(titleIn, unitIn) : { title: titleIn, unit: unitIn };
  if (!title && !unit) return R.y;
  if (title) {
    textBox(f, { x: R.x, y: R.y, w: R.w, h: EXHIBIT_HEADER.titleH }, plainRuns(title, true), {
      size: f.type.title,
      bold: true,
      color: p.ink,
      maxLines: 1,
      what: "Block title",
    });
  }
  if (unit)
    textBox(
      f,
      { x: R.x, y: R.y + (title ? EXHIBIT_HEADER.unitY : 0), w: R.w, h: EXHIBIT_HEADER.unitH },
      plainRuns(unit),
      { size: f.type.unit, color: p.inkMuted, maxLines: 1, trim: true }
    );
  return (
    R.y +
    (title && unit
      ? EXHIBIT_HEADER.plotY
      : title
        ? EXHIBIT_HEADER.titleOnlyY
        : EXHIBIT_HEADER.unitY)
  );
}
