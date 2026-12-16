/**
 * Editing on the slide: each run of a slide's words, each figure and each chart where the page draws them, measured by
 * the slide renderer (apps/slide-render, POST /measure) so the editor can lay click targets and an editor over the
 * slide's picture. The slide itself stays fully sandboxed.
 *
 * The renderer's answer is read as coming from outside: every number finite and on the page, every colour an rgb()
 * the browser computed, every word a string of bounded length, the alignment and case from their short lists. Anything
 * else and the answer is refused (null): the editor then shows its list, as when the renderer is down.
 *
 * Boxes are kept per page content (the SHA-256 of the deck's stylesheet and the page's HTML), so a slide is measured
 * once per drawing, whoever opens it; a request while the same page is being measured waits for that one.
 */
import crypto from "node:crypto";
import {
  SIMPLESLIDES_PAGE,
  type SlideBoxes,
  type SlideRect,
  type SlideRunBox,
  type SlideRunFont,
  type SlideRunMark,
} from "@simplesurface/shared";

const MAX_RUNS = 400;
const MAX_LINES = 200;
const MAX_WORDS = 4_000;
const MAX_FAMILY = 200;
/** How far past the page a box may reach (a long word, a shadow) before the answer is refused. */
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

function rectsOf(v: unknown): SlideRect[] | null {
  if (!Array.isArray(v) || v.length > MAX_LINES) return null;
  const out = v.map(rectOf);
  return out.every((r): r is SlideRect => !!r) ? out : null;
}

function wordsOf(v: unknown, max = 60): string[] | null {
  return Array.isArray(v) &&
    v.length <= max &&
    v.every((s) => typeof s === "string" && s.length <= MAX_WORDS)
    ? (v as string[])
    : null;
}

const COLOUR =
  /^rgba?\(\s*\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?,\s*\d{1,3}(?:\.\d+)?(?:,\s*(?:0|1|0?\.\d+))?\s*\)$/;
/** A font family list as the browser computed it: names, quotes, commas and spaces only. */
const FAMILY = /^[A-Za-z0-9 _,'"-]+$/;
const ALIGN = new Set<SlideRunFont["align"]>(["left", "center", "right", "justify"]);
const TRANSFORM = new Set<SlideRunFont["transform"]>([
  "none",
  "uppercase",
  "lowercase",
  "capitalize",
]);

function fontOf(v: unknown): SlideRunFont | null {
  const f = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!f) return null;
  const size = num(f.size, 1, 400);
  const lineHeight = num(f.lineHeight, 1, 800);
  const weight = num(f.weight, 1, 1000);
  const letterSpacing = num(f.letterSpacing, -50, 50);
  const ok =
    size !== null &&
    lineHeight !== null &&
    weight !== null &&
    letterSpacing !== null &&
    ALIGN.has(f.align as SlideRunFont["align"]) &&
    TRANSFORM.has(f.transform as SlideRunFont["transform"]) &&
    typeof f.color === "string" &&
    COLOUR.test(f.color) &&
    (f.bg === null || (typeof f.bg === "string" && COLOUR.test(f.bg))) &&
    typeof f.italic === "boolean";
  if (!ok) return null;
  return {
    size,
    lineHeight,
    align: f.align as SlideRunFont["align"],
    color: f.color as string,
    bg: f.bg as string | null,
    // A family list that is not plain names is not copied; the editor's own sans stands in.
    family:
      typeof f.family === "string" && f.family.length <= MAX_FAMILY && FAMILY.test(f.family)
        ? f.family
        : "sans-serif",
    weight,
    italic: f.italic as boolean,
    letterSpacing,
    transform: f.transform as SlideRunFont["transform"],
  };
}

/** A stretch's marks, each inside its words, in order and apart; null when any is not what the renderer writes. */
function marksOf(v: unknown, words: string): SlideRunMark[] | null {
  if (!Array.isArray(v) || v.length > MAX_LINES) return null;
  const out: SlideRunMark[] = [];
  let end = 0;
  for (const m of v as unknown[]) {
    const o = m && typeof m === "object" ? (m as Record<string, unknown>) : null;
    if (!o || !Number.isInteger(o.from) || !Number.isInteger(o.to)) return null;
    const from = o.from as number;
    const to = o.to as number;
    const weight = num(o.weight, 1, 1000);
    if (from < end || to <= from || to > words.length || weight === null) return null;
    if (typeof o.italic !== "boolean" || typeof o.color !== "string" || !COLOUR.test(o.color))
      return null;
    out.push({ from, to, weight, italic: o.italic, color: o.color });
    end = to;
  }
  return out;
}

function runOf(v: unknown): SlideRunBox | null {
  const r = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!r || !Number.isInteger(r.k) || (r.k as number) < 0 || typeof r.title !== "boolean")
    return null;
  const segs = wordsOf(r.segs);
  const figs = wordsOf(r.figs);
  const box = rectOf(r.box);
  const lines = rectsOf(r.lines);
  const font = fontOf(r.font);
  const segLines = Array.isArray(r.segLines) ? r.segLines.map(rectsOf) : null;
  if (!segs || !figs || !box || !lines || !font || !segLines) return null;
  if (!segs.length || segs.length !== figs.length + 1 || segLines.length !== segs.length)
    return null;
  if (!segLines.every((l): l is SlideRect[] => !!l)) return null;
  // Marks are the renderer's since 26 Nov: absent from an older one; present, each stretch's checked like the rest.
  let marks: SlideRunMark[][] | undefined;
  if (r.marks !== undefined) {
    if (!Array.isArray(r.marks) || r.marks.length !== segs.length) return null;
    const read = r.marks.map((m, i) => marksOf(m, segs[i]!));
    if (!read.every((m): m is SlideRunMark[] => !!m)) return null;
    marks = read;
  }
  return {
    k: r.k as number,
    title: r.title,
    segs,
    figs,
    box,
    lines,
    segLines,
    font,
    ...(marks ? { marks } : {}),
  };
}

/** The renderer's boxes for one page, checked; null when any part of them is not what the renderer writes. */
export function readSlideBoxes(v: unknown): SlideBoxes | null {
  const b = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!b || !Array.isArray(b.runs) || !Array.isArray(b.figs) || !Array.isArray(b.charts))
    return null;
  if (b.runs.length > MAX_RUNS || b.figs.length > MAX_RUNS || b.charts.length > 60) return null;
  const runs = b.runs.map(runOf);
  if (!runs.every((r): r is SlideRunBox => !!r)) return null;
  // Places in order from 0, as slideRuns numbers them.
  if (runs.some((r, i) => r.k !== i)) return null;
  const figs: SlideBoxes["figs"] = [];
  for (const f of b.figs as unknown[]) {
    const o = f && typeof f === "object" ? (f as Record<string, unknown>) : null;
    const box = rectOf(o?.box);
    const run = o && Number.isInteger(o.k) ? runs[o.k as number] : undefined;
    if (!o || !box || !run || !Number.isInteger(o.i) || run.figs[o.i as number] === undefined)
      return null;
    if (typeof o.text !== "string" || o.text !== run.figs[o.i as number]) return null;
    const lines = rectsOf(o.lines);
    if (!lines) return null;
    figs.push({ k: o.k as number, i: o.i as number, text: o.text, box, lines });
  }
  const charts: SlideBoxes["charts"] = [];
  for (const c of b.charts as unknown[]) {
    const box = rectOf((c as { box?: unknown } | null)?.box);
    if (!box) return null;
    charts.push({ box });
  }
  return { runs, figs, charts };
}

/* ── Kept per page content ─────────────────────────────────────────── */

/** Pages whose boxes are kept: the most recently used. */
const KEEP = 500;
const kept = new Map<string, SlideBoxes>();
const measuring = new Map<string, Promise<SlideBoxes | null>>();

/** A page's content key: its stylesheet and HTML, as drawn. */
export const pageKey = (css: string, html: string): string =>
  crypto.createHash("sha256").update(css).update("\0").update(html).digest("hex");

/**
 * The boxes of a page drawn with `css`, kept per content; `measure` asked only when they are not kept and no one is
 * measuring that page already. A null answer (renderer down) is not kept, so the next open asks again.
 */
export async function boxesFor(
  css: string,
  html: string,
  measure: (deck: { css: string; slides: { html: string }[] }) => Promise<SlideBoxes[] | null>
): Promise<SlideBoxes | null> {
  const key = pageKey(css, html);
  const hit = kept.get(key);
  if (hit) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  const inflight = measuring.get(key);
  if (inflight) return inflight;
  const run = measure({ css, slides: [{ html }] })
    .then((pages) => {
      const boxes = pages?.[0] ?? null;
      if (boxes) {
        kept.set(key, boxes);
        while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
      }
      return boxes;
    })
    .catch(() => null)
    .finally(() => measuring.delete(key));
  measuring.set(key, run);
  return run;
}

/** Tests: forget every kept page. */
export function resetSlideBoxes(): void {
  kept.clear();
  measuring.clear();
}
