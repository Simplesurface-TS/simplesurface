// @vitest-environment jsdom

/**
 * The toolbar shows the simpledoc on its own: the "Simpledoc | Cards" switch is retired with the Cards view. (Release
 * #73 removed "Create slides" / "Make slides" from this row: Moe offers files in the chat.)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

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

const fakeEditor = {
  can: () => ({ undo: () => true, redo: () => true }),
  isActive: () => false,
  chain: () => ({ focus: () => ({}) }),
  getAttributes: () => ({}),
} as unknown as Editor;

afterEach(() => cleanup());

function renderToolbar(props: Partial<React.ComponentProps<typeof SimpleDocToolbar>> = {}) {
  render(
    <SimpleDocToolbar editor={fakeEditor} onImageRequest={() => {}} disabled={false} {...props} />
  );
}

describe("SimpleDocToolbar — no Cards", () => {
  it("has the formatting controls and no view switch", () => {
    renderToolbar();
    expect(screen.getByLabelText("Bold")).toBeTruthy();
    expect(screen.queryByTestId("simpledoc-view-switch")).toBeNull();
    expect(screen.queryByText("Cards")).toBeNull();
  });

  it("has no switch while the editor is not ready either", () => {
    renderToolbar({ editor: null });
    expect(screen.queryByTestId("simpledoc-view-switch")).toBeNull();
  });

  it("has no slide button", () => {
    renderToolbar();
    expect(screen.queryByTestId("doc-panel-make-deck-button")).toBeNull();
  });
});
