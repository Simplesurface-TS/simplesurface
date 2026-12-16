/**
 * simple.docs — smart update (filing): the marks in the margin, as data.
 *
 * A top-level block Moe filed carries `moeFiling=<filing id>` until the analyst has looked. This module reads and
 * clears those marks (Keep, Remove, Mark as seen), clears a mark when the local user types inside the block (a
 * ProseMirror plugin; remote Yjs changes never clear one), scrolls to a filing's first block, and counts the plan
 * bar ("k of n parts have material"). The React side (filing-tools.tsx, filing-status.tsx) only draws what this
 * returns. Contract: apps/api/src/moe-next/LEAD-CONTRACT.md Appendix F, behaviour point 8.
 */
import { Extension, type Editor } from "@tiptap/react";
import { FILING_ATTR, documentMap, layoutOf } from "@simplesurface/simpledoc";

// ProseMirror's types, taken from the editor: apps/web depends on Tiptap, not on ProseMirror directly.
type PMNode = Editor["state"]["doc"];
type EditorState = Editor["state"];
type Transaction = EditorState["tr"];

/** A top-level block that carries a filing mark. */
export interface FilingBlock {
  /** Position of the block in the document. */
  pos: number;
  node: PMNode;
  filingId: string;
}

type EditorLike = Pick<Editor, "state" | "view">;

/** Every top-level block that carries a filing mark, in document order. */
export function filingBlocks(doc: PMNode): FilingBlock[] {
  const out: FilingBlock[] = [];
  doc.forEach((node, pos) => {
    const id = node.attrs[FILING_ATTR];
    if (typeof id === "string" && id) out.push({ pos, node, filingId: id });
  });
  return out;
}

/** The marked top-level block the selection is in (a caret inside it, or the block itself selected), else null. */
export function filingBlockAtSelection(state: EditorState): FilingBlock | null {
  const $from = state.selection.$from;
  let pos: number;
  let node: PMNode | null;
  if ($from.depth === 0) {
    // A block selected as a whole (a chart, a table) sits at depth 0: the block is the node after the position.
    pos = $from.pos;
    node = $from.nodeAfter;
  } else {
    pos = $from.before(1);
    node = $from.node(1);
  }
  const id = node?.attrs[FILING_ATTR];
  return node && typeof id === "string" && id ? { pos, node, filingId: id } : null;
}

/** Keep: clear the mark on the top-level block at `pos`. False when there is no marked block there. */
export function clearFilingAt(editor: EditorLike, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || !node.attrs[FILING_ATTR]) return false;
  editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, FILING_ATTR, null));
  return true;
}

/** Remove: delete the top-level block at `pos`. False when there is no block there. */
export function removeBlockAt(editor: EditorLike, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return false;
  editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
  return true;
}

/** Mark as seen: clear every mark in one transaction. Returns how many were cleared. */
export function markAllSeen(editor: EditorLike): number {
  const blocks = filingBlocks(editor.state.doc);
  if (!blocks.length) return 0;
  const tr = editor.state.tr;
  for (const b of blocks) tr.setNodeAttribute(b.pos, FILING_ATTR, null);
  editor.view.dispatch(tr);
  return blocks.length;
}

/* ───────────────────────── edit clears the mark ───────────────────────── */

/** y-prosemirror tags the transactions it makes from remote Yjs updates with this meta key (as in nodes.ts). */
const Y_SYNC_META = "y-sync$";

function isRemote(tr: Transaction): boolean {
  const meta = tr.getMeta(Y_SYNC_META) as { isChangeOrigin?: boolean } | undefined;
  return !!meta?.isChangeOrigin;
}

/**
 * The ranges (in the document after `tr`) that a local transaction replaced. Attribute-only steps (ids, Keep, Mark
 * as seen) have no range and so never count as an edit.
 */
function localEditRanges(tr: Transaction): [number, number][] {
  const ranges: [number, number][] = [];
  if (!tr.docChanged || isRemote(tr)) return ranges;
  for (let i = 0; i < tr.steps.length; i++) {
    const after = tr.mapping.slice(i + 1);
    tr.mapping.maps[i]!.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      ranges.push([after.map(newStart, -1), after.map(newEnd, 1)]);
    });
  }
  return ranges;
}

/**
 * Typing inside a marked block clears its mark: the analyst has looked at it. Only the local user's edits count;
 * a change that came over Yjs (a collaborator, or the filing itself being written) leaves the marks alone.
 *
 * A block counts as edited when a replaced range lies inside it. A range that only touches its edge (a whole
 * block deleted or inserted next to it) does not, so removing a neighbour never clears a mark.
 */
export function clearEditedMarks(editor: EditorLike, transaction: Transaction): number {
  const ranges = localEditRanges(transaction);
  if (!ranges.length) return 0;
  const state = editor.state;
  const tr = state.tr;
  let cleared = 0;
  state.doc.forEach((node, pos) => {
    if (!node.attrs[FILING_ATTR]) return;
    const end = pos + node.nodeSize;
    if (ranges.some(([start, stop]) => start < end && stop > pos)) {
      tr.setNodeAttribute(pos, FILING_ATTR, null);
      cleared++;
    }
  });
  if (cleared) editor.view.dispatch(tr);
  return cleared;
}

/** The Tiptap extension that does it. Add it next to the shared editor extensions. */
export const FilingEdits = Extension.create({
  name: "simpledocFilingEdits",
  onTransaction({ editor, transaction }) {
    clearEditedMarks(editor, transaction);
  },
});

/* ───────────────────────────── jump to a filing ──────────────────────────── */

/** Class put on the block for a moment when the analyst jumps to it ("Show" in the chat). */
export const FILING_FLASH_CLASS = "simpledoc-filing-flash";
const FLASH_MS = 1300;

/** Position of the first top-level block carrying `filingId`, or -1. */
export function findFilingPos(doc: PMNode, filingId: string): number {
  const hit = filingBlocks(doc).find((b) => b.filingId === filingId);
  return hit ? hit.pos : -1;
}

/**
 * Scroll the first block carrying `filingId` into view and flash it. False when no block carries that id. The
 * editor's DOM must be in the page for the scroll to show.
 */
export function scrollToFiling(editor: EditorLike, filingId: string): boolean {
  const pos = findFilingPos(editor.state.doc, filingId);
  if (pos < 0) return false;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return false;
  if (typeof dom.scrollIntoView === "function") {
    dom.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  dom.classList.remove(FILING_FLASH_CLASS);
  // Re-adding the class in the same frame would not restart the animation; force a style flush between.
  void dom.offsetWidth;
  dom.classList.add(FILING_FLASH_CLASS);
  setTimeout(() => dom.classList.remove(FILING_FLASH_CLASS), FLASH_MS);
  return true;
}

/* ─────────────────────────────── the plan bar ────────────────────────────── */

export interface PlanState {
  /** Parts: the top-level headings below the title (the Sources section excluded). */
  total: number;
  /** Parts with material: own words plus their subsections' words above zero, and a body that isn't only "To come". */
  filled: number;
}

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

/** The placeholder body Moe writes for a planned part. */
const TO_COME_RE = /^to come[.…]*$/i;

function plainText(node: JNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return " ";
  let s = "";
  for (const c of node.content ?? []) s += `${plainText(c)} `;
  return s;
}

/** "k of n parts have material", from the document's JSON (`editor.getJSON()`). Pure. */
export function planState(docJson: unknown): PlanState {
  const map = documentMap(docJson);
  const blocks = ((docJson as { content?: JNode[] } | null)?.content ?? []) as JNode[];
  // The map's sections in order, with the span of top-level blocks each one owns (same filter as the map: the
  // title stays, the Sources section and its subtree go).
  const spans: ReturnType<typeof layoutOf>["sections"] = [];
  let skipUntil = -1;
  for (const s of layoutOf(blocks).sections) {
    if (s.start < skipUntil) continue;
    if (s.isSources) {
      skipUntil = s.subtreeEnd;
      continue;
    }
    spans.push(s);
  }

  let total = 0;
  let filled = 0;
  map.sections.forEach((sec, i) => {
    // A part is a top-level numbered section ("1", "2"); the title ("") and subsections ("1.2") are not parts.
    if (!sec.number || sec.number.includes(".")) return;
    total++;
    let subWords = 0;
    for (let j = i + 1; j < map.sections.length; j++) {
      const n = map.sections[j]!.number;
      if (!n.startsWith(`${sec.number}.`)) break;
      subWords += map.sections[j]!.words;
    }
    const span = spans[i];
    const body = span
      ? blocks
          .slice(span.start + 1, span.ownEnd)
          .map(plainText)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
    const placeholder = TO_COME_RE.test(body);
    if (sec.words + subWords > 0 && !(placeholder && subWords === 0)) filled++;
  });
  return { total, filled };
}

/**
 * How many parts hold blocks Moe filed that the analyst has not looked at: the "N parts new since you last looked"
 * count. A part is a top-level section (with its subsections); anything filed above the first part counts as one.
 * Pure, from the document's JSON.
 */
export function newPartsCount(docJson: unknown): number {
  const blocks = ((docJson as { content?: JNode[] } | null)?.content ?? []) as JNode[];
  const spans = layoutOf(blocks).sections.filter((s) => !s.isTitle && !s.isSources);
  const top = spans.length ? Math.min(...spans.map((s) => s.level)) : 0;
  const parts = spans.filter((s) => s.level === top);
  const fresh = new Set<number>();
  blocks.forEach((b, i) => {
    if (!b.attrs?.[FILING_ATTR]) return;
    fresh.add(parts.find((p) => i >= p.start && i < p.subtreeEnd)?.start ?? -1);
  });
  return fresh.size;
}
