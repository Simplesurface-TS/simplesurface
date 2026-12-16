/**
 * A drawn page's parts where the slide renderer's browser put them (apps/slide-render, POST /layout), read as an
 * answer from outside: every number finite and near the page, every colour an rgb()/rgba() the browser computed, every
 * word a bounded string, every choice from its short list. Anything else and the page is refused (null): the deck's
 * .pptx then lays that page out from its HTML alone, as before the renderer could say. Fields this reader does not know
 * are dropped, so a newer renderer never breaks an older API.
 */
import {
  LAYOUT_SHAPES,
  SIMPLESLIDES_PAGE,
  type DrawnPage,
  type LayoutBox,
  type LayoutCell,
  type LayoutEdge,
  type LayoutFont,
  type LayoutItem,
  type LayoutRun,
  type LayoutShapeForm,
  type LayoutText,
  type SlideRect,
} from "@simplesurface/shared";

const MAX_ITEMS = 2_000;
const MAX_RUNS = 400;
const MAX_LINES = 200;
const MAX_TEXT = 4_000;
const MAX_FAMILY = 120;
/** How far past the page a box may reach before the answer is refused. */
const SLACK = 400;

const num = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi
    ? Math.round(v * 100) / 100
    : null;

function rectOf(v: unknown): SlideRect | null {
  const r = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!r) return null;
  const x = num(r.x, -SLACK, SIMPLESLIDES_PAGE.w + SLACK);
  const y = num(r.y, -SLACK, SIMPLESLIDES_PAGE.h + SLACK);
  const w = num(r.w, 0, SIMPLESLIDES_PAGE.w + 2 * SLACK);
  const h = num(r.h, 0, SIMPLESLIDES_PAGE.h + 2 * SLACK);
  return x === null || y === null || w === null || h === null ? null : { x, y, w, h };
}

const COLOUR =
  /^rgba?\(\s*\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?(?:,\s*(?:0|1|0?\.\d+))?\s*\)$/;
const colour = (v: unknown): string | null =>
  typeof v === "string" && v.length <= 60 && COLOUR.test(v) ? v : null;
/** A face's name: letters, digits, spaces and a few marks only (anything else is the reader's sans). */
const FAMILY = /^[A-Za-z0-9 _-]+$/;
const ALIGN = new Set(["left", "center", "right", "justify"] as const);
const TRANSFORM = new Set(["none", "uppercase", "lowercase", "capitalize"] as const);
const SHIFT = new Set(["none", "super", "sub"] as const);
const ROLE = new Set(["title", "label", "marker", "source", "page", "lead"] as const);
const VALIGN = new Set(["top", "middle", "bottom"] as const);
const SHAPE = new Set<LayoutShapeForm>(LAYOUT_SHAPES);
/** The largest `n` each form takes: a ball's quarters, a grid's columns, a step's point depth in px. */
const SHAPE_N: Record<LayoutShapeForm, number> = {
  ball: 4,
  grid: 12,
  chevron: 400,
  pentagon: 400,
  circle: 0,
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const oneOf = <T extends string>(set: Set<T>, v: unknown): T | null =>
  typeof v === "string" && set.has(v as T) ? (v as T) : null;
const cls = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");

function fontOf(v: unknown): LayoutFont | null {
  const f = obj(v);
  if (!f) return null;
  const size = num(f.size, 0.5, 400);
  const weight = num(f.weight, 1, 1000);
  const letterSpacing = num(f.letterSpacing, -50, 50);
  const color = colour(f.color);
  const transform = oneOf(TRANSFORM, f.transform);
  const shift = oneOf(SHIFT, f.shift ?? "none");
  if (
    size === null ||
    weight === null ||
    letterSpacing === null ||
    !color ||
    !transform ||
    !shift ||
    typeof f.italic !== "boolean"
  )
    return null;
  return {
    family:
      typeof f.family === "string" && f.family.length <= MAX_FAMILY && FAMILY.test(f.family)
        ? f.family
        : "sans-serif",
    size,
    weight,
    italic: f.italic,
    color,
    letterSpacing,
    transform,
    underline: f.underline === true,
    shift,
  };
}

function runsOf(v: unknown): LayoutRun[] | null {
  if (!Array.isArray(v) || v.length > MAX_RUNS) return null;
  const out: LayoutRun[] = [];
  for (const x of v) {
    const r = obj(x);
    const font = fontOf(r?.font);
    if (!r || !font || typeof r.text !== "string" || r.text.length > MAX_TEXT) return null;
    out.push({ text: r.text, font, ...(r.br === true ? { br: true } : {}) });
  }
  return out;
}

function edgeOf(v: unknown): LayoutEdge | undefined {
  if (v === null) return null;
  const e = obj(v);
  const w = num(e?.w, 0, 100);
  const color = colour(e?.color);
  return w === null || !color ? undefined : { w, color };
}
function edgesOf(v: unknown): LayoutBox["edges"] | null {
  const e = obj(v);
  if (!e) return null;
  const t = edgeOf(e.t);
  const r = edgeOf(e.r);
  const b = edgeOf(e.b);
  const l = edgeOf(e.l);
  return t === undefined || r === undefined || b === undefined || l === undefined
    ? null
    : { t, r, b, l };
}

function gradientOf(v: unknown): LayoutBox["gradient"] | undefined {
  if (v === null || v === undefined) return null;
  const g = obj(v);
  const angle = num(g?.angle, -720, 720);
  const stops = Array.isArray(g?.stops) ? g.stops.map(colour) : null;
  return angle === null || !stops || !stops.length || stops.length > 8 || stops.some((s) => !s)
    ? undefined
    : { angle, stops: stops as string[] };
}

function rectsOf(v: unknown): SlideRect[] | null {
  if (!Array.isArray(v) || v.length > MAX_LINES) return null;
  const out = v.map(rectOf);
  return out.every((r): r is SlideRect => !!r) ? out : null;
}

function cellOf(v: unknown): LayoutCell | null {
  const c = obj(v);
  if (!c) return null;
  const box = rectOf(c.box);
  const runs = runsOf(c.runs);
  const align = oneOf(ALIGN, c.align);
  const valign = oneOf(VALIGN, c.valign);
  const lineHeight = num(c.lineHeight, 0.5, 800);
  const edges = edgesOf(c.edges);
  const pad = Array.isArray(c.pad) && c.pad.length === 4 ? c.pad.map((p) => num(p, 0, 400)) : null;
  const colspan = num(c.colspan, 1, 100);
  const rowspan = num(c.rowspan, 1, 100);
  const fill = c.fill === null ? null : colour(c.fill);
  if (
    !box ||
    !runs ||
    !align ||
    !valign ||
    lineHeight === null ||
    !edges ||
    !pad ||
    pad.some((p) => p === null) ||
    colspan === null ||
    rowspan === null ||
    fill === undefined ||
    (c.fill !== null && !fill)
  )
    return null;
  return {
    box,
    colspan: Math.round(colspan),
    rowspan: Math.round(rowspan),
    runs,
    align,
    valign,
    pad: pad as LayoutCell["pad"],
    lineHeight,
    fill,
    edges,
    head: c.head === true,
  };
}

function itemOf(v: unknown): LayoutItem | null {
  const it = obj(v);
  if (!it) return null;
  const box = rectOf(it.box);
  if (!box) return null;
  switch (it.k) {
    case "box": {
      const edges = edgesOf(it.edges);
      const gradient = gradientOf(it.gradient);
      const fill = it.fill === null ? null : colour(it.fill);
      const radius = num(it.radius, 0, 1000);
      if (!edges || gradient === undefined || (it.fill !== null && !fill) || radius === null)
        return null;
      return { k: "box", box, fill, gradient, edges, radius, cls: cls(it.cls) };
    }
    case "text": {
      const lines = rectsOf(it.lines);
      const runs = runsOf(it.runs);
      const align = oneOf(ALIGN, it.align);
      const lineHeight = num(it.lineHeight, 0.5, 800);
      const role = it.role === null ? null : oneOf(ROLE, it.role);
      if (!lines || !runs || !align || lineHeight === null || (it.role !== null && !role))
        return null;
      const out: LayoutText = {
        k: "text",
        box,
        lines,
        align,
        lineHeight,
        nowrap: it.nowrap === true,
        balanced: it.balanced === true,
        clipped: it.clipped === true,
        runs,
        role,
        cls: cls(it.cls),
      };
      return out;
    }
    case "table": {
      if (!Array.isArray(it.cols) || !Array.isArray(it.rows) || it.rows.length > 200) return null;
      const cols = it.cols.map((c) => {
        const o = obj(c);
        const x = num(o?.x, -SLACK, SIMPLESLIDES_PAGE.w + SLACK);
        const w = num(o?.w, 0, SIMPLESLIDES_PAGE.w + SLACK);
        return x === null || w === null ? null : { x, w };
      });
      if (!cols.length || cols.length > 60 || cols.some((c) => !c)) return null;
      const rows: Extract<LayoutItem, { k: "table" }>["rows"] = [];
      for (const r of it.rows) {
        const o = obj(r);
        const rb = rectOf(o?.box);
        const cells = Array.isArray(o?.cells) ? o.cells.map(cellOf) : null;
        if (!rb || !cells || !cells.length || cells.some((c) => !c)) return null;
        rows.push({ box: rb, cells: cells as LayoutCell[] });
      }
      return { k: "table", box, cols: cols as { x: number; w: number }[], rows };
    }
    case "shape": {
      const form = oneOf(SHAPE, it.form);
      const fill = it.fill === null ? null : colour(it.fill);
      const line = edgeOf(it.line);
      // A ball's quarters, a grid's columns, a step's point depth (px); a circle has none.
      const n = form ? num(it.n, 0, SHAPE_N[form]) : null;
      if (!form || (it.fill !== null && !fill) || line === undefined || n === null) return null;
      return { k: "shape", form, box, fill, line, n: Math.round(n), cls: cls(it.cls) };
    }
    case "chart":
      return typeof it.id === "string" && it.id.length <= 64
        ? { k: "chart", id: it.id, box }
        : null;
    case "icon": {
      // W2-B: an icon's box. Its name is checked against the list where it is drawn (export-pptx.ts).
      const color = colour(it.color);
      const stroke = num(it.stroke, 0, 24);
      return typeof it.name === "string" &&
        /^[a-z0-9-]{1,40}$/.test(it.name) &&
        color &&
        stroke !== null
        ? { k: "icon", name: it.name, box, color, stroke }
        : null;
    }
    default:
      return null;
  }
}

/**
 * The renderer's layout of one page, checked; null when any part of it is not what the renderer writes. A drawn shape
 * (W2-C) that is not is left out alone: the page keeps its other items, and the shape's room.
 */
export function readDrawnPage(v: unknown): DrawnPage | null {
  const p = obj(v);
  if (!p || !Array.isArray(p.items) || p.items.length > MAX_ITEMS) return null;
  const ground = colour(p.ground);
  const groundGradient = gradientOf(p.groundGradient);
  if (!ground || groundGradient === undefined) return null;
  // An icon or a shape the API cannot read (a kit's odd colour or stroke) is left off its page, never the page's whole
  // layout; any other item that does not read refuses the page.
  const items = p.items
    .map((x: unknown) => [x, itemOf(x)] as const)
    .filter(([x, it]) => it || (obj(x)?.k !== "icon" && obj(x)?.k !== "shape"))
    .map(([, it]) => it);
  if (!items.every((x): x is LayoutItem => !!x)) return null;
  return { ground, groundGradient, cover: p.cover === true, dark: p.dark === true, items };
}
