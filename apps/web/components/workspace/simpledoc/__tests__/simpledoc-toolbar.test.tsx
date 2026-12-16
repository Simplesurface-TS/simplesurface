// @vitest-environment jsdom

/**
 * The simple.doc toolbar on a VIEW-ONLY document: every control in the row takes `disabled`, and the row is
 * aria-hidden when it is set. (Release #73 removed "Create slides" from this row: Moe offers files in the chat.)
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tiptap/react", () => ({
  useEditorState: ({
    editor,
    selector,
  }: {
    editor: unknown;
    selector: (a: { editor: unknown }) => unknown;
  }) => selector({ editor }),
}));

import { SimpleDocToolbar } from "../simpledoc-toolbar";
import type { Editor } from "@tiptap/react";

// Enough of an editor for the toolbar to render: it only reads state through the (mocked) selector, and only
// touches chain() on a click.
const fakeEditor = {
  can: () => ({ undo: () => true, redo: () => true }),
  isActive: () => false,
  chain: () => ({ focus: () => ({}) }),
  getAttributes: () => ({}),
} as unknown as Editor;

afterEach(() => cleanup());

describe("SimpleDocToolbar", () => {
  it("hides the editing tools from assistive tech on a view-only document", () => {
    render(<SimpleDocToolbar editor={fakeEditor} onImageRequest={() => {}} disabled />);
    expect(screen.getByTestId("simpledoc-toolbar-tools").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByTestId("doc-panel-make-deck-button")).toBeNull();
  });
});

/**
 * Link — 2026-09-21: `window.prompt` retired for our own PromptDialog
 * (house rule). The old semantics are what's pinned: cancel changes
 * nothing, "" unlinks, a bare host gets an https:// prefix, and the
 * mark lands on the selection the dialog opened on, not on wherever
 * the cursor ended up once the dialog took focus.
 */
describe("SimpleDocToolbar — link dialog", () => {
  /** Records the chain calls the toolbar makes, in order. */
  function makeLinkEditor(currentHref?: string) {
    const calls: Array<[string, unknown]> = [];
    const chain: Record<string, (arg?: unknown) => unknown> = {};
    for (const name of ["setTextSelection", "extendMarkRange", "unsetLink", "setLink", "focus"]) {
      chain[name] = (arg?: unknown) => {
        calls.push([name, arg]);
        return chain;
      };
    }
    chain.run = () => {
      calls.push(["run", undefined]);
      return true;
    };
    const editor = {
      can: () => ({ undo: () => true, redo: () => true }),
      isActive: () => false,
      chain: () => chain,
      commands: { focus: () => true },
      getAttributes: () => (currentHref ? { href: currentHref } : {}),
      state: { selection: { from: 3, to: 9 } },
    } as unknown as Editor;
    return { editor, calls };
  }

  function renderToolbar(editor: Editor) {
    render(<SimpleDocToolbar editor={editor} onImageRequest={() => {}} disabled={false} />);
    fireEvent.click(screen.getByLabelText("Link"));
    return screen.getByTestId("simpledoc-link-dialog-input") as HTMLInputElement;
  }

  it("opens our own dialog, prefilled with the current href — no native prompt", () => {
    const nativePrompt = vi.spyOn(window, "prompt");
    const { editor } = makeLinkEditor("https://old.example");
    expect(renderToolbar(editor).value).toBe("https://old.example");
    expect(nativePrompt).not.toHaveBeenCalled();
  });

  it("applies the link to the selection the dialog opened on", () => {
    const { editor, calls } = makeLinkEditor();
    const input = renderToolbar(editor);
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("simpledoc-link-dialog-submit"));
    expect(calls).toEqual([
      ["setTextSelection", { from: 3, to: 9 }],
      ["extendMarkRange", "link"],
      ["setLink", { href: "https://example.com" }],
      ["run", undefined],
    ]);
  });

  it("prefixes a bare host with https://, as the old prompt path did", () => {
    const { editor, calls } = makeLinkEditor();
    const input = renderToolbar(editor);
    fireEvent.change(input, { target: { value: "example.com" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(calls).toContainEqual(["setLink", { href: "https://example.com" }]);
  });

  it("an empty value removes the link", () => {
    const { editor, calls } = makeLinkEditor("https://old.example");
    const input = renderToolbar(editor);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("simpledoc-link-dialog-submit"));
    expect(calls).toEqual([
      ["setTextSelection", { from: 3, to: 9 }],
      ["unsetLink", undefined],
      ["run", undefined],
    ]);
  });

  it("cancel changes nothing", () => {
    const { editor, calls } = makeLinkEditor();
    const input = renderToolbar(editor);
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("simpledoc-link-dialog-cancel"));
    expect(calls).toEqual([]);
    expect(screen.queryByTestId("simpledoc-link-dialog")).toBeNull();
  });

  it("Escape cancels", () => {
    const { editor, calls } = makeLinkEditor();
    renderToolbar(editor);
    fireEvent.keyDown(screen.getByTestId("simpledoc-link-dialog"), { key: "Escape" });
    expect(calls).toEqual([]);
  });
});
