// @vitest-environment jsdom

/**
 * C3 (8c) — typing into a canvas text block keeps every character. Reported from an automated walk: only the first
 * character stayed. This drives the real canvas (CanvasArea + React Flow + the text block's Tiptap editor) with
 * user-event's real key sequence (keydown, keypress, beforeinput, input, keyup per character) and reads what the
 * canvas store holds afterwards. Every letter lands. The one key that did not was the space: the canvas's
 * Enter/Space "edit the selected block" shortcut read `isContentEditable` alone to tell it the analyst was typing, and
 * where that is missing (jsdom) it took the space for itself. The guard now also checks for an editable ancestor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReactFlowProvider } from "@xyflow/react";
import type { CanvasBlock, TextBlockData } from "@simplesurface/shared";

import { CanvasArea } from "@/components/workspace/canvas-area";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const NOW = "2026-10-28T00:00:00.000Z";
const BLOCK_ID = "text-1";

function textBlock(content: string): CanvasBlock {
  return {
    id: BLOCK_ID,
    type: "text",
    x: 100,
    y: 100,
    width: 320,
    height: 160,
    data: { type: "text", content },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function renderCanvas(content: string) {
  useCanvasStore.setState({
    blocks: [textBlock(content)],
    connections: [],
    pendingFocusBlockId: null,
  });
  return render(
    <ReactFlowProvider>
      <CanvasArea workspaceName="Test WS" workspaceId="ws-1" />
    </ReactFlowProvider>
  );
}

const stored = () => (useCanvasStore.getState().blocks[0]!.data as TextBlockData).content;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  // ProseMirror asks for layout the jsdom does not have.
  document.elementFromPoint = vi.fn(() => null);
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  useWorkspaceStore.setState({
    fullScreenEditor: false,
    canvasVisible: true,
    docPanelOpen: false,
    moePanelOpen: false,
  });
});

afterEach(() => {
  cleanup();
  useCanvasStore.setState({ blocks: [], connections: [], pendingFocusBlockId: null });
});

describe("typing into a canvas text block", () => {
  it("keeps every character typed into an empty block", async () => {
    const user = userEvent.setup();
    renderCanvas("");
    await user.click(screen.getByTestId("text-block-empty-prose"));
    const editor = await waitFor(() => {
      const el = document.querySelector(".ProseMirror") as HTMLElement | null;
      expect(el?.getAttribute("contenteditable")).toBe("true");
      return el!;
    });
    await act(async () => {
      editor.focus();
    });
    await user.keyboard("hello world");
    await waitFor(() => expect(stored()).toContain("hello world"));
    // Still editing: the editor is mounted and has the focus.
    expect(document.querySelector(".ProseMirror")).not.toBeNull();
  });

  it("keeps every character typed into a block that already has text", async () => {
    const user = userEvent.setup();
    renderCanvas("<p>Notes</p>");
    fireEvent.click(screen.getByTestId("text-block-static-prose"));
    const editor = await waitFor(() => {
      const el = document.querySelector(".ProseMirror") as HTMLElement | null;
      expect(el?.getAttribute("contenteditable")).toBe("true");
      return el!;
    });
    await act(async () => {
      editor.focus();
    });
    // jsdom has no layout, so the click puts the cursor at the start.
    await user.keyboard("Q3 ");
    await waitFor(() => expect(stored()).toBe("<p>Q3 Notes</p>"));
  });
});
