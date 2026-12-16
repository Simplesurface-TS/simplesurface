/**
 * simpledoc — block-level edits on a live Y.Doc: the four ops of Moe's `edit_simpledoc` (replace, insert after, delete,
 * move), each aimed at a block by its stable id (`bid`, `sid`, `tid` or `cid`, ./ids.ts).
 *
 *   - A heading's `sid` names the whole part with its sub-parts for delete and move ("move the conclusion up" is one
 *     op). A replace of a heading changes its words only: it keeps its element, `sid`, level and headline.
 *   - Insert after a heading: text goes at the start of the part; content that starts with a heading (a new part)
 *     goes after the whole part. "top" is the document's title (or the very start when it has none).
 *   - Every op that names a block carries the hash of that block (or part) as Moe was shown it: a block changed
 *     since answers "changed" and nothing is written.
 *   - All or nothing: the ops run first on a copy of the document; only when every one applies are they written, in
 *     one transaction. The managed Sources section can never be a target.
 *   - Move is delete plus insert (Yjs has no element move); the ids travel in the attributes, so a chart that points
 *     at a moved table still finds it.
 *
 * Each applied op gives back its inverse (`InverseOp`): what an undo writes, checked by hash against what Moe wrote,
 * so an undo never overwrites the analyst's later typing. CRDT-friendly as ./sections.ts: only the target's top-level
 * Y elements are touched.
 */
import * as Y from "yjs";
import { updateYFragment } from "@tiptap/y-tiptap";
import { schema } from "./schema.js";
import { FILING_ATTR, blockIdOf, collectIdsJSON, ensureIdsJSON, topIdKey } from "./ids.js";
import { blocksHash, layoutOf, textOf, type JNode, type Layout } from "./map.js";
import {
  deleteBlocks,
  ensureYIds,
  filingMarkOf,
  insertBlocks,
  loadLive,
  markBlocks,
  nodesFromMarkdown,
  toPM,
  type Live,
} from "./sections.js";

/** The Yjs XML fragment key Tiptap's Collaboration extension uses (same as ./yjs FRAGMENT_KEY). */
const FRAGMENT_KEY = "default";

/** Anchor: after the document's title (or at the very start when it has none). */
export const TOP_ANCHOR = "top";
/** Anchor of an undo only: the very start of the document. */
const START_ANCHOR = "start";

/** The four ops. `mark` is the edit's id: every block an op writes carries it as `moeFiling` (the margin mark). */
export type BlockOp =
  | { kind: "block_replace"; id: string; markdown: string; expectHash: string; mark?: string }
  | { kind: "block_insert_after"; after: string; markdown: string; mark?: string }
  | { kind: "block_delete"; id: string; expectHash: string }
  | { kind: "block_move"; id: string; after: string; expectHash: string; mark?: string };

/** What an undo writes, in order. Each names blocks by id and checks the hash of what Moe wrote. */
export type InverseOp =
  /** Take out a block Moe wrote (already gone: nothing to do). */
  | { kind: "undo_delete"; id: string; expectHash: string }
  /** Put back blocks Moe took out, right after `after` (a block id, or "start"). */
  | { kind: "undo_restore"; after: string; nodes: JNode[] }
  /** Put a block back as it was, in place of the one Moe wrote. */
  | { kind: "undo_replace"; id: string; expectHash: string; nodes: JNode[] }
  /** Move the `count` blocks that start at block `id` back to right after `after`. */
  | { kind: "undo_move"; id: string; count: number; after: string; expectHash: string };

export type BlockFailure =
  /** The block (or part) is not as Moe was shown it. */
  | "changed"
  /** No block has that id (or the anchor is gone). */
  | "missing"
  /** The Markdown holds nothing to write. */
  | "empty"
  /** The target or the place is the managed Sources section. */
  | "sources"
  /** Someone's caret is in the block right now. */
  | "busy"
  /** The op cannot be done as asked (a heading replaced by several blocks, a block moved into itself, a block type
   *  with no id). */
  | "invalid";

export type BlockOpsResult =
  | {
      ok: true;
      /** The undo of the whole call, in the order it must run. */
      inverse: InverseOp[];
      /** Per op, the ids of the top-level blocks it wrote (none for a delete). */
      written: string[][];
    }
  | { ok: false; index: number; reason: BlockFailure };

export type InverseResult = { ok: true; changed: boolean } | { ok: false; reason: BlockFailure };

/* ───────────────────────────── spans and places ───────────────────────────── */

type Span = { start: number; end: number };

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function indexOfId(blocks: readonly JNode[], id: string): number {
  return blocks.findIndex((b) => blockIdOf(b) === id);
}

/** The block, or (`whole`, for a heading) the part with its sub-parts. */
function spanOf(blocks: readonly JNode[], layout: Layout, id: string, whole: boolean): Span | null {
  const i = indexOfId(blocks, id);
  if (i < 0) return null;
  if (whole && blocks[i]!.type === "heading") {
    const s = layout.sections.find((x) => x.start === i);
    return { start: i, end: s ? s.subtreeEnd : i + 1 };
  }
  return { start: i, end: i + 1 };
}

const sourcesSpans = (layout: Layout): Span[] =>
  layout.sections.filter((s) => s.isSources).map((s) => ({ start: s.start, end: s.subtreeEnd }));

const overlapsSources = (span: Span, layout: Layout): boolean =>
  sourcesSpans(layout).some((s) => span.start < s.end && span.end > s.start);

/** An insert at `at` would land inside (or right after) the Sources section. */
const insideSources = (at: number, layout: Layout): boolean =>
  sourcesSpans(layout).some((s) => at > s.start && at <= s.end);

/**
 * Where content goes "after" an anchor. After a heading, text goes at the start of its part and a new heading after
 * the whole part; after any other block, right after it. `raw` (an undo): right after the anchor block, always.
 */
function placeAfter(
  blocks: readonly JNode[],
  layout: Layout,
  after: string,
  leadsWithHeading: boolean,
  raw = false
): number | null {
  if (after === START_ANCHOR) return 0;
  let anchor = after;
  if (after === TOP_ANCHOR) {
    const title = layout.sections.find((s) => s.isTitle);
    if (!title) return 0;
    const id = blockIdOf(blocks[title.start]!);
    if (!id) return title.start + 1;
    anchor = id;
  }
  const i = indexOfId(blocks, anchor);
  if (i < 0) return null;
  if (raw || blocks[i]!.type !== "heading" || !leadsWithHeading) return i + 1;
  const s = layout.sections.find((x) => x.start === i);
  return s ? s.subtreeEnd : i + 1;
}

/** The id of the nearest block before `i` that has one, else "start" (where an undo puts blocks back). */
function anchorBefore(blocks: readonly JNode[], i: number): string {
  for (let k = i - 1; k >= 0; k--) {
    const id = blockIdOf(blocks[k]!);
    if (id) return id;
  }
  return START_ANCHOR;
}

/** Ids of the top-level blocks in a span. */
const idsIn = (blocks: readonly JNode[], span: Span): string[] =>
  blocks.slice(span.start, span.end).flatMap((b) => {
    const id = blockIdOf(b);
    return id ? [id] : [];
  });

const spanHash = (blocks: readonly JNode[], span: Span): string =>
  blocksHash(blocks.slice(span.start, span.end));

/**
 * The hashes Moe's handles stand for, by block id: `block` is the block alone (what a replace checks), `whole` the part
 * with its sub-parts for a heading (what a delete or move checks; the block alone otherwise). Pure, from the top-level
 * blocks of the stored JSON or the live document.
 */
export function blockHashes(
  blocks: readonly JNode[]
): Map<string, { block: string; whole: string }> {
  const layout = layoutOf(blocks);
  const out = new Map<string, { block: string; whole: string }>();
  blocks.forEach((b, i) => {
    const id = blockIdOf(b);
    if (!id) return;
    const block = blocksHash([b]);
    const s = b.type === "heading" ? layout.sections.find((x) => x.start === i) : undefined;
    out.set(id, { block, whole: s ? blocksHash(blocks.slice(i, s.subtreeEnd)) : block });
  });
  return out;
}

/* ───────────────────────────────── one op ─────────────────────────────────── */

type OneResult =
  | { ok: true; inverse: InverseOp[]; written: string[] }
  | { ok: false; reason: BlockFailure };

/** Every picture address in the blocks, nested ones too. */
function imageSrcs(blocks: readonly JNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (n: JNode) => {
    if (n.type === "image" && typeof n.attrs?.src === "string") out.add(n.attrs.src);
    for (const c of n.content ?? []) walk(c);
  };
  blocks.forEach(walk);
  return out;
}

/**
 * Markdown as top-level nodes with fresh ids; "invalid" when one has no id kind (a code block, a rule, an image).
 * A picture the simpledoc already holds is an echo of what Moe was shown: it is left out and stays where it is, so
 * rewriting the text around a picture never fails and never duplicates it.
 */
function parse(markdown: string, taken: Set<string>, live: Live): JNode[] | BlockFailure {
  const have = imageSrcs(live.blocks);
  const nodes = nodesFromMarkdown(markdown, taken).filter(
    (n) => !(n.type === "image" && typeof n.attrs?.src === "string" && have.has(n.attrs.src))
  );
  if (!nodes.length) return "empty";
  if (nodes.some((n) => !topIdKey(n.type))) return "invalid";
  return nodes;
}

function replaceHeading(
  live: Live,
  i: number,
  op: Extract<BlockOp, { kind: "block_replace" }>
): OneResult {
  const old = live.blocks[i]!;
  const parsed = parse(op.markdown, collectIdsJSON(live.blocks), live);
  if (typeof parsed === "string") return { ok: false, reason: parsed };
  const first = parsed[0]!;
  if (parsed.length > 1 || (first.type !== "heading" && first.type !== "paragraph"))
    return { ok: false, reason: "invalid" };
  const merged: JNode = {
    ...old,
    content: first.content ?? [],
    attrs: { ...(old.attrs ?? {}), ...(op.mark ? { [FILING_ATTR]: op.mark } : {}) },
  };
  if (!textOf(merged).trim()) return { ok: false, reason: "empty" };
  const pm = schema.nodeFromJSON(merged);
  updateYFragment(live.ydoc, live.els[i]!, pm, live.meta);
  live.blocks[i] = pm.toJSON() as JNode;
  return {
    ok: true,
    written: [op.id],
    inverse: [
      { kind: "undo_replace", id: op.id, expectHash: blocksHash([live.blocks[i]!]), nodes: [old] },
    ],
  };
}

function applyOne(live: Live, op: BlockOp, busy: ReadonlySet<string>): OneResult {
  const layout = layoutOf(live.blocks);

  if (op.kind === "block_insert_after") {
    const parsed = parse(op.markdown, collectIdsJSON(live.blocks), live);
    if (typeof parsed === "string") return { ok: false, reason: parsed };
    const at = placeAfter(live.blocks, layout, op.after, parsed[0]!.type === "heading");
    if (at === null) return { ok: false, reason: "missing" };
    if (insideSources(at, layout)) return { ok: false, reason: "sources" };
    markBlocks(parsed, op.mark);
    insertBlocks(live, at, toPM(parsed));
    return {
      ok: true,
      written: parsed.map((n) => blockIdOf(n)!),
      inverse: parsed.map((n) => ({
        kind: "undo_delete" as const,
        id: blockIdOf(n)!,
        expectHash: blocksHash([n]),
      })),
    };
  }

  const whole = op.kind !== "block_replace";
  const span = spanOf(live.blocks, layout, op.id, whole);
  if (!span) return { ok: false, reason: "missing" };
  if (overlapsSources(span, layout)) return { ok: false, reason: "sources" };
  if (idsIn(live.blocks, span).some((id) => busy.has(id))) return { ok: false, reason: "busy" };
  if (spanHash(live.blocks, span) !== op.expectHash) return { ok: false, reason: "changed" };

  if (op.kind === "block_replace") {
    const i = span.start;
    const old = live.blocks[i]!;
    if (old.type === "heading") return replaceHeading(live, i, op);
    const taken = collectIdsJSON(live.blocks);
    for (const id of collectIdsJSON([old])) taken.delete(id);
    const parsed = parse(op.markdown, taken, live);
    if (typeof parsed === "string") return { ok: false, reason: parsed };
    // The first new block of the old one's kind keeps its id: a table keeps its `tid`, so its chart still finds it.
    const key = topIdKey(old.type)!;
    const keep = parsed.find((n) => topIdKey(n.type) === key);
    if (keep) (keep.attrs ??= {})[key] = op.id;
    markBlocks(parsed, op.mark);
    const before = anchorBefore(live.blocks, i);
    deleteBlocks(live, i, 1);
    insertBlocks(live, i, toPM(parsed));
    const added = parsed.filter((n) => n !== keep);
    return {
      ok: true,
      written: parsed.map((n) => blockIdOf(n)!),
      inverse: [
        ...added.map((n) => ({
          kind: "undo_delete" as const,
          id: blockIdOf(n)!,
          expectHash: blocksHash([n]),
        })),
        keep
          ? {
              kind: "undo_replace" as const,
              id: op.id,
              expectHash: blocksHash([keep]),
              nodes: [old],
            }
          : { kind: "undo_restore" as const, after: before, nodes: [old] },
      ],
    };
  }

  if (op.kind === "block_delete") {
    const removed = clone(live.blocks.slice(span.start, span.end));
    const before = anchorBefore(live.blocks, span.start);
    deleteBlocks(live, span.start, span.end - span.start);
    return {
      ok: true,
      written: [],
      inverse: [{ kind: "undo_restore", after: before, nodes: removed }],
    };
  }

  // block_move
  if (op.after === op.id) return { ok: false, reason: "invalid" };
  const anchorAt = op.after === TOP_ANCHOR ? -1 : indexOfId(live.blocks, op.after);
  if (anchorAt >= span.start && anchorAt < span.end) return { ok: false, reason: "invalid" };
  const nodes = clone(live.blocks.slice(span.start, span.end));
  const before = anchorBefore(live.blocks, span.start);
  deleteBlocks(live, span.start, span.end - span.start);
  const after = layoutOf(live.blocks);
  const at = placeAfter(live.blocks, after, op.after, nodes[0]!.type === "heading");
  if (at === null) return { ok: false, reason: "missing" };
  if (insideSources(at, after)) return { ok: false, reason: "sources" };
  markBlocks(nodes, op.mark);
  insertBlocks(live, at, toPM(nodes));
  return {
    ok: true,
    written: idsIn(nodes, { start: 0, end: nodes.length }),
    inverse: [
      {
        kind: "undo_move",
        id: op.id,
        count: nodes.length,
        after: before,
        expectHash: blocksHash(nodes),
      },
    ],
  };
}

/* ───────────────────────────────── the call ───────────────────────────────── */

function copyOf(ydoc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
  return copy;
}

function runOps(ydoc: Y.Doc, ops: readonly BlockOp[], busy: ReadonlySet<string>): BlockOpsResult {
  const live = loadLive(ydoc);
  const inverse: InverseOp[][] = [];
  const written: string[][] = [];
  for (const [index, op] of ops.entries()) {
    const r = applyOne(live, op, busy);
    if (!r.ok) return { ok: false, index, reason: r.reason };
    inverse.push(r.inverse);
    written.push(r.written);
  }
  // The undo runs the ops' inverses last op first.
  return { ok: true, inverse: inverse.reverse().flat(), written };
}

/**
 * Apply `ops` in order, all or nothing: each sees the result of the ones before it; when any cannot apply, nothing is
 * written and the failure names the op. `busy` holds the ids of top-level blocks a caret is in (`caretBlockIds`): a
 * replace, delete or move of one of them answers "busy". Legacy blocks get their ids first.
 */
export function applyBlockOps(
  ydoc: Y.Doc,
  ops: readonly BlockOp[],
  opts: { busy?: ReadonlySet<string>; origin?: unknown } = {}
): BlockOpsResult {
  const busy = opts.busy ?? new Set<string>();
  let out: BlockOpsResult = { ok: false, index: 0, reason: "empty" };
  ydoc.transact(() => {
    ensureYIds(ydoc);
    const dry = runOps(copyOf(ydoc), ops, busy);
    out = dry.ok ? runOps(ydoc, ops, busy) : dry;
  }, opts.origin);
  return out;
}

/* ───────────────────────────────── the undo ───────────────────────────────── */

function undoOne(
  live: Live,
  op: InverseOp
): { ok: true; changed: boolean } | { ok: false; reason: BlockFailure } {
  const layout = layoutOf(live.blocks);
  if (op.kind === "undo_restore") {
    const at = placeAfter(live.blocks, layout, op.after, false, true);
    if (at === null) return { ok: false, reason: "missing" };
    const nodes = clone(op.nodes);
    // Ids taken since (a paste) are given fresh ones; the rest come back as they were.
    ensureIdsJSON(nodes, collectIdsJSON(live.blocks));
    insertBlocks(live, at, toPM(nodes));
    return { ok: true, changed: true };
  }
  const found = spanOf(live.blocks, layout, op.id, false);
  if (!found)
    return op.kind === "undo_delete"
      ? { ok: true, changed: false }
      : { ok: false, reason: "missing" };
  const span =
    op.kind === "undo_move" ? { start: found.start, end: found.start + op.count } : found;
  if (span.end > live.blocks.length) return { ok: false, reason: "changed" };
  if (spanHash(live.blocks, span) !== op.expectHash) return { ok: false, reason: "changed" };
  if (op.kind === "undo_delete") {
    deleteBlocks(live, span.start, 1);
    return { ok: true, changed: true };
  }
  if (op.kind === "undo_replace") {
    const node = op.nodes[0]!;
    if (live.blocks[span.start]!.type === "heading" && node.type === "heading") {
      const pm = schema.nodeFromJSON(node);
      updateYFragment(live.ydoc, live.els[span.start]!, pm, live.meta);
      live.blocks[span.start] = pm.toJSON() as JNode;
      return { ok: true, changed: true };
    }
    deleteBlocks(live, span.start, 1);
    const nodes = clone(op.nodes);
    ensureIdsJSON(nodes, collectIdsJSON(live.blocks));
    insertBlocks(live, span.start, toPM(nodes));
    return { ok: true, changed: true };
  }
  // undo_move
  const nodes = clone(live.blocks.slice(span.start, span.end));
  deleteBlocks(live, span.start, span.end - span.start);
  const at = placeAfter(live.blocks, layoutOf(live.blocks), op.after, false, true);
  if (at === null) return { ok: false, reason: "missing" };
  insertBlocks(live, at, toPM(nodes));
  return { ok: true, changed: true };
}

function runInverse(ydoc: Y.Doc, ops: readonly InverseOp[], mark: string | null): InverseResult {
  const live = loadLive(ydoc);
  let changed = false;
  for (const op of ops) {
    const r = undoOne(live, op);
    if (!r.ok) return r;
    changed = changed || r.changed;
  }
  // Blocks Moe moved come back without its mark.
  if (mark)
    live.blocks.forEach((b, i) => {
      if (filingMarkOf(b) !== mark) return;
      live.els[i]!.removeAttribute(FILING_ATTR);
      changed = true;
    });
  return { ok: true, changed };
}

/**
 * Undo one edit: its inverse ops, all or nothing, checked by hash against what Moe wrote. When the analyst has changed
 * any of it since, nothing is written ("changed"). `mark` is the edit's id: what is left carrying it loses the mark.
 */
export function applyInverseOps(
  ydoc: Y.Doc,
  ops: readonly InverseOp[],
  mark: string | null,
  origin?: unknown
): InverseResult {
  let out: InverseResult = { ok: true, changed: false };
  ydoc.transact(() => {
    const dry = runInverse(copyOf(ydoc), ops, mark);
    out = dry.ok ? runInverse(ydoc, ops, mark) : dry;
  }, origin);
  return out;
}

/* ───────────────────────────────── carets ─────────────────────────────────── */

type YItem = { parent: unknown } | null;

/**
 * The ids of the top-level blocks the given carets are in. `positions` are relative positions as the editor's
 * awareness publishes them (y-tiptap's `cursor.anchor` / `cursor.head`, JSON); one that does not resolve is skipped.
 */
export function caretBlockIds(ydoc: Y.Doc, positions: readonly unknown[]): Set<string> {
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const out = new Set<string>();
  const idOfTop = (el: unknown) => {
    if (!(el instanceof Y.XmlElement)) return;
    const key = topIdKey(el.nodeName);
    const id = key ? (el.getAttribute(key) as unknown) : null;
    if (typeof id === "string" && id) out.add(id);
  };
  for (const p of positions) {
    if (!p || typeof p !== "object") continue;
    let abs: Y.AbsolutePosition | null = null;
    try {
      abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(p), ydoc);
    } catch {
      continue;
    }
    if (!abs) continue;
    let t: unknown = abs.type;
    if (t === frag) {
      // A position between top-level blocks (a whole table or chart selected): the block after it.
      idOfTop(frag.get(abs.index));
      continue;
    }
    while (t) {
      const parent = (t as { _item?: YItem })._item?.parent ?? null;
      if (parent === frag) {
        idOfTop(t);
        break;
      }
      t = parent;
    }
  }
  return out;
}
