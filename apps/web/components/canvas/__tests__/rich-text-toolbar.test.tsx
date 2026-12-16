// @vitest-environment jsdom

/**
 * RichTextToolbar — render + interaction contract.
 *
 * Pins:
 *   - Returns null when editor is null (no DOM mounted).
 *   - Mounting with a live editor renders the BubbleMenu wrapper.
 *   - Clicking a format button calls the matching chain on the editor.
 *   - Link button prompts and either sets or unsets the link mark.
 *
 * We use a real Tiptap editor (StarterKit, which v3 bundles Underline
 * + Link) created inside the test so the toolbar's
 * `editor.isActive(...)` / `chain()` calls hit a real surface, not a
 * hand-rolled mock. JSDOM doesn't compute layout, so the BubbleMenu's
 * positioning side-effects are inert in tests — that's fine; we
 * exercise the rendered buttons via `data-testid`.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { RichTextToolbar } from "../rich-text-toolbar";

// JSDOM doesn't implement getClientRects on Range / Text nodes — ProseMirror's
// view layer calls these to compute selection geometry, and Tiptap's
// BubbleMenu plugin then calls posToDOMRect on every plugin update. Without
// these stubs the very first dispatch (focus / setTextSelection) throws
// `target.getClientRects is not a function` and the test crashes before any
// command runs. We return an empty DOMRectList-shaped object — the menu
// can't position itself meaningfully in JSDOM anyway, and that's fine: we
// exercise the buttons via testIds, not the floating-UI placement.
beforeAll(() => {
  const emptyRectList = (() => {
    const list = [] as unknown as DOMRectList;
    Object.assign(list, { item: () => null });
    return list;
  })();
  const emptyRect: DOMRect = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON: () => ({}),
  };
  if (typeof Range.prototype.getClientRects !== "function") {
    Range.prototype.getClientRects = () => emptyRectList;
  }
  if (typeof Range.prototype.getBoundingClientRect !== "function") {
    Range.prototype.getBoundingClientRect = () => emptyRect;
  }
  // ProseMirror also probes the text node directly when computing coords.
  // Text nodes don't extend Element so we attach to the prototype.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const textProto = Text.prototype as unknown as Record<string, any>;
  if (typeof textProto.getClientRects !== "function") {
    textProto.getClientRects = () => emptyRectList;
  }
  if (typeof textProto.getBoundingClientRect !== "function") {
    textProto.getBoundingClientRect = () => emptyRect;
  }
});

function makeEditor(html: string): Editor {
  // Build the editor against a detached DOM node — JSDOM keeps it
  // alive long enough for the toolbar's `editor.chain()...run()` calls
  // to mutate state during the test.
  const host = document.createElement("div");
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    // StarterKit v3 bundles Underline + Link.
    extensions: [StarterKit.configure({ link: { openOnClick: false } })],
    content: html,
  });
  return editor;
}

function selectAll(editor: Editor) {
  const docSize = editor.state.doc.content.size;
  editor.chain().focus().setTextSelection({ from: 1, to: docSize }).run();
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RichTextToolbar — null editor", () => {
  it("renders nothing when editor is null", () => {
    const { container } = render(<RichTextToolbar editor={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("RichTextToolbar — inline marks", () => {
  let editor: Editor;

  beforeEach(() => {
    editor = makeEditor("<p>The analyst clicked Bold.</p>");
    selectAll(editor);
    render(<RichTextToolbar editor={editor} />);
  });

  it("toggles bold on click", () => {
    expect(editor.isActive("bold")).toBe(false);
    fireEvent.click(screen.getByTestId("rich-text-toolbar-bold"));
    expect(editor.isActive("bold")).toBe(true);
    fireEvent.click(screen.getByTestId("rich-text-toolbar-bold"));
    expect(editor.isActive("bold")).toBe(false);
  });

  it("toggles italic on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-italic"));
    expect(editor.isActive("italic")).toBe(true);
  });

  it("toggles underline on click (StarterKit doesn't ship it — extension wires in)", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-underline"));
    expect(editor.isActive("underline")).toBe(true);
  });

  it("toggles strike on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-strike"));
    expect(editor.isActive("strike")).toBe(true);
  });

  it("toggles inline code on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-code"));
    expect(editor.isActive("code")).toBe(true);
  });
});

describe("RichTextToolbar — block formatting", () => {
  let editor: Editor;

  beforeEach(() => {
    editor = makeEditor("<p>This will become a heading.</p>");
    selectAll(editor);
    render(<RichTextToolbar editor={editor} />);
  });

  it("converts paragraph to H1 on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-h1"));
    expect(editor.isActive("heading", { level: 1 })).toBe(true);
  });

  it("converts paragraph to H2 on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-h2"));
    expect(editor.isActive("heading", { level: 2 })).toBe(true);
  });

  it("converts paragraph to H3 on click", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-h3"));
    expect(editor.isActive("heading", { level: 3 })).toBe(true);
  });

  it("wraps the selection in a bullet list", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-bullet"));
    expect(editor.isActive("bulletList")).toBe(true);
  });

  it("wraps the selection in a numbered list", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-ordered"));
    expect(editor.isActive("orderedList")).toBe(true);
  });

  it("wraps the selection in a blockquote", () => {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-blockquote"));
    expect(editor.isActive("blockquote")).toBe(true);
  });
});

/**
 * Link — 2026-09-21: `window.prompt` retired for our own PromptDialog
 * (house rule). These used to spy on window.prompt; they now drive the
 * real dialog. The semantics the native prompt had are unchanged and
 * are what's pinned here: Cancel does nothing, "" unlinks, any other
 * value is applied verbatim to the selection the dialog opened on.
 */
describe("RichTextToolbar — link mark", () => {
  let editor: Editor;

  beforeEach(() => {
    editor = makeEditor("<p>Visit this site.</p>");
    selectAll(editor);
    render(<RichTextToolbar editor={editor} />);
  });

  function openLinkDialog() {
    fireEvent.click(screen.getByTestId("rich-text-toolbar-link"));
    return screen.getByTestId("rich-text-link-dialog-input") as HTMLInputElement;
  }

  it("opens our own dialog — no native prompt is called", () => {
    const nativePrompt = vi.spyOn(window, "prompt");
    fireEvent.click(screen.getByTestId("rich-text-toolbar-link"));
    expect(screen.getByTestId("rich-text-link-dialog")).toBeTruthy();
    expect(nativePrompt).not.toHaveBeenCalled();
  });

  it("prefills https:// when the selection has no link yet", () => {
    expect(openLinkDialog().value).toBe("https://");
  });

  it("asks for a URL and applies the link mark when confirmed", () => {
    const input = openLinkDialog();
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("rich-text-link-dialog-submit"));
    expect(editor.isActive("link")).toBe(true);
    expect(editor.getAttributes("link").href).toBe("https://example.com");
  });

  it("Enter in the field applies the link", () => {
    const input = openLinkDialog();
    fireEvent.change(input, { target: { value: "https://example.com/enter" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(editor.getAttributes("link").href).toBe("https://example.com/enter");
  });

  it("does nothing when the user cancels", () => {
    const input = openLinkDialog();
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("rich-text-link-dialog-cancel"));
    expect(editor.isActive("link")).toBe(false);
    expect(screen.queryByTestId("rich-text-link-dialog")).toBeNull();
  });

  it("Escape cancels — the mark is untouched", () => {
    openLinkDialog();
    fireEvent.keyDown(screen.getByTestId("rich-text-link-dialog"), { key: "Escape" });
    expect(editor.isActive("link")).toBe(false);
  });

  it("removes the link mark when the field is submitted empty", () => {
    let input = openLinkDialog();
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("rich-text-link-dialog-submit"));
    expect(editor.isActive("link")).toBe(true);

    // Applying the link leaves the selection on the marked range, but
    // reselect anyway so extendMarkRange has the whole paragraph.
    selectAll(editor);
    input = openLinkDialog();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("rich-text-link-dialog-submit"));
    expect(editor.isActive("link")).toBe(false);
  });

  it("applies to the selection the dialog opened on, not a collapsed cursor", () => {
    // The dialog takes focus, which the native prompt never did. Mimic
    // the selection collapsing behind our back while it's open.
    const input = openLinkDialog();
    editor.commands.setTextSelection({ from: 1, to: 1 });
    fireEvent.change(input, { target: { value: "https://example.com/kept" } });
    fireEvent.click(screen.getByTestId("rich-text-link-dialog-submit"));
    expect(editor.getHTML()).toContain('href="https://example.com/kept"');
    expect(editor.getHTML()).toContain("Visit this site.</a>");
  });

  it("tells the parent to hold edit mode while the dialog is open", () => {
    cleanup();
    const spy = vi.fn();
    const e2 = makeEditor("<p>Hold me open.</p>");
    selectAll(e2);
    render(<RichTextToolbar editor={e2} onLinkDialogOpenChange={spy} />);
    fireEvent.click(screen.getByTestId("rich-text-toolbar-link"));
    expect(spy).toHaveBeenCalledWith(true);
    expect(spy).not.toHaveBeenCalledWith(false);
  });
});

describe("RichTextToolbar — focus protection", () => {
  it("buttons preventDefault on mousedown so the editor selection survives the click", () => {
    const editor = makeEditor("<p>Keep my selection alive.</p>");
    selectAll(editor);
    render(<RichTextToolbar editor={editor} />);
    const button = screen.getByTestId("rich-text-toolbar-bold");
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    const prevented = !button.dispatchEvent(event);
    // dispatchEvent returns false when preventDefault was called.
    expect(prevented).toBe(true);
  });
});
