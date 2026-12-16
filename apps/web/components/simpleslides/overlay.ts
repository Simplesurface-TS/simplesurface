/**
 * Editing on the slide (phase 1b): where the overlay's click targets and editor go over the slide's picture.
 *
 * The slide stays a fully sandboxed picture (`sandbox=""`, slide-frame.tsx). The server measured where its page draws
 * each run of words, figure and chart, in the page's own 1280 × 720 pixels (GET …/simpleslides/boxes); the overlay lays
 * its targets over the picture at the picture's scale, in the app's own DOM, never inside the frame.
 *
 * Pure maths, so it is tested at several widths without a browser.
 */

import type { SlideBoxes, SlideRect, SlideRunBox } from "@simplesurface/shared";

/** A box on screen, in CSS pixels from the picture's top-left. */
type ScreenRect = { left: number; top: number; width: number; height: number };

/** A page box at the picture's scale (picture width / 1280). */
export function placeRect(r: SlideRect, scale: number): ScreenRect {
  return { left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale };
}

/**
 * Click targets reach this far past the words on each side (screen px), so a short word is still easy to hit; never
 * so far that they cover a neighbour's words.
 */
export const TARGET_PAD = 2;

/** One click target: a line of one stretch of words (run `k`, stretch `i`), on screen. */
type Target = { k: number; i: number; rect: ScreenRect };

/** Every stretch's lines as click targets, in reading order. */
export function targetsOf(boxes: SlideBoxes, scale: number): Target[] {
  return boxes.runs.flatMap((run) =>
    run.segLines.flatMap((lines, i) =>
      lines.map((l) => {
        const r = placeRect(l, scale);
        return {
          k: run.k,
          i,
          rect: {
            left: r.left - TARGET_PAD,
            top: r.top - TARGET_PAD,
            width: r.width + 2 * TARGET_PAD,
            height: r.height + 2 * TARGET_PAD,
          },
        };
      })
    )
  );
}

/** The smallest text the editor shows, in screen px: below it the picture's own size would be unreadable. */
export const MIN_EDITOR_FONT = 12;
/** The narrowest editor, in screen px. */
export const MIN_EDITOR_WIDTH = 140;

/** Where the editor for a run goes and how big its words are. */
type EditorPlace = {
  left: number;
  top: number;
  width: number;
  /** At least the run's own height; the editor grows down as the words need. */
  minHeight: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  /** Whether the words are drawn larger than the picture's, to stay readable (a small slide). */
  enlarged: boolean;
};

/**
 * The editor over run `run` on a picture `scale` of the page and `layerW` px wide: exactly over the run's words at the
 * picture's size when that is readable; otherwise at MIN_EDITOR_FONT, as wide as it needs (MIN_EDITOR_WIDTH at least),
 * and kept inside the picture's width.
 */
export function editorPlace(run: SlideRunBox, scale: number, layerW: number): EditorPlace {
  const r = placeRect(run.box, scale);
  const size = run.font.size * scale;
  const enlarged = size < MIN_EDITOR_FONT;
  const k = enlarged ? MIN_EDITOR_FONT / size : 1;
  const fontSize = size * k;
  const width = Math.min(
    Math.max(layerW, 0),
    Math.max(r.width * (enlarged ? Math.min(k, 2) : 1), enlarged ? MIN_EDITOR_WIDTH : 0)
  );
  const left = Math.max(0, Math.min(r.left, layerW - width));
  return {
    left,
    top: r.top,
    width,
    minHeight: r.height,
    fontSize,
    lineHeight: run.font.lineHeight * scale * k,
    letterSpacing: run.font.letterSpacing * scale * k,
    enlarged,
  };
}

/**
 * The editor's font list for a deck family: the app already carries the deck's Geist (as its display face) and a mono
 * close to the deck's, so a page family is matched to those first, then the page's own list.
 */
export function editorFamily(family: string): string {
  if (/^\s*["']?Geist\b/i.test(family)) return `var(--ff-display), ${family}`;
  if (/mono/i.test(family)) return `var(--ff-mono), ${family}`;
  return family;
}

/**
 * Whether the measured boxes belong to these runs (the editor's own reading of the same page, words.ts): each measured
 * run the run in its place, with the same words and figures. A renderer may measure the first runs only (one from
 * before the cover's sentence was measured: the cover's title alone); those are typed on the slide and the rest in
 * the list. Anything else and the overlay is not used.
 */
export function boxesMatch(
  boxes: SlideBoxes,
  runs: readonly { k: number; segs: string[]; figs: string[] }[]
): boolean {
  if (!boxes.runs.length || boxes.runs.length > runs.length) return false;
  return runs.slice(0, boxes.runs.length).every((r, idx) => {
    const b = boxes.runs[idx]!;
    return (
      b.k === r.k &&
      b.segs.length === r.segs.length &&
      b.segs.every((s, i) => s === r.segs[i]) &&
      b.figs.length === r.figs.length &&
      b.figs.every((f, i) => f === r.figs[i])
    );
  });
}

/* ── The run's bold and emphasised words, while they are typed ─────────────────────────────────── */

/** Words drawn in their own weight, style and colour, from `from` to `to` of a stretch (a colour of null: the run's). */
export type DrawnMark = {
  from: number;
  to: number;
  weight: number;
  italic: boolean;
  color: string | null;
};

/**
 * A stretch's marks from the page's own tags, when the renderer gave none (one from before marks): bold and strong a
 * bolder weight; emphasis in a title the house's (.ss-title em: weight 600 in the look's accent, which the app does
 * not know, so the run's colour), elsewhere italic. Smaller, raised and lowered words are not marked.
 */
export function marksFromTags(
  tags: readonly { from: number; to: number; tag: string }[],
  font: { weight: number; italic: boolean },
  title: boolean
): DrawnMark[] {
  const out: DrawnMark[] = [];
  for (const { from, to, tag } of tags) {
    const at = { from, to, color: null };
    if (tag === "b" || tag === "strong")
      out.push({ ...at, weight: Math.max(700, font.weight), italic: font.italic });
    else if (tag === "em" && title)
      out.push({ ...at, weight: Math.max(600, font.weight), italic: font.italic });
    else if (tag === "em" || tag === "i") out.push({ ...at, weight: font.weight, italic: true });
  }
  return out;
}

/** A typed change: `was`'s words from `from` to `to` replaced by `now`'s from `at` to `end`. */
type Hunk = { from: number; to: number; at: number; end: number };

/**
 * What changed between two stretches of words, word by word (a longest common run of words, spaces and signs), as the
 * API reads a typed change (hand.ts changesOf): two words changed far apart are two changes.
 */
function hunksOf(was: string, now: string): Hunk[] {
  const tok = (x: string) => x.match(/\s+|[\p{L}\p{N}]+|[\s\S]/gu) ?? [];
  const a = tok(was);
  const b = tok(now);
  if (a.length * b.length > 250_000) return [{ from: 0, to: was.length, at: 0, end: now.length }];
  const w = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i * w + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * w + j + 1]! + 1
          : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
  const out: Hunk[] = [];
  let open: Hunk | null = null;
  let x = 0;
  let y = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      if (open) out.push(open);
      open = null;
      x += a[i]!.length;
      y += b[j]!.length;
      i++;
      j++;
    } else if (j < b.length && (i >= a.length || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      open ??= { from: x, to: x, at: y, end: y };
      y += b[j]!.length;
      open.end = y;
      j++;
    } else {
      open ??= { from: x, to: x, at: y, end: y };
      x += a[i]!.length;
      open.to = x;
      i++;
    }
  }
  if (open) out.push(open);
  return out;
}

const wordChar = (c: string | undefined) => !!c && !/\s/.test(c);

/**
 * Marks of the words as drawn (`was`) carried onto the words as typed (`now`), as the server keeps a change in the
 * element whose words it replaces (hand.ts placeChange): words outside a change keep their marks; words typed over
 * inside a mark take it; letters typed onto a word's end or start go with that word.
 */
export function mapMarks(marks: readonly DrawnMark[], was: string, now: string): DrawnMark[] {
  if (was === now) return [...marks];
  const hunks = hunksOf(was, now);
  const map = (x: number, side: "from" | "to"): number => {
    let shift = 0;
    for (const h of hunks) {
      if (x < h.from) break;
      if (h.from === h.to && x === h.from) {
        // Typed in between: with the word before when it carries it on, else the word after when it runs into it.
        const put = now.slice(h.at, h.end);
        const before = wordChar(was[x - 1]) && wordChar(put[0]);
        const after = !before && wordChar(was[x]) && wordChar(put.at(-1));
        const withBefore = before || (!after && x > 0);
        return side === "to" ? (withBefore ? h.end : h.at) : withBefore ? h.end : h.at;
      }
      if (x === h.from) return h.at;
      if (x < h.to) return side === "from" ? h.at : h.end;
      if (x === h.to) return h.end;
      shift = h.end - h.to;
    }
    return x + shift;
  };
  return (
    marks
      .map((m) => ({ ...m, from: map(m.from, "from"), to: map(m.to, "to") }))
      // A mark left on spaces only marks nothing a reader sees.
      .filter((m) => m.to > m.from && now.slice(m.from, m.to).trim())
  );
}

/** A stretch's words in pieces, each marked or not, in order. */
export function markPieces(
  text: string,
  marks: readonly DrawnMark[]
): { text: string; mark: DrawnMark | null }[] {
  const out: { text: string; mark: DrawnMark | null }[] = [];
  let at = 0;
  for (const m of [...marks].sort((a, b) => a.from - b.from)) {
    const from = Math.max(at, Math.min(m.from, text.length));
    const to = Math.min(m.to, text.length);
    if (to <= from) continue;
    if (from > at) out.push({ text: text.slice(at, from), mark: null });
    out.push({ text: text.slice(from, to), mark: m });
    at = to;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: null });
  return out;
}

/**
 * How a marked piece is drawn under the editor's typed words: its colour and style, and its weight as a stroke that
 * keeps every glyph's width, so the words line up with the caret of the plain box over them.
 */
export function markStyle(
  m: DrawnMark,
  font: { weight: number; italic: boolean; color: string }
): Record<string, string | number> {
  const bolder = Math.max(0, m.weight - font.weight);
  return {
    color: m.color ?? font.color,
    fontStyle: m.italic ? "italic" : "normal",
    ...(bolder
      ? { WebkitTextStroke: `${((bolder / 300) * 0.035).toFixed(3)}em currentColor` }
      : {}),
  };
}
