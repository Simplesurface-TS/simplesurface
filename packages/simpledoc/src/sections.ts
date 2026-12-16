/**
 * simple.docs — section-level operations on a live Y.Doc.
 *
 * CRDT-friendly by construction: an operation deletes / inserts only the
 * top-level XML elements of the section it targets (and, for a changed
 * heading, updates that one heading element in place). Every other
 * element of the fragment is left untouched — no whole-document diff —
 * so a concurrent edit anywhere else merges cleanly.
 *
 * Call inside the Hocuspocus direct connection's `transact` (the API does)
 * or on any Y.Doc; each function wraps its own work in `ydoc.transact`,
 * which nests into an outer transaction when there is one.
 */
import * as Y from "yjs";
import { initProseMirrorDoc, updateYFragment } from "@tiptap/y-tiptap";
import type { Node as PMNode } from "prosemirror-model";
import { schema } from "./schema.js";
import { markdownToDoc } from "./serialize.js";
import { EXA_LIBRARY_LABEL, isExaLibraryUrl } from "@simplesurface/shared";
import {
  FILING_ATTR,
  FILING_BLOCK_TYPES,
  ID_ATTR,
  collectIdsJSON,
  ensureIdsJSON,
  newId,
  topIdKey,
} from "./ids.js";
import {
  blocksHash,
  documentMap,
  layoutOf,
  sourcesOf,
  textOf,
  type JNode,
  type Layout,
  type SectionSpan,
  type SourceEntry,
} from "./map.js";

/** The Yjs XML fragment key Tiptap's Collaboration extension uses (same as ./yjs FRAGMENT_KEY). */
const FRAGMENT_KEY = "default";

/**
 * Filing (LEAD-CONTRACT.md Appendix F): `mark` is the filing id; every top-level block the op inserts gets
 * `moeFiling=mark`, so the editor can show it as new and an undo can remove exactly those blocks. On a
 * replace, only the blocks that are new to the section are marked (a block kept as it was is not).
 */
type Marked = { mark?: string };
/** The target heading's one-line card headline, written only when it has none: an analyst's headline is never replaced. */
type Headline = { headline?: string };

export type SectionOp =
  /** New content after section `afterSid` and its subsections; null = right after the title (or the opening text). */
  | ({ kind: "insert_after"; afterSid: string | null; markdown: string } & Marked)
  /** New content at the end of the document, just before the Sources section. */
  | ({ kind: "insert_end"; markdown: string } & Marked)
  /** Replace the section's OWN content (heading + body up to the next heading); subsections untouched. */
  | ({ kind: "replace_section"; sid: string; markdown: string; expectHash: string } & Marked &
      Headline)
  /** Add content at the end of the section's own body (before its first subsection). */
  | ({ kind: "append_to_section"; sid: string; markdown: string; expectHash: string } & Marked &
      Headline);

export type SectionOpResult =
  | {
      ok: true;
      /** The targeted section (replace/append), else null. */
      sid: string | null;
      /** Sections created by this op (headings in the inserted Markdown), in order. */
      insertedSids: string[];
    }
  | { ok: false; reason: "changed" | "missing" | "empty" };

type BindingMeta = ReturnType<typeof initProseMirrorDoc>["meta"];

/** The live top-level blocks: Y elements aligned with their ProseMirror JSON. */
export interface Live {
  ydoc: Y.Doc;
  frag: Y.XmlFragment;
  meta: BindingMeta;
  els: Y.XmlElement[];
  blocks: JNode[];
}

export function loadLive(ydoc: Y.Doc): Live {
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const { meta } = initProseMirrorDoc(frag, schema);
  const els: Y.XmlElement[] = [];
  const blocks: JNode[] = [];
  for (const y of frag.toArray()) {
    const node = meta.mapping.get(y as never) as PMNode | PMNode[] | undefined;
    if (!(y instanceof Y.XmlElement) || !node || Array.isArray(node)) continue;
    els.push(y);
    blocks.push(node.toJSON() as JNode);
  }
  return { ydoc, frag, meta, els, blocks };
}

/** Fragment index of the block at `i` (blocks.length = the end). */
function fragIndex(live: Live, i: number): number {
  if (i >= live.els.length) return live.frag.length;
  const arr = live.frag.toArray();
  const at = arr.indexOf(live.els[i]!);
  return at < 0 ? live.frag.length : at;
}

export function insertBlocks(live: Live, i: number, nodes: PMNode[]): void {
  if (!nodes.length) return;
  const at = fragIndex(live, i);
  const fresh = nodes.map((n) => new Y.XmlElement(n.type.name));
  live.frag.insert(at, fresh);
  fresh.forEach((el, k) => updateYFragment(live.ydoc, el, nodes[k]!, live.meta));
  live.els.splice(i, 0, ...fresh);
  live.blocks.splice(i, 0, ...nodes.map((n) => n.toJSON() as JNode));
}

export function deleteBlocks(live: Live, i: number, count: number): void {
  if (count <= 0) return;
  // The blocks are contiguous in the fragment; delete element by element
  // (from the end) so an unmapped element between them is never touched.
  for (let k = i + count - 1; k >= i; k--) {
    const at = fragIndex(live, k);
    live.frag.delete(at, 1);
  }
  live.els.splice(i, count);
  live.blocks.splice(i, count);
}

const isEmptyParagraph = (n: JNode): boolean =>
  n.type === "paragraph" && !(n.content && n.content.length);

/** Markdown -> top-level nodes with fresh ids (never colliding with `taken`), empty paragraphs dropped. */
export function nodesFromMarkdown(markdown: string, taken: Set<string>): JNode[] {
  const json = markdownToDoc(markdown ?? "");
  const content = ((json.content ?? []) as JNode[]).filter((n) => !isEmptyParagraph(n));
  // Ids written in the Markdown are honoured only when unused in the doc.
  ensureIdsJSON(content, taken);
  return content;
}

export const toPM = (nodes: JNode[]): PMNode[] => nodes.map((n) => schema.nodeFromJSON(n));

const canCarryMark = new Set(FILING_BLOCK_TYPES);

/** `moeFiling=mark` on every top-level block that can carry it (mutates; a no-op without a mark). */
export function markBlocks(nodes: JNode[], mark: string | undefined): JNode[] {
  if (!mark) return nodes;
  for (const n of nodes) if (canCarryMark.has(n.type)) (n.attrs ??= {})[FILING_ATTR] = mark;
  return nodes;
}

/** The filing id a top-level block carries, else null. */
export function filingMarkOf(node: JNode): string | null {
  const v = node.attrs?.[FILING_ATTR];
  return typeof v === "string" && v ? v : null;
}

export function contentSpan(layout: Layout, sid: string): SectionSpan | undefined {
  return layout.sections.find((s) => s.sid === sid && !s.isSources);
}

function headingSids(nodes: JNode[]): string[] {
  return nodes
    .filter((n) => n.type === "heading" && typeof n.attrs?.sid === "string")
    .map((n) => n.attrs!.sid as string);
}

/**
 * Give every heading / table / chart in the fragment, and every top-level
 * paragraph / list / quote (`bid`), a present, unique id. Works on the Y
 * elements directly (no ProseMirror round trip). Returns how many ids it
 * assigned.
 */
export function ensureYIds(ydoc: Y.Doc): number {
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const seen = new Set<string>();
  let assigned = 0;
  const walk = (el: Y.XmlElement, top: boolean): void => {
    const key = top ? topIdKey(el.nodeName) : ID_ATTR[el.nodeName];
    if (key) {
      const cur = el.getAttribute(key) as unknown;
      if (typeof cur !== "string" || !cur || seen.has(cur)) {
        const id = newId();
        el.setAttribute(key, id as never);
        seen.add(id);
        assigned++;
      } else seen.add(cur);
      if (el.nodeName === "heading" || el.nodeName === "chart") return;
    }
    if (el.nodeName === "paragraph" || el.nodeName === "heading") return;
    for (const c of el.toArray()) if (c instanceof Y.XmlElement) walk(c, false);
  };
  ydoc.transact(() => {
    for (const c of frag.toArray()) if (c instanceof Y.XmlElement) walk(c, true);
  });
  return assigned;
}

/** Current own-content hash of every section (title included, Sources excluded), straight from the Y.Doc. */
export function sectionHashesOfYDoc(ydoc: Y.Doc): Record<string, string> {
  const live = loadLive(ydoc);
  const layout = layoutOf(live.blocks);
  const out: Record<string, string> = {};
  for (const s of layout.sections) {
    if (!s.isSources && s.sid) out[s.sid] = blocksHash(live.blocks.slice(s.start, s.ownEnd));
  }
  return out;
}

/** The Sources entries currently in the Y.Doc. */
export function sourcesOfYDoc(ydoc: Y.Doc): SourceEntry[] {
  return sourcesOf(loadLive(ydoc).blocks);
}

/** Sets the heading's headline at `i` when it has none (the hash ignores headlines, so nothing reads as "changed"). */
function fillHeadline(live: Live, i: number, headline: string | undefined): void {
  const head = live.blocks[i];
  const text = headline?.trim();
  if (!text || !head || head.type !== "heading" || head.attrs?.headline) return;
  live.els[i]!.setAttribute("headline", text as never);
  live.blocks[i] = { ...head, attrs: { ...(head.attrs ?? {}), headline: text } };
}

function applyOne(live: Live, op: SectionOp): SectionOpResult {
  const layout = layoutOf(live.blocks);
  const taken = collectIdsJSON(live.blocks);
  const firstSources = layout.sections.find((s) => s.isSources);
  const sourcesStart = firstSources ? firstSources.start : live.blocks.length;

  if (op.kind === "insert_after" || op.kind === "insert_end") {
    let at: number;
    if (op.kind === "insert_end") at = sourcesStart;
    else if (op.afterSid === null) {
      const title = layout.sections.find((s) => s.isTitle);
      at = title ? title.ownEnd : layout.preambleEnd;
    } else {
      const span = contentSpan(layout, op.afterSid);
      if (!span) return { ok: false, reason: "missing" };
      at = span.subtreeEnd;
      // Never inside or after the managed Sources section.
      if (firstSources && span.start < firstSources.start && at > firstSources.start) {
        at = firstSources.start;
      }
    }
    const nodes = markBlocks(nodesFromMarkdown(op.markdown, taken), op.mark);
    if (!nodes.length) return { ok: false, reason: "empty" };
    insertBlocks(live, at, toPM(nodes));
    return { ok: true, sid: null, insertedSids: headingSids(nodes) };
  }

  const span = contentSpan(layout, op.sid);
  if (!span) return { ok: false, reason: "missing" };
  const current = blocksHash(live.blocks.slice(span.start, span.ownEnd));
  if (current !== op.expectHash) return { ok: false, reason: "changed" };

  if (op.kind === "append_to_section") {
    const nodes = markBlocks(nodesFromMarkdown(op.markdown, taken), op.mark);
    if (!nodes.length) return { ok: false, reason: "empty" };
    insertBlocks(live, span.ownEnd, toPM(nodes));
    fillHeadline(live, span.start, op.headline);
    return { ok: true, sid: op.sid, insertedSids: headingSids(nodes) };
  }

  // replace_section: the heading keeps its element, sid, headline and level.
  taken.delete(op.sid);
  // The ids of the body being replaced are free again: a table the Markdown carries on keeps its id (a chart that
  // points at it keeps pointing at it).
  for (const id of collectIdsJSON(live.blocks.slice(span.start + 1, span.ownEnd))) taken.delete(id);
  const nodes = nodesFromMarkdown(op.markdown, taken);
  const oldHead = live.blocks[span.start]!;
  // A filing marks only what is new to the section: a body block kept as it was is not "new material".
  if (op.mark) {
    const kept = new Set(
      live.blocks.slice(span.start + 1, span.ownEnd).map((b) => blocksHash([b]))
    );
    // (The leading heading updates the existing element in place, so it is never an inserted block.)
    markBlocks(
      nodes.filter((n, i) => !(i === 0 && n.type === "heading") && !kept.has(blocksHash([n]))),
      op.mark
    );
  }
  let body = nodes;
  if (nodes[0]?.type === "heading") {
    const [newHead, ...rest] = nodes;
    body = rest;
    const merged: JNode = {
      ...newHead!,
      attrs: {
        ...(newHead!.attrs ?? {}),
        level: span.level,
        sid: op.sid,
        headline: oldHead.attrs?.headline ?? null,
      },
    };
    if (blocksHash([merged]) !== blocksHash([oldHead]) && textOf(merged).trim()) {
      const pm = schema.nodeFromJSON(merged);
      updateYFragment(live.ydoc, live.els[span.start]!, pm, live.meta);
      live.blocks[span.start] = pm.toJSON() as JNode;
    }
  }
  deleteBlocks(live, span.start + 1, span.ownEnd - span.start - 1);
  insertBlocks(live, span.start + 1, toPM(body));
  fillHeadline(live, span.start, op.headline);
  return { ok: true, sid: op.sid, insertedSids: headingSids(body) };
}

/**
 * Apply section operations in order, in one Yjs transaction. Each op sees
 * the result of the ones before it. An op that cannot apply returns
 * `{ ok: false }` and changes nothing; the others still apply.
 *
 *   - "missing": no such section (or it is the Sources section).
 *   - "changed": the section's current hash is not `expectHash` — someone
 *     edited it since the map was read. Re-read the map and re-plan.
 *   - "empty":   the Markdown parsed to nothing to insert.
 */
export function applySectionOps(
  ydoc: Y.Doc,
  ops: readonly SectionOp[],
  /** Yjs transaction origin, passed to `ydoc.transact`. */
  origin?: unknown
): SectionOpResult[] {
  const results: SectionOpResult[] = [];
  ydoc.transact(() => {
    ensureYIds(ydoc);
    const live = loadLive(ydoc);
    for (const op of ops) results.push(applyOne(live, op));
  }, origin);
  return results;
}

/* ─────────────────────────── Filing undo ────────────────────────── */

export type RemoveFilingResult = {
  /** Top-level blocks removed (the ones carrying `moeFiling=filingId`). */
  removed: number;
  /** Sections whose placeholder was put back. */
  restored: string[];
};

/**
 * Undo of one filing: deletes exactly the top-level blocks carrying `moeFiling=filingId` (nothing else is
 * touched, so later filings and the analyst's typing stay), then puts `placeholders[i].markdown` ("To come")
 * back into each listed section whose own body is now empty, and takes off the headlines it gave existing parts
 * (an analyst's change to one is kept). One transaction.
 */
export function removeFilingBlocks(
  ydoc: Y.Doc,
  filingId: string,
  placeholders: readonly { sid: string; markdown: string }[] = [],
  /** Headlines the filing gave existing parts: cleared where the heading still has exactly that one. */
  headlines: readonly { sid: string; headline: string }[] = [],
  origin?: unknown
): RemoveFilingResult {
  const out: RemoveFilingResult = { removed: 0, restored: [] };
  if (!filingId) return out;
  ydoc.transact(() => {
    const live = loadLive(ydoc);
    for (let i = live.blocks.length - 1; i >= 0; i--) {
      if (filingMarkOf(live.blocks[i]!) !== filingId) continue;
      deleteBlocks(live, i, 1);
      out.removed++;
    }
    const taken = collectIdsJSON(live.blocks);
    for (const p of placeholders) {
      const layout = layoutOf(live.blocks);
      const span = contentSpan(layout, p.sid);
      if (!span || span.ownEnd - span.start !== 1) continue;
      const nodes = nodesFromMarkdown(p.markdown, taken);
      if (!nodes.length) continue;
      insertBlocks(live, span.start + 1, toPM(nodes));
      out.restored.push(p.sid);
    }
    for (const h of headlines) {
      const i = live.blocks.findIndex((b) => b.type === "heading" && b.attrs?.sid === h.sid);
      if (i < 0 || live.blocks[i]!.attrs?.headline !== h.headline) continue;
      live.els[i]!.removeAttribute("headline");
      live.blocks[i] = { ...live.blocks[i]!, attrs: { ...live.blocks[i]!.attrs, headline: null } };
    }
  }, origin);
  return out;
}

/** Top-level blocks (by index) that carry `moeFiling=filingId`, from stored JSON. */
export function filingBlocksJSON(docJson: unknown, filingId: string): number[] {
  const blocks = ((docJson as { content?: JNode[] } | null)?.content ?? []) as JNode[];
  return blocks.flatMap((b, i) => (filingMarkOf(b) === filingId ? [i] : []));
}

/* ─────────────────────────── Sources ────────────────────────────── */

/**
 * One entry as a list item: "[Title](url) — url" (moe-report's footnote shape, without a date). An Exa library
 * page also says so (#53): it has no text and no link to the original, so the analyst must know it can't be checked.
 */
function entryItem(e: SourceEntry): JNode {
  const title = e.title.trim() || e.url;
  const exa =
    e.url && isExaLibraryUrl(e.url) ? [{ type: "text", text: ` (${EXA_LIBRARY_LABEL})` }] : [];
  // The link mark keeps the address (the app opens an uploaded file from it, and the list reads back from it);
  // the address is PRINTED only when it is a web link.
  const content: JNode[] = e.url
    ? [
        { type: "text", text: title, marks: [{ type: "link", attrs: { href: e.url } }] },
        ...(title !== e.url && isWebUrl(e.url) ? [{ type: "text", text: ` — ${e.url}` }] : []),
        ...exa,
      ]
    : [{ type: "text", text: title }];
  return { type: "listItem", content: [{ type: "paragraph", content }] };
}

const isWebUrl = (u: string): boolean => /^https?:\/\//i.test(u.trim());

/** An internal address printed as text (document://, saved://, offer://, job:// …), with its " — " lead-in. */
const INTERNAL_ADDR_RE = /\s*(?:[—–-]\s*)?\b(?!https?:)[a-z][a-z0-9+.-]*:\/\/\S*/gi;

/**
 * The document as a reader or a file should see its Sources list: a link is printed only when it is a web (http/https)
 * address. An uploaded file's internal address (`document://<id>`) is dropped from the printed text and from the
 * link, leaving its name. Handles documents that already hold the address as text. Pure; leaves the input alone and
 * every block outside the Sources section(s) as is. Use for what leaves the app (share reader, .docx), not for what
 * Moe reads or the editor holds (they need the address to open the file).
 */
export function printableSources<T>(json: T): T {
  const doc = json as unknown as { content?: JNode[] } | null;
  const blocks = doc?.content;
  if (!Array.isArray(blocks)) return json;
  const spans = layoutOf(blocks).sections.filter((s) => s.isSources);
  if (!spans.length) return json;
  const clean = (n: JNode): JNode => {
    if (n.type === "text") {
      const marks = n.marks?.filter(
        (m) => !(m.type === "link" && !isWebUrl(String(m.attrs?.href ?? "")))
      );
      const text = (n.text ?? "").replace(INTERNAL_ADDR_RE, "");
      return { ...n, text, ...(n.marks ? { marks: marks?.length ? marks : undefined } : {}) };
    }
    if (!n.content) return n;
    return {
      ...n,
      content: n.content.map(clean).filter((c) => !(c.type === "text" && !c.text)),
    };
  };
  const out = blocks.map((b, i) =>
    spans.some((s) => i > s.start && i < s.subtreeEnd) ? clean(b) : b
  );
  return { ...(doc as object), content: out } as unknown as T;
}

/** Ordered lists for `sources`, split where numbers skip so each item shows its own number. */
function sourceLists(sources: readonly SourceEntry[]): JNode[] {
  const lists: JNode[] = [];
  let cur: JNode | null = null;
  let expect = -1;
  for (const e of [...sources].sort((a, b) => a.n - b.n)) {
    if (!cur || e.n !== expect) {
      cur = { type: "orderedList", attrs: { start: e.n }, content: [] };
      lists.push(cur);
    }
    cur.content!.push(entryItem(e));
    expect = e.n + 1;
  }
  return lists;
}

const isEntryBlock = (n: JNode): boolean =>
  n.type === "orderedList" ||
  n.type === "bulletList" ||
  (n.type === "paragraph" && /^(?:\[\d{1,4}\]|\d{1,4}[.)])\s+/.test(textOf(n).trim()));

/**
 * Deletes the Sources entries numbered `drop` where they are: whole paragraphs or list blocks, or the tail items of
 * an ordered list (so no later item changes number). False, with nothing written, when that is not possible.
 */
function dropEntriesInPlace(live: Live, drop: ReadonlySet<number>): boolean {
  const cuts: { i: number; from?: number; count?: number }[] = [];
  const found = new Set<number>();
  for (const sp of layoutOf(live.blocks).sections.filter((x) => x.isSources)) {
    let next = 1;
    for (let i = sp.start + 1; i < sp.ownEnd; i++) {
      const b = live.blocks[i]!;
      if (b.type === "orderedList" || b.type === "bulletList") {
        const start = b.type === "orderedList" ? Number(b.attrs?.start) || 1 : next;
        const items = b.content ?? [];
        const hit = items.flatMap((_, k) => (drop.has(start + k) ? [k] : []));
        next = start + items.length;
        if (!hit.length) continue;
        if (b.type === "bulletList" || hit.length !== items.length - hit[0]!) return false;
        hit.forEach((k) => found.add(start + k));
        cuts.push(hit[0] === 0 ? { i } : { i, from: hit[0]!, count: hit.length });
      } else if (b.type === "paragraph") {
        const m = /^(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s+/.exec(textOf(b).trim());
        if (!m) continue;
        const n = Number(m[1] ?? m[2]);
        next = n + 1;
        if (drop.has(n)) {
          found.add(n);
          cuts.push({ i });
        }
      }
    }
  }
  if (found.size !== drop.size) return false;
  for (const c of cuts.sort((x, y) => y.i - x.i)) {
    if (c.from === undefined) deleteBlocks(live, c.i, 1);
    else live.els[c.i]!.delete(c.from, c.count!);
  }
  return true;
}

/**
 * Filing undo: drops the Sources entries numbered `ns` (the ones a filing added) that no block outside Sources
 * still cites as [n]. Never renumbers: the rest keep their numbers. When no entry and no note is left, the Sources
 * section goes too (it was the filing's). Returns the numbers removed.
 */
export function removeSources(ydoc: Y.Doc, ns: readonly number[], origin?: unknown): number[] {
  const drop = new Set(ns);
  const removed: number[] = [];
  if (!drop.size) return removed;
  ydoc.transact(() => {
    const live = loadLive(ydoc);
    const current = sourcesOf(live.blocks);
    const cited = new Set(
      documentMap({ type: "doc", content: live.blocks }).sections.flatMap((x) => x.citations)
    );
    const kept = current.filter((e) => !drop.has(e.n) || cited.has(e.n));
    for (const e of current) if (!kept.includes(e)) removed.push(e.n);
    if (!removed.length) return;
    if (kept.length) {
      // Untouched entries stay exactly as written; a rebuild only when an item mid-list must go.
      if (!dropEntriesInPlace(live, new Set(removed))) writeSourcesSection(ydoc, kept);
      return;
    }
    const spans = layoutOf(live.blocks).sections.filter((x) => x.isSources);
    for (const sp of [...spans].reverse()) {
      const body = live.blocks.slice(sp.start + 1, sp.ownEnd);
      const notes = body.some((b) => !isEntryBlock(b) && !isEmptyParagraph(b));
      if (notes) {
        for (let i = sp.ownEnd - 1; i > sp.start; i--)
          if (isEntryBlock(live.blocks[i]!)) deleteBlocks(live, i, 1);
      } else deleteBlocks(live, sp.start, sp.ownEnd - sp.start);
    }
  }, origin);
  return removed.sort((a, b) => a - b);
}

/**
 * Rebuild the single managed "Sources" section from `sources`, in its own
 * transaction (nests into the caller's). Keeps the first Sources heading
 * (its element, level and sid) and any note paragraphs under it (e.g. the
 * "†" note); merges duplicate Sources sections from older documents into
 * that one; appends a new "## Sources" at the end when there is none.
 * An empty `sources` leaves the document as it is.
 */
export function writeSourcesSection(
  ydoc: Y.Doc,
  sources: readonly SourceEntry[],
  origin?: unknown
): void {
  if (!sources.length) return;
  ydoc.transact(() => {
    ensureYIds(ydoc);
    const live = loadLive(ydoc);
    const layout = layoutOf(live.blocks);
    const spans = layout.sections.filter((s) => s.isSources);
    const lists = sourceLists(sources);

    if (!spans.length) {
      const head: JNode = {
        type: "heading",
        attrs: { level: 2, sid: newId() },
        content: [{ type: "text", text: "Sources" }],
      };
      let at = live.blocks.length;
      while (at > 0 && isEmptyParagraph(live.blocks[at - 1]!)) at--;
      ensureIdsJSON([head, ...lists], collectIdsJSON(live.blocks));
      insertBlocks(live, at, toPM([head, ...lists]));
      return;
    }

    const first = spans[0]!;
    const notes: JNode[] = [];
    for (const s of spans) {
      for (const b of live.blocks.slice(s.start + 1, s.ownEnd)) {
        if (!isEntryBlock(b) && !isEmptyParagraph(b)) notes.push(b);
      }
    }
    // Through the schema so defaults (e.g. link target/rel) match what the doc holds.
    const body = [...lists, ...notes].map((n) => schema.nodeFromJSON(n).toJSON() as JNode);
    const currentBody = live.blocks.slice(first.start + 1, first.ownEnd);
    const unchanged = spans.length === 1 && blocksHash(currentBody) === blocksHash(body);
    if (unchanged) return;

    // Later duplicates first (indexes of earlier blocks stay valid).
    for (const s of spans.slice(1).reverse()) deleteBlocks(live, s.start, s.ownEnd - s.start);
    deleteBlocks(live, first.start + 1, first.ownEnd - first.start - 1);
    ensureIdsJSON(body, collectIdsJSON(live.blocks));
    insertBlocks(live, first.start + 1, toPM(body));
  }, origin);
}
