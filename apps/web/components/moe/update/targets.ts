/**
 * Which simple.doc /update and /docx act on, in the order the analyst would expect:
 *   1. the simple.doc open beside the chat;
 *   2. else one @-mentioned in the message;
 *   3. else none: the chat asks (a choice card listing the workspace's simple.docs).
 */

export interface TargetDoc {
  id: string;
  title: string;
}

interface DocLike {
  id: string;
  title: string;
  format: string;
}

export function resolveTarget(input: {
  docsById: Record<string, DocLike>;
  activeDocumentId: string | null;
  /** The document panel is open beside the chat. */
  docPanelOpen: boolean;
  /** Ids of the documents @-mentioned for the next message, in the order they were added. */
  mentionedDocumentIds: string[];
}): TargetDoc | null {
  const { docsById, activeDocumentId, docPanelOpen, mentionedDocumentIds } = input;
  const open = activeDocumentId ? docsById[activeDocumentId] : undefined;
  if (open && open.format === "simpledoc" && docPanelOpen) {
    return { id: open.id, title: open.title || "Untitled" };
  }
  for (const id of mentionedDocumentIds) {
    const doc = docsById[id];
    if (doc && doc.format === "simpledoc") return { id: doc.id, title: doc.title || "Untitled" };
  }
  return null;
}

/** A simple.doc is open beside the chat (not merely @-mentioned). */
export function isSimpleDocOpen(input: {
  docsById: Record<string, DocLike>;
  activeDocumentId: string | null;
  docPanelOpen: boolean;
}): boolean {
  const open = input.activeDocumentId ? input.docsById[input.activeDocumentId] : undefined;
  return Boolean(open && open.format === "simpledoc" && input.docPanelOpen);
}

/** Every simple.doc in the workspace, the open one first, then by title. */
export function listSimpleDocs(
  docsById: Record<string, DocLike>,
  activeDocumentId: string | null
): TargetDoc[] {
  return Object.values(docsById)
    .filter((d) => d.format === "simpledoc")
    .sort((a, b) => {
      if (a.id === activeDocumentId) return -1;
      if (b.id === activeDocumentId) return 1;
      return a.title.localeCompare(b.title);
    })
    .map((d) => ({ id: d.id, title: d.title || "Untitled" }));
}
