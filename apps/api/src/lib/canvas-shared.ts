/**
 * K4 — shared blocks on personal canvases: the pure rules the canvas routes share (routes/canvas/index.ts and
 * routes/canvas/shared.ts). No database here.
 *
 * - Whose a block is: the author (`block.author`), or the asker of a Moe block (`block.ask.by`); a block with neither
 *   is the canvas owner's own (every block saved before K4).
 * - The connected set: a block shares together with the blocks it stands on — a chart with the table it was drawn
 *   from, a group with its members — transitively, among the sharer's own blocks.
 * - Links: a drawn connection travels with a share only when BOTH its ends are shared; one to an unshared block stays
 *   hidden.
 * - Content: what others see of a shared block. Its place and size on the author's canvas are not content (each person
 *   places it on their own canvas), nor are its lock, group and the server's cached summary.
 */
import { asAnalystCopy, type CanvasBlock, type CanvasConnection } from "@simplesurface/shared";

/** True when `userId` may change this block: they made it, or Moe made it for them. */
export function isOwnBlock(block: Pick<CanvasBlock, "author" | "ask">, userId: string): boolean {
  if (block.author) return block.author === userId;
  if (block.ask?.by) return block.ask.by === userId;
  return true;
}

/** The ids `blockIds` stand on, transitively, among `blocks` (the sharer's own canvas), the ids themselves first. */
export function connectedSet(
  blockIds: readonly string[],
  blocks: readonly CanvasBlock[]
): string[] {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const out: string[] = [];
  const seen = new Set<string>();
  const queue = [...blockIds];
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    const block = byId.get(id);
    if (!block) continue;
    seen.add(id);
    out.push(id);
    const d = block.data;
    if (d.type === "chart" && d.fromTable?.blockId) queue.push(d.fromTable.blockId);
    if (d.type === "group") {
      queue.push(...(d.childIds ?? []));
      for (const b of blocks) if (b.parentId === id) queue.push(b.id);
    }
  }
  return out;
}

/** The drawn connections whose both ends are in `ids`, keyed by the block they start from. */
export function linksWithin(
  connections: readonly CanvasConnection[],
  ids: ReadonlySet<string>
): Map<string, CanvasConnection[]> {
  const out = new Map<string, CanvasConnection[]>();
  for (const c of connections) {
    if (!ids.has(c.fromBlockId) || !ids.has(c.toBlockId)) continue;
    const list = out.get(c.fromBlockId) ?? [];
    list.push({ id: c.id, fromBlockId: c.fromBlockId, toBlockId: c.toBlockId, label: c.label });
    out.set(c.fromBlockId, list);
  }
  return out;
}

/**
 * The block as it goes into the Shared list: absolute position (a group member leaves its group), the author named,
 * unlocked (others see it locked by authorship, not by the author's own lock).
 */
export function asShared(
  block: CanvasBlock,
  blocks: readonly CanvasBlock[],
  authorId: string
): CanvasBlock {
  const out: CanvasBlock = { ...block, author: authorId, locked: false };
  if (block.parentId) {
    const parent = blocks.find((b) => b.id === block.parentId);
    if (parent) {
      out.x = parent.x + block.x;
      out.y = parent.y + block.y;
    }
    delete out.parentId;
  }
  return out;
}

/** What others see of a block: everything but where it sits, its lock, its group, and the cached summary. */
export function sharedContent(block: CanvasBlock): string {
  const {
    x: _x,
    y: _y,
    width: _w,
    height: _h,
    updatedAt: _u,
    parentId: _p,
    locked: _l,
    author: _a,
    ...rest
  } = block;
  const data = { ...(rest.data as unknown as Record<string, unknown>) };
  delete data.summary;
  return canonical({ ...rest, data });
}

/** JSON with keys in one order: a block read back from jsonb has its keys reordered, and is still the same block. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** Same links, in any order. */
export function sameLinks(a: readonly CanvasConnection[], b: readonly CanvasConnection[]): boolean {
  const key = (l: readonly CanvasConnection[]) =>
    JSON.stringify(
      [...l]
        .map((c) => [c.id, c.fromBlockId, c.toBlockId, c.label ?? ""])
        .sort((x, y) => (x[0]! < y[0]! ? -1 : 1))
    );
  return key(a) === key(b);
}

/** A copy of someone's shared block: a plain block of yours, private, with no mark of where it came from. */
export function copyOfShared(
  block: CanvasBlock,
  me: string,
  newId: string,
  at: { x: number; y: number },
  now: string
): CanvasBlock {
  // No mark of where it came from: not the author's, not Moe's chat, not the ask it answered.
  const copy: CanvasBlock = {
    ...asAnalystCopy(block),
    id: newId,
    author: me,
    x: at.x,
    y: at.y,
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
  delete copy.ask;
  delete copy.noteOn;
  delete copy.parentId;
  return copy;
}

/** A note on a shared block: a note block by `me`, about `noteOn`. */
export function noteBlock(id: string, me: string, noteOn: string, text: string, now: string) {
  return {
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    data: { type: "note", content: text, category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
    author: me,
    noteOn,
  } satisfies CanvasBlock;
}
