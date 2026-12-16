/**
 * simple.docs — server-side Yjs helpers.
 *
 * These run in the Fastify API: seeding a brand-new doc, applying an
 * agent's Markdown edit to the shared Yjs state, and deriving the
 * denormalised snapshot columns (`content_json` / `content_text` /
 * `word_count`) that power search, previews and share renders.
 *
 * The XML fragment key is `"default"` — the field Tiptap's
 * Collaboration extension binds to. Everything here goes through
 * `@tiptap/y-tiptap` (Tiptap's maintained fork of `y-prosemirror`),
 * the exact library the browser editor uses, so the state the server
 * writes and the state the editor reads never diverge.
 */
import * as Y from "yjs";
import { initProseMirrorDoc, prosemirrorJSONToYDoc, updateYFragment } from "@tiptap/y-tiptap";
import type { Node as PMNode } from "prosemirror-model";
import { schema } from "./schema.js";
import {
  docToPlainText,
  emptyDocJSON,
  markdownToDoc,
  wordCount,
  type SimpleDocJSON,
} from "./serialize.js";
import { collectIdsJSON, ensureIdsJSON } from "./ids.js";

// Section-level operations + the managed Sources section (smart update).
export {
  applySectionOps,
  ensureYIds,
  filingBlocksJSON,
  filingMarkOf,
  removeFilingBlocks,
  removeSources,
  printableSources,
  sectionHashesOfYDoc,
  sourcesOfYDoc,
  writeSourcesSection,
  type RemoveFilingResult,
  type SectionOp,
  type SectionOpResult,
} from "./sections.js";

/** The Yjs XML fragment key Tiptap's Collaboration extension uses. */
export const FRAGMENT_KEY = "default";

export type MarkdownEditMode = "replace" | "append" | "prepend";

export interface SimpleDocSnapshot {
  json: SimpleDocJSON;
  text: string;
  wordCount: number;
}

type BindingMeta = ReturnType<typeof initProseMirrorDoc>["meta"];

/** Yjs update representing a fresh, empty simple.doc (one paragraph). */
export function emptyStateUpdate(): Uint8Array {
  const ydoc = prosemirrorJSONToYDoc(schema, emptyDocJSON(), FRAGMENT_KEY);
  const update = Y.encodeStateAsUpdate(ydoc);
  ydoc.destroy();
  return update;
}

function loadDoc(stateUpdate: Uint8Array): {
  ydoc: Y.Doc;
  frag: Y.XmlFragment;
  doc: PMNode;
  meta: BindingMeta;
} {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, stateUpdate);
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const { doc, meta } = initProseMirrorDoc(frag, schema);
  return { ydoc, frag, doc, meta };
}

function currentJSON(doc: PMNode): SimpleDocJSON {
  if (doc.content.size === 0) return emptyDocJSON();
  return doc.toJSON() as SimpleDocJSON;
}

function contentOf(json: SimpleDocJSON): unknown[] {
  return Array.isArray(json.content) ? json.content : [];
}

function isEmptyParagraph(node: unknown): boolean {
  return (
    !!node &&
    typeof node === "object" &&
    (node as { type?: string }).type === "paragraph" &&
    !(node as { content?: unknown[] }).content?.length
  );
}

/**
 * A blank simpledoc: nothing in it but empty paragraphs (as a new one is). Version restore refuses one, so a restore
 * never writes an empty body over the analyst's text. Not the word count: a part of only a chart is 0 words, not blank.
 */
export function isBlankDocJSON(json: unknown): boolean {
  const content = (json as { content?: unknown } | null)?.content;
  return !Array.isArray(content) || content.every(isEmptyParagraph);
}

/** Merge new Markdown content into an existing document's content array. */
function mergeContent(existing: unknown[], incoming: unknown[], mode: MarkdownEditMode): unknown[] {
  let next: unknown[];
  if (mode === "replace" || incoming.length === 0) {
    next = incoming;
  } else if (mode === "append") {
    // Drop a single trailing empty paragraph so appending onto a fresh
    // (empty) doc doesn't leave a blank line on top.
    const trimmed =
      existing.length >= 1 && isEmptyParagraph(existing[existing.length - 1])
        ? existing.slice(0, -1)
        : existing;
    next = [...trimmed, ...incoming];
  } else {
    const trimmed =
      existing.length >= 1 && isEmptyParagraph(existing[0]) ? existing.slice(1) : existing;
    next = [...incoming, ...trimmed];
  }
  return next.length === 0 ? contentOf(emptyDocJSON()) : next;
}

/**
 * Apply a Markdown edit in-place to a live Y.Doc's `"default"` fragment
 * (the one Tiptap's Collaboration extension binds to). Runs inside a
 * transaction so Hocuspocus broadcasts the change to connected clients
 * and schedules its own persist. Use this when the document is already
 * open in the collaboration server; use `applyMarkdownEdit` (below)
 * when it is not.
 */
export function applyMarkdownEditToDoc(
  ydoc: Y.Doc,
  mode: MarkdownEditMode,
  markdown: string,
  /** Yjs transaction origin — passed straight to `ydoc.transact`. The
   *  collaboration server uses it to attribute the persist. */
  origin?: unknown
): void {
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const { doc, meta } = initProseMirrorDoc(frag, schema);
  const existing = contentOf(currentJSON(doc));
  const incoming = contentOf(markdownToDoc(markdown));
  // Stable ids: blocks already in the doc keep theirs (append/prepend);
  // incoming blocks get fresh ones unless the Markdown carries unused ids
  // (`docToMarkdown(json, { ids: true })` round trips keep them).
  ensureIdsJSON(incoming, mode === "replace" ? new Set() : collectIdsJSON(existing));
  const nextContent = mergeContent(existing, incoming, mode);
  ensureIdsJSON(nextContent); // legacy blocks with no id get one too
  const nextNode = schema.nodeFromJSON({ type: "doc", content: nextContent });
  ydoc.transact(() => {
    updateYFragment(ydoc, frag, nextNode, meta);
  }, origin);
}

/**
 * Replace a live Y.Doc's content with a ProseMirror JSON document (used
 * by version restore). Diffs through `updateYFragment`, so blocks equal
 * to the target stay the same Y elements; everything else is rewritten.
 * A collaborator typing in a rewritten block at that moment can see the
 * keystroke land in the replaced text or be lost — restore is a
 * whole-document operation.
 */
export function applyDocJSONToDoc(ydoc: Y.Doc, json: SimpleDocJSON, origin?: unknown): void {
  const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
  const { meta } = initProseMirrorDoc(frag, schema);
  const content = contentOf(json);
  const nextNode = schema.nodeFromJSON({
    type: "doc",
    content: content.length ? content : contentOf(emptyDocJSON()),
  });
  ydoc.transact(() => {
    updateYFragment(ydoc, frag, nextNode, meta);
  }, origin);
}

/**
 * Apply a Markdown edit to a detached Yjs state and return the full
 * updated state. Diffs the new document against the existing fragment
 * (via `updateYFragment`) so the write merges cleanly with any client
 * that reconnects holding older state.
 */
export function applyMarkdownEdit(
  stateUpdate: Uint8Array,
  mode: MarkdownEditMode,
  markdown: string
): Uint8Array {
  const { ydoc } = loadDoc(stateUpdate);
  applyMarkdownEditToDoc(ydoc, mode, markdown);
  const update = Y.encodeStateAsUpdate(ydoc);
  ydoc.destroy();
  return update;
}

/** Denormalised snapshot for the `simple_docs` mirror columns. */
export function deriveSnapshot(stateUpdate: Uint8Array): SimpleDocSnapshot {
  const { ydoc, doc } = loadDoc(stateUpdate);
  const json = currentJSON(doc);
  ydoc.destroy();
  return { json, text: docToPlainText(json), wordCount: wordCount(json) };
}
