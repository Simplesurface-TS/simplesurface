// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/react";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { common, createLowlight } from "lowlight";
import {
  askMoeAboutSelection,
  selectedBlockIds,
  selectedText,
  selectionToSend,
  trackSelectionForMoe,
} from "../ask-moe";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { doc, h, p } from "./cards-fixture";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  useWorkspaceStore.getState().setPendingMoeQuote(null);
  useWorkspaceStore.getState().setMoeDocSelection(null);
});

function make() {
  const element = document.body.appendChild(document.createElement("div"));
  editor = new Editor({
    element,
    extensions: editorExtensions({ lowlight: createLowlight(common) }),
    content: doc(
      h(2, "Market", { sid: "sidmarket1" }),
      {
        type: "paragraph",
        attrs: { bid: "bidpara001" },
        content: [{ type: "text", text: "First para." }],
      },
      {
        type: "paragraph",
        attrs: { bid: "bidpara002" },
        content: [{ type: "text", text: "Second para." }],
      },
      p("")
    ) as never,
  });
  return editor;
}

/** Selects from the `from`-th character of the first block holding `a` to the `to`-th of the one holding `b`. */
function select(e: Editor, a: string, from: number, b: string, to: number) {
  let start = -1;
  let end = -1;
  e.state.doc.forEach((node, pos) => {
    if (node.textContent === a) start = pos + 1 + from;
    if (node.textContent === b) end = pos + 1 + to;
  });
  e.commands.setTextSelection({ from: start, to: end });
}

describe("Ask Moe on a simpledoc selection", () => {
  it("quotes the selected words into Moe's message box, the place naming the blocks they span", () => {
    const e = make();
    select(e, "First para.", 6, "Second para.", 6);
    expect(selectedText(e)).toBe("para. Second");
    expect(selectedBlockIds(e)).toEqual(["bidpara001", "bidpara002"]);
    expect(askMoeAboutSelection(e, "doc-1")).toBe(true);
    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(true);
    expect(s.pendingMoeQuote).toEqual({
      text: "para. Second",
      place: {
        documentId: "doc-1",
        kind: "simpledoc",
        name: "simpledoc",
        paragraphs: [],
        blockIds: ["bidpara001", "bidpara002"],
      },
    });
  });

  it("does nothing with no words selected", () => {
    const e = make();
    select(e, "First para.", 2, "First para.", 2);
    expect(askMoeAboutSelection(e, "doc-1")).toBe(false);
    expect(useWorkspaceStore.getState().pendingMoeQuote).toBeNull();
  });
});

describe("Point Moe at a passage", () => {
  it("keeps the last words selected for Moe, with their blocks; a collapsed selection drops them", () => {
    const e = make();
    const stop = trackSelectionForMoe(e, "doc-1");
    select(e, "Second para.", 0, "Second para.", 6);
    expect(useWorkspaceStore.getState().moeDocSelection).toEqual({
      text: "Second",
      place: {
        documentId: "doc-1",
        kind: "simpledoc",
        name: "simpledoc",
        paragraphs: [],
        blockIds: ["bidpara002"],
      },
    });
    select(e, "First para.", 2, "First para.", 2);
    expect(useWorkspaceStore.getState().moeDocSelection).toBeNull();
    select(e, "First para.", 0, "First para.", 5);
    expect(useWorkspaceStore.getState().moeDocSelection?.text).toBe("First");
    // The simpledoc closes: its selection goes with it.
    stop();
    expect(useWorkspaceStore.getState().moeDocSelection).toBeNull();
  });

  it("a change to the text never brings back a selection that was sent or dropped; it refreshes an attached one", () => {
    const e = make();
    trackSelectionForMoe(e, "doc-1");
    select(e, "Second para.", 0, "Second para.", 6);
    expect(useWorkspaceStore.getState().moeDocSelection?.text).toBe("Second");
    // Sent, or × pressed: the editor still holds the selection.
    useWorkspaceStore.getState().setMoeDocSelection(null);
    // Someone types above it (a collaborator, or Moe's edit landing): the selection only moves.
    e.view.dispatch(e.state.tr.insertText("x", 1));
    expect(useWorkspaceStore.getState().moeDocSelection).toBeNull();
    // The analyst selects again: it is attached, and a later change above it keeps it, moved.
    select(e, "First para.", 0, "First para.", 5);
    e.view.dispatch(e.state.tr.insertText("y", 1));
    expect(useWorkspaceStore.getState().moeDocSelection?.text).toBe("First");
  });

  it("Ask Moe turns the selection into a card, and the chip goes", () => {
    const e = make();
    trackSelectionForMoe(e, "doc-1");
    select(e, "First para.", 0, "First para.", 5);
    expect(useWorkspaceStore.getState().moeDocSelection).not.toBeNull();
    askMoeAboutSelection(e, "doc-1");
    expect(useWorkspaceStore.getState().moeDocSelection).toBeNull();
    expect(useWorkspaceStore.getState().pendingMoeQuote?.text).toBe("First");
  });

  it("goes with a message only from the simpledoc open beside the chat, and not beside an Ask Moe card", () => {
    const selection = {
      text: "Growth",
      place: {
        documentId: "doc-1",
        kind: "simpledoc" as const,
        name: "Memo",
        paragraphs: [],
        blockIds: ["b1"],
      },
    };
    const base = { selection, activeDocumentId: "doc-1", docPanelOpen: true, quotes: [] };
    expect(selectionToSend(base)).toBe(selection);
    expect(selectionToSend({ ...base, selection: null })).toBeNull();
    expect(selectionToSend({ ...base, docPanelOpen: false })).toBeNull();
    expect(selectionToSend({ ...base, activeDocumentId: "doc-2" })).toBeNull();
    expect(selectionToSend({ ...base, quotes: [{ place: { kind: "simpledoc" } }] })).toBeNull();
    // A Reply card on an answer, or a DOCX passage, leaves it be.
    expect(selectionToSend({ ...base, quotes: [{}, { place: { kind: "docx" } }] })).toBe(selection);
  });
});
