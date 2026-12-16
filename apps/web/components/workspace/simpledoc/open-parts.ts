/**
 * The parts (headings) of a simpledoc that is open, for the composer's "@" menu. The chat has no handle on the editor,
 * so each mounted editor registers a reader here (the way `registerFilingScroller` does for "Show"). Only an open
 * simpledoc has one: parts of other simpledocs are not offered.
 */

type JNode = { type?: string; content?: JNode[]; text?: string };

const readers = new Map<string, () => string[]>();

/** Register the reader of a mounted editor. Returns the unregister function (call it on unmount). */
export function registerPartsReader(documentId: string, read: () => string[]): () => void {
  readers.set(documentId, read);
  return () => {
    if (readers.get(documentId) === read) readers.delete(documentId);
  };
}

/** The headings of the open simpledoc, in document order; empty when it is not mounted. */
export function readOpenParts(documentId: string): string[] {
  return readers.get(documentId)?.() ?? [];
}

const textOf = (node: JNode): string => node.text ?? (node.content ?? []).map(textOf).join("");

/** The text of every top-level heading in an editor's JSON, blanks and repeats left out. */
export function partsOf(docJson: unknown): string[] {
  const blocks = (docJson as JNode | null)?.content ?? [];
  const seen = new Set<string>();
  for (const block of blocks) {
    if (block.type !== "heading") continue;
    const title = textOf(block).replace(/\s+/g, " ").trim();
    if (title) seen.add(title);
  }
  return [...seen];
}
