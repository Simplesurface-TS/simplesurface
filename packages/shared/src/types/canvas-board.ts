/**
 * The canvas as Moe sees and changes it (C2): who made a block, its title and first line, the hash that says whether
 * it changed since Moe read it, and where a new block goes so it sits beside what it relates to and on top of nothing.
 * Pure, so the API (the board Moe reads, the change check) and the web (applying Moe's changes, placing its blocks)
 * agree by construction.
 */
import type { CanvasBlock } from "./canvas.js";
import { computeSourceHash } from "./block-context.js";

/**
 * A block Moe made carries the chat it came from (`data.sessionId`, set when Moe places it). A picture the analyst put
 * on the canvas from the chat has only `data.chatLink` (for "Find in chat"), so it is still the analyst's.
 */
export function blockMadeByMoe(block: Pick<CanvasBlock, "data">): boolean {
  const sessionId = (block.data as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" && sessionId.length > 0;
}

/**
 * A copy the analyst makes of a block (duplicate) is the analyst's: it drops the chat it came from, so Moe treats it
 * as the analyst's block and it shows no Moe chip, and the ask it answered (C3), so a copy of a draft is no draft.
 */
export function asAnalystCopy<
  B extends Pick<CanvasBlock, "data"> & Pick<Partial<CanvasBlock>, "ask">,
>(block: B): B {
  if (!blockMadeByMoe(block) && !block.ask) return block;
  const data = { ...block.data } as Record<string, unknown>;
  delete data.sessionId;
  delete data.sourceMessageSequenceNum;
  const copy = { ...block, data } as B;
  delete copy.ask;
  return copy;
}

/** The block's own title (or a group's label), "" when it has none. */
export function blockTitle(block: Pick<CanvasBlock, "data">): string {
  const d = block.data as { title?: unknown; label?: unknown };
  const t = typeof d.title === "string" ? d.title : typeof d.label === "string" ? d.label : "";
  return t.trim();
}

/** Markup to plain lines: block-level tags end a line, the rest drop out. */
function htmlToLines(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, "&");
}

/** The block's content as Moe reads it in one line: prose's first line, a table's columns and size, and so on. */
function contentLine(block: CanvasBlock): string {
  const d = block.data;
  switch (d.type) {
    case "text":
      return htmlToLines(d.content ?? "");
    case "note":
    case "code":
      return d.content ?? "";
    case "table": {
      const cols = (d.columns ?? []).map((c) => c.name).join(", ");
      const rows = (d.rows ?? []).length;
      return `${rows} row${rows === 1 ? "" : "s"}; columns: ${cols}`;
    }
    case "image":
      return d.alt ? `Picture: ${d.alt}` : "A picture";
    case "chart":
      return `A ${d.kind} chart of ${(d.series ?? []).map((s) => s.name).join(", ")}`;
    case "group":
      return `A group of ${(d.childIds ?? []).length} blocks`;
    default:
      return "";
  }
}

/** The block's first line of content as plain text, cut to `max` characters. */
export function blockFirstLine(block: CanvasBlock, max = 100): string {
  const title = blockTitle(block);
  const line =
    contentLine(block)
      .split("\n")
      .map((l) =>
        l
          .replace(/\s+/g, " ")
          .replace(/^#+\s*/, "")
          .trim()
      )
      .find((l) => l && l !== title) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * What the block says, as plain text on one line (its lines joined by " / "), without its title, cut to `max`
 * characters. The board Moe reads carries this, so a note or a paragraph reaches Moe whole up to the cap, not only its
 * first line: Moe cannot shorten or answer about words it never saw.
 */
export function blockText(block: CanvasBlock, max: number): string {
  const title = blockTitle(block);
  const lines = contentLine(block)
    .split("\n")
    .map((l) =>
      l
        .replace(/\s+/g, " ")
        .replace(/^#+\s*/, "")
        .trim()
    )
    .filter(Boolean);
  if (lines[0] === title) lines.shift();
  const text = lines.join(" / ");
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** JSON with sorted keys, so the same block always hashes the same on the server and in the browser. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * What the block holds and where it sits, hashed. A change of content, title, size or place changes it; the summary a
 * background job writes onto a block (data.summary) and the edit time do not.
 */
export function blockHash(block: CanvasBlock): string {
  const { summary: _summary, ...data } = block.data as unknown as Record<string, unknown>;
  return computeSourceHash(
    stableJson({
      type: block.type,
      data,
      at: [block.x, block.y, block.width, block.height].map((n) => Math.round(n)),
    })
  );
}

/* ── Placement ── */

export type Rect = { x: number; y: number; width: number; height: number };

/** The space kept between blocks. */
export const PLACEMENT_GAP = 32;

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Where a block of `size` goes: beside `anchor` (right of it, then below, left, above, then further out along those
 * sides), never overlapping any of `blocks`; the closest free spot to the anchor wins. With no anchor it goes beside
 * the most recently made block. When every nearby spot is taken it goes below the lowest block, which is always free.
 */
export function placeNear(
  size: { width: number; height: number },
  blocks: readonly Rect[],
  anchor?: Rect | null,
  gap = PLACEMENT_GAP
): { x: number; y: number } {
  const { width, height } = size;
  const at = anchor ?? null;
  if (!at) {
    if (!blocks.length) return { x: 200, y: 200 };
    const last = blocks[blocks.length - 1]!;
    return placeNear(size, blocks, last, gap);
  }
  // Each block, grown by half the gap on every side, must not touch the new one (grown the same): a full gap between.
  const grow = (r: Rect): Rect => ({
    x: r.x - gap / 2,
    y: r.y - gap / 2,
    width: r.width + gap,
    height: r.height + gap,
  });
  const taken = blocks.map(grow);
  const free = (x: number, y: number) =>
    !taken.some((b) => rectsOverlap(grow({ x, y, width, height }), b));

  const right = at.x + at.width + gap;
  const left = at.x - width - gap;
  const below = at.y + at.height + gap;
  const above = at.y - height - gap;
  const candidates: { x: number; y: number }[] = [
    { x: right, y: at.y },
    { x: at.x, y: below },
    { x: left, y: at.y },
    { x: at.x, y: above },
  ];
  // Further out along each side, in steps of the new block's own size.
  for (let k = 1; k <= 12; k++) {
    const dy = k * (height + gap);
    const dx = k * (width + gap);
    candidates.push(
      { x: right, y: at.y + dy },
      { x: right, y: at.y - dy },
      { x: at.x + dx, y: below },
      { x: at.x - dx, y: below },
      { x: left, y: at.y + dy },
      { x: at.x + dx, y: above },
      { x: right + dx, y: at.y },
      { x: at.x, y: below + dy }
    );
  }
  const cx = at.x + at.width / 2;
  const cy = at.y + at.height / 2;
  const dist = (p: { x: number; y: number }) =>
    Math.hypot(p.x + width / 2 - cx, p.y + height / 2 - cy);
  // Right, below, left, above: the first of those that is free.
  for (const p of candidates.slice(0, 4)) if (free(p.x, p.y)) return p;
  // Else the free spot farther out that is closest to the anchor.
  let best: { x: number; y: number; score: number } | undefined;
  for (const p of candidates.slice(4)) {
    if (!free(p.x, p.y)) continue;
    const score = dist(p);
    if (!best || score < best.score) best = { ...p, score };
  }
  if (best) return { x: best.x, y: best.y };
  const lowest = blocks.reduce((m, b) => Math.max(m, b.y + b.height), at.y + at.height);
  return { x: at.x, y: lowest + gap };
}
