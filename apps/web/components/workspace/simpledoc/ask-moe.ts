/**
 * The analyst's selection in the simpledoc, for Moe. Two ways in, one shape (a quote whose place names the simpledoc
 * and the top-level blocks the words span, so "rewrite this" changes exactly those blocks through edit_simpledoc):
 *
 *   "Ask Moe" on the selection: the words go into Moe's message box as a quote card (`quoteToMoe`). Nothing is sent.
 *   Point Moe at a passage: while words are selected in the open simpledoc, a quiet chip above Moe's message box says
 *     so, and the selection goes with the next message as that quote (moe-prompt.tsx). The editor keeps its selection
 *     when the chat box takes the focus, so the last one made stays until it is collapsed, the simpledoc closes, the
 *     message is sent or the chip's × drops it.
 */
import type { Editor } from "@tiptap/react";
import { blockIdOf } from "@simplesurface/simpledoc";
import { cutQuote, type MoeQuotePlace } from "@simplesurface/shared";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore, type PendingMoeQuote } from "@/lib/workspace-store";

type EditorLike = Pick<Editor, "state">;

/** The ids of the top-level blocks the selection touches, in document order. */
export function selectedBlockIds(editor: EditorLike): string[] {
  const { from, to } = editor.state.selection;
  const out: string[] = [];
  editor.state.doc.forEach((node, pos) => {
    if (pos + node.nodeSize <= from || pos >= to) return;
    const id = blockIdOf({ type: node.type.name, attrs: node.attrs });
    if (id) out.push(id);
  });
  return out.slice(0, 50);
}

/** The selected words, as the analyst reads them (blocks joined by a space). */
export function selectedText(editor: EditorLike): string {
  const { from, to } = editor.state.selection;
  return editor.state.doc.textBetween(from, to, " ", " ").replace(/\s+/g, " ").trim();
}

/** The selection as a quote for Moe: its words (cut as the server cuts them) and its place. Null when none. */
function selectionQuote(editor: EditorLike, documentId: string): PendingMoeQuote | null {
  const text = selectedText(editor);
  if (!text) return null;
  const title = useDocumentStore.getState().docsById[documentId]?.title?.trim() || "simpledoc";
  const place: MoeQuotePlace = {
    documentId,
    kind: "simpledoc",
    name: title.slice(0, 300),
    paragraphs: [],
    blockIds: selectedBlockIds(editor),
  };
  return { text: cutQuote(text), place };
}

/** Sends the selection to Moe's message box. False when nothing is selected. */
export function askMoeAboutSelection(editor: EditorLike, documentId: string): boolean {
  const quote = selectionQuote(editor, documentId);
  if (!quote) return false;
  // It is a card now: the chip would say the same thing twice.
  useWorkspaceStore.getState().setMoeDocSelection(null);
  useWorkspaceStore.getState().quoteToMoe(quote);
  return true;
}

type SelectionUpdate = (props: { transaction: { docChanged: boolean } }) => void;
type SelectionSource = EditorLike & {
  on(event: "selectionUpdate", fn: SelectionUpdate): unknown;
  off(event: "selectionUpdate", fn: SelectionUpdate): unknown;
};

/**
 * Keeps Moe's view of the selection in this simpledoc current: words selected → it is the one Moe will see; the
 * selection collapsed → none. A change to the text (a collaborator typing, Moe's own edit landing) only moves the
 * selection: it refreshes one already attached and never brings back one that was sent or dropped with ×. Returns
 * the unsubscribe, which also drops this simpledoc's selection (it closed).
 */
export function trackSelectionForMoe(editor: SelectionSource, documentId: string): () => void {
  const store = () => useWorkspaceStore.getState();
  const mine = () => store().moeDocSelection?.place?.documentId === documentId;
  const onSelection: SelectionUpdate = ({ transaction }) => {
    if (transaction.docChanged && !mine()) return;
    const quote = selectionQuote(editor, documentId);
    if (quote) store().setMoeDocSelection(quote);
    else if (mine()) store().setMoeDocSelection(null);
  };
  editor.on("selectionUpdate", onSelection);
  return () => {
    editor.off("selectionUpdate", onSelection);
    if (mine()) store().setMoeDocSelection(null);
  };
}

/**
 * The selection that goes with the next message, if any: only from the simpledoc open beside the chat, and not when
 * the message already carries a passage from a simpledoc ("Ask Moe"): Moe edits one selection a turn.
 */
export function selectionToSend(input: {
  selection: PendingMoeQuote | null;
  activeDocumentId: string | null;
  docPanelOpen: boolean;
  quotes: readonly { place?: { kind: string } }[];
}): (PendingMoeQuote & { place: MoeQuotePlace }) | null {
  const { selection } = input;
  if (!selection?.place || selection.place.kind !== "simpledoc") return null;
  if (!input.docPanelOpen || selection.place.documentId !== input.activeDocumentId) return null;
  if (input.quotes.some((q) => q.place?.kind === "simpledoc")) return null;
  return selection as PendingMoeQuote & { place: MoeQuotePlace };
}
