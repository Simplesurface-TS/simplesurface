/**
 * Move and resize on a slide (3.5.13), the pure half: where each part of the page is drawn, and where a part being
 * moved or resized snaps to.
 *
 * A part is the title ("t") or a top-level body block ("b1" …): the keys code stamps on the page (API deck.ts
 * withPartKeys), the keys a placement names. Where a part is drawn comes from the boxes the server measured for the
 * stored page (use-slide-boxes.ts): each part's box is the union of its runs of words and its charts, read with the
 * same shared slideRuns over the page's HTML in an inert DOMParser document (words.ts), so a run's place `k` is the
 * place the server measured.
 *
 * Snapping keeps the page tidy: an edge or the centre of the part comes to a guide within SNAP_PX (the page's margins
 * and centre lines, every other part's edges and centre), else its edge comes to the GRID_PX grid. Free (Alt) does
 * neither. A part always stays on the page.
 */

import {
  SIMPLESLIDES_PAGE,
  SIMPLE_PLACE_BOUNDS,
  simpleslidesColumnOf,
  slideRuns,
  type SimplePartPlace,
  type SlideBoxes,
  type SlideRect,
} from "@simplesurface/shared";

/** The grid a part's edge comes to, and how near a guide must be to take it, in page px. */
export const GRID_PX = 8;
export const SNAP_PX = 6;
/** The page's side margins (the house frame lays the body 1152px wide, centred). */
export const MARGIN_X = 64;

export type PartBox = { key: string; box: SlideRect };

const union = (rs: readonly SlideRect[]): SlideRect => {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  const r = Math.max(...rs.map((q) => q.x + q.w));
  const b = Math.max(...rs.map((q) => q.y + q.h));
  return { x, y, w: r - x, h: b - y };
};

/**
 * Each part of a page with where it is drawn: its words' runs and its charts, unioned, in page order (the title first).
 * A part with nothing measured (a picture, an empty block) has no box and is not listed.
 */
export function partBoxes(html: string, boxes: SlideBoxes): PartBox[] {
  if (typeof DOMParser === "undefined" || !html) return [];
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  const title = doc.querySelector("h1.ss-title");
  const body = doc.querySelector("main.ss-body");
  if (!body) return [];
  const reader = {
    kids: (n: Node) => [...n.childNodes],
    text: (n: Node) => (n.nodeType === 3 ? (n.nodeValue ?? "") : null),
    attr: (n: Node, name: string) => (n.nodeType === 1 ? (n as Element).getAttribute(name) : null),
    cls: (n: Node) => (n.nodeType === 1 ? ((n as Element).getAttribute("class") ?? "") : ""),
    tag: (n: Node) => (n.nodeType === 1 ? (n as Element).localName.toLowerCase() : null),
  };
  /** The part an element sits in: the title, or the body block that holds it. */
  const keyOf = (n: Node | null): string | null => {
    const el = n && n.nodeType === 1 ? (n as Element) : (n?.parentElement ?? null);
    if (!el) return null;
    if (title && (el === title || title.contains(el))) return "t";
    return el.closest("[data-part]")?.getAttribute("data-part") ?? null;
  };
  const rects = new Map<string, SlideRect[]>();
  const add = (key: string | null, r: SlideRect | undefined) => {
    if (!key || !r || r.w <= 0 || r.h <= 0) return;
    rects.set(key, [...(rects.get(key) ?? []), r]);
  };
  for (const run of slideRuns<Node>([title, body], reader))
    add(keyOf(run.parent), boxes.runs[run.k]?.box);
  // The renderer lists charts in page order, the title's first (measure.ts findCharts).
  const charts = [
    ...(title ? [...title.querySelectorAll("[data-chart]")] : []),
    ...body.querySelectorAll("[data-chart]"),
  ];
  charts.forEach((el, i) => add(keyOf(el), boxes.charts[i]?.box));
  const order = (k: string) => (k === "t" ? 0 : Number(k.slice(1)));
  return [...rects.entries()]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([key, rs]) => ({ key, box: union(rs) }));
}

/** W2-A: the body's column on a page, from its section's classes (shared simpleslidesColumnOf). */
export function columnOf(html: string): { x: number; w: number } {
  if (typeof DOMParser === "undefined" || !html) return simpleslidesColumnOf("");
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}`, "text/html");
  return simpleslidesColumnOf(doc.querySelector("section.ss-slide")?.getAttribute("class") ?? "");
}

/** The lines a part may snap to: the page's margins and centre lines, and every other part's edges and centre. */
export type Guides = { xs: number[]; ys: number[] };

export function guidesFor(
  others: readonly SlideRect[],
  /** W2-A: the body's column on this page (a Style's rail or panel moves it); absent: the house frame's margins. */
  column?: { x: number; w: number }
): Guides {
  const { w: W, h: H } = SIMPLESLIDES_PAGE;
  const left = column?.x ?? MARGIN_X;
  const right = column ? column.x + column.w : W - MARGIN_X;
  const xs = [0, left, W / 2, right, W];
  const ys = [0, H / 2, H];
  for (const r of others) {
    xs.push(r.x, r.x + r.w / 2, r.x + r.w);
    ys.push(r.y, r.y + r.h / 2, r.y + r.h);
  }
  return { xs, ys };
}

/** The guide nearest any of `at` (a part's edges and centre), within SNAP_PX: the shift to it and the guide. */
function nearest(
  at: readonly number[],
  lines: readonly number[]
): { d: number; line: number } | null {
  let best: { d: number; line: number } | null = null;
  for (const a of at)
    for (const l of lines) {
      const d = l - a;
      if (Math.abs(d) <= SNAP_PX && (!best || Math.abs(d) < Math.abs(best.d)))
        best = { d, line: l };
    }
  return best;
}

const grid = (v: number) => Math.round(v / GRID_PX) * GRID_PX;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Where a snap put a part, and the guides it took (drawn while dragging). */
export type Snapped = { rect: SlideRect; lines: { x: number[]; y: number[] } };

/**
 * A part moved to `r` (its box shifted by the drag): its left, centre or right to the nearest guide, else its left edge
 * to the grid; the same for its top, middle and bottom. `free` (Alt): exactly where it was dragged. Kept on the page.
 */
export function snapMove(r: SlideRect, g: Guides, free = false): Snapped {
  const { w: W, h: H } = SIMPLESLIDES_PAGE;
  let { x, y } = r;
  const lines = { x: [] as number[], y: [] as number[] };
  if (!free) {
    const sx = nearest([x, x + r.w / 2, x + r.w], g.xs);
    if (sx) {
      x += sx.d;
      lines.x.push(sx.line);
    } else x = grid(x);
    const sy = nearest([y, y + r.h / 2, y + r.h], g.ys);
    if (sy) {
      y += sy.d;
      lines.y.push(sy.line);
    } else y = grid(y);
  }
  return { rect: { ...r, x: clamp(x, 0, W - r.w), y: clamp(y, 0, H - r.h) }, lines };
}

/**
 * A part resized from its right edge to width `w`: its right edge to the nearest guide, else its width to the grid;
 * never narrower than a placement may be, nor past the page's right edge. `free` (Alt): exactly as dragged.
 */
export function snapResize(r: SlideRect, w: number, g: Guides, free = false): Snapped {
  const lines = { x: [] as number[], y: [] as number[] };
  let width = w;
  if (!free) {
    const s = nearest([r.x + w], g.xs);
    if (s) {
      width += s.d;
      lines.x.push(s.line);
    } else width = grid(width);
  }
  const max = Math.min(SIMPLE_PLACE_BOUNDS.maxW, SIMPLESLIDES_PAGE.w - r.x);
  return { rect: { ...r, w: clamp(width, SIMPLE_PLACE_BOUNDS.minW, max) }, lines };
}

/**
 * The placement a part takes when it is drawn at `to` instead of `from` (its box as measured now, with `now` its
 * placement now): the shift adds to the one it has; a resize sets its width. Whole pixels, as the server keeps them.
 */
export function placeAfter(
  now: SimplePartPlace | undefined,
  from: SlideRect,
  to: SlideRect,
  resized: boolean
): SimplePartPlace {
  const dx = Math.round((now?.dx ?? 0) + to.x - from.x);
  const dy = Math.round((now?.dy ?? 0) + to.y - from.y);
  const w = resized ? Math.round(to.w) : now?.w;
  return { dx, dy, ...(w !== undefined ? { w } : {}) };
}
