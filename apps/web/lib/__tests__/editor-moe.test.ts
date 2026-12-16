/**
 * "Ask Moe" in the DOCX editor, on the page's side: the bridge's selection becomes a quote for Moe's message box that
 * names the file and carries the paragraphs it sits in; the store opens Moe on the Chat tab with it waiting, and sends
 * nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { MOE_QUOTE_MAX_CHARS } from "@simplesurface/shared";
import { selectionQuote } from "../editor-moe";
import { useWorkspaceStore } from "../workspace-store";

const DOC = "00000000-0000-4000-8000-0000000000d1";
const FILE = { documentId: DOC, name: "Q3 memo.docx" };

describe("selectionQuote", () => {
  it("quotes the selected words, with the file and the paragraphs they sit in", () => {
    const q = selectionQuote(
      {
        text: "grew 12%",
        paragraphs: [{ index: 3, text: "Revenue grew 12% in FY25." }],
        count: 9,
      },
      FILE
    );
    expect(q).toEqual({
      text: "grew 12%",
      place: {
        documentId: DOC,
        kind: "docx",
        name: "Q3 memo.docx",
        paragraphs: [{ index: 3, text: "Revenue grew 12% in FY25." }],
      },
    });
  });

  it("with only a cursor, quotes the paragraph it is in", () => {
    const q = selectionQuote(
      { text: "", paragraphs: [{ index: 0, text: "Intro paragraph." }], count: 2 },
      FILE
    );
    expect(q?.text).toBe("Intro paragraph.");
  });

  it("gives nothing for an empty selection or a failed read", () => {
    expect(selectionQuote({ text: "", paragraphs: [], count: 1 }, FILE)).toBeNull();
    expect(selectionQuote(null, FILE)).toBeNull();
    expect(selectionQuote("garbage", FILE)).toBeNull();
  });

  it("cuts a long selection the way every quote is cut", () => {
    const q = selectionQuote(
      { text: "x".repeat(MOE_QUOTE_MAX_CHARS + 50), paragraphs: [], count: 1 },
      FILE
    );
    expect(q!.text.length).toBe(MOE_QUOTE_MAX_CHARS);
    expect(q!.text.endsWith("…")).toBe(true);
  });
});

describe("quoteToMoe", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ moePanelOpen: false, pendingMoeQuote: null });
  });

  it("opens Moe on the Chat tab with the quote waiting for the message box", () => {
    const quote = { text: "grew 12%" };
    useWorkspaceStore.getState().quoteToMoe(quote);
    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(true);
    expect(s.moePanelTab).toBe("chat");
    expect(s.pendingMoeQuote).toEqual(quote);
  });
});
