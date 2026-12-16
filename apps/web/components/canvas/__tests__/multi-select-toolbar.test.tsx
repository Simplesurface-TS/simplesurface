// @vitest-environment jsdom

/**
 * The multi-select toolbar: its Moe button (C3: it takes the analyst to the "Ask Moe" box beside the selection), Tidy,
 * Group, Align and Delete.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Node } from "@xyflow/react";
import type { CanvasBlock, GroupBlockData } from "@simplesurface/shared";
import { MultiSelectToolbar } from "../multi-select-toolbar";
import { FOCUS_CANVAS_ASK_EVENT } from "../canvas-ask-box";
import { useCanvasStore } from "../../../lib/canvas-store";
import { useWorkspaceStore } from "../../../lib/workspace-store";
import { useCanvasHistory } from "../../../lib/use-canvas-history";

let workspaceSequence = 0;

function makeTextBlock(id: string, x: number, y: number, content: string): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id,
    type: "text",
    x,
    y,
    width: 360,
    height: 120,
    data: { type: "text", content },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
}

function nodeFor(b: CanvasBlock): Node {
  return {
    id: b.id,
    type: "textBlock",
    position: { x: b.x, y: b.y },
    data: {},
    style: { width: b.width, height: b.height },
  };
}

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: `ws-mst-${++workspaceSequence}`,
    blocks: [
      makeTextBlock("a", 0, 0, "first block content"),
      makeTextBlock("b", 0, 100, "second block content"),
      makeTextBlock("c", 0, 200, "third block content"),
    ],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 3,
  });
  useWorkspaceStore.setState({
    moePanelOpen: false,
    activeContext: null,
    stagedMoePrompt: null,
  });
});

function HistoryControls() {
  const { undo, redo, canUndo, canRedo } = useCanvasHistory();
  return (
    <>
      <button data-testid="history-undo" disabled={!canUndo} onClick={undo} />
      <button data-testid="history-redo" disabled={!canRedo} onClick={redo} />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MultiSelectToolbar — Ask Moe", () => {
  it("does not render the toolbar when fewer than 2 nodes selected", () => {
    const blocks = useCanvasStore.getState().blocks;
    const { container } = render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[0])]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    // No toolbar div renders — toolbar returns null below the threshold.
    expect(container.querySelector('[data-testid="multi-select-ask-moe"]')).toBeNull();
  });

  it("renders the Ask Moe button when ≥2 nodes selected", () => {
    const blocks = useCanvasStore.getState().blocks;
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[0]), nodeFor(blocks[1])]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    expect(screen.getByTestId("multi-select-ask-moe")).toBeTruthy();
  });

  it("button label reflects current selection count", () => {
    const blocks = useCanvasStore.getState().blocks;
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[0]), nodeFor(blocks[1]), nodeFor(blocks[2])]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    const btn = screen.getByTestId("multi-select-ask-moe");
    expect(btn.getAttribute("aria-label")).toBe("Ask Moe about 3 blocks");
    expect(btn.getAttribute("title")).toBe("Ask Moe about 3 blocks");
  });

  it("click takes the analyst to the Ask Moe box beside the selection (C3), not the chat", () => {
    const blocks = useCanvasStore.getState().blocks;
    const focused = vi.fn();
    window.addEventListener(FOCUS_CANVAS_ASK_EVENT, focused);
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[1]), nodeFor(blocks[0]), nodeFor(blocks[2])]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId("multi-select-ask-moe"));
    window.removeEventListener(FOCUS_CANVAS_ASK_EVENT, focused);
    expect(focused).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });
});

describe("MultiSelectToolbar — Inc 8.3 delete delegation", () => {
  it("the trash button hands the selected ids to onRequestDelete (parent owns confirm + undo)", () => {
    const blocks = useCanvasStore.getState().blocks;
    const onRequestDelete = vi.fn();
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[0]), nodeFor(blocks[2])]}
        onUpdatePositions={() => {}}
        onRequestDelete={onRequestDelete}
      />
    );
    fireEvent.click(screen.getByTestId("multi-select-delete"));
    expect(onRequestDelete).toHaveBeenCalledTimes(1);
    expect(onRequestDelete).toHaveBeenCalledWith(["a", "c"]);
    // The toolbar no longer mutates the store itself — the blocks are
    // still present until the parent's confirmed deleteBlocks runs.
    expect(useCanvasStore.getState().blocks).toHaveLength(3);
  });
});

describe("MultiSelectToolbar - grouping", () => {
  it("creates an ordered group and converts children to parent-relative coordinates", () => {
    const blocks = useCanvasStore.getState().blocks;
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(blocks[0]), nodeFor(blocks[1])]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );

    fireEvent.click(screen.getByTestId("multi-select-group"));

    const nextBlocks = useCanvasStore.getState().blocks;
    const group = nextBlocks.find((block) => block.data.type === "group");
    expect(group).toBeTruthy();
    expect(nextBlocks.map((block) => block.id)).toEqual([group!.id, "a", "b", "c"]);
    expect(group).toMatchObject({
      type: "group",
      x: -20,
      y: -64,
      width: 400,
      height: 304,
    });
    expect((group!.data as { childIds: string[] }).childIds).toEqual(["a", "b"]);

    const childA = nextBlocks.find((block) => block.id === "a")!;
    const childB = nextBlocks.find((block) => block.id === "b")!;
    expect(childA).toMatchObject({ parentId: group!.id, x: 20, y: 64 });
    expect(childB).toMatchObject({ parentId: group!.id, x: 20, y: 164 });
  });

  it("uses each block's real dimensions when calculating the group bounds", () => {
    const [a, b, c] = useCanvasStore.getState().blocks;
    const resizedA = { ...a, x: 50, y: 30, width: 180, height: 90 };
    const resizedB = { ...b, x: 400, y: 260, width: 520, height: 310 };
    useCanvasStore.setState({ blocks: [resizedA, resizedB, c] });
    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(resizedA), nodeFor(resizedB)]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );

    fireEvent.click(screen.getByTestId("multi-select-group"));
    const group = useCanvasStore.getState().blocks.find((block) => block.data.type === "group")!;
    expect(group).toMatchObject({ x: 30, y: -34, width: 910, height: 624 });
  });

  it("creates a nested group in its common parent without changing absolute child positions", () => {
    const now = new Date().toISOString();
    const parent: CanvasBlock = {
      id: "parent",
      type: "group",
      x: 300,
      y: 200,
      width: 900,
      height: 700,
      data: { type: "group", label: "Parent", collapsed: false, childIds: ["a", "b"] },
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
    };
    const childA = { ...makeTextBlock("a", 40, 80, "a"), parentId: "parent", width: 180 };
    const childB = { ...makeTextBlock("b", 360, 260, "b"), parentId: "parent", width: 420 };
    useCanvasStore.setState({ blocks: [parent, childA, childB] });

    render(
      <MultiSelectToolbar
        selectedNodes={[nodeFor(childA), nodeFor(childB)]}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId("multi-select-group"));

    const next = useCanvasStore.getState().blocks;
    const group = next.find((block) => block.data.type === "group" && block.id !== "parent")!;
    expect(group).toMatchObject({ parentId: "parent", x: 20, y: 16, width: 780, height: 384 });
    expect((next.find((block) => block.id === "parent")!.data as GroupBlockData).childIds).toEqual([
      group.id,
    ]);
    expect(next.find((block) => block.id === "a")).toMatchObject({
      parentId: group.id,
      x: 20,
      y: 64,
    });
    expect(next.find((block) => block.id === "b")).toMatchObject({
      parentId: group.id,
      x: 340,
      y: 244,
    });
  });

  it("groups as one undo step and restores it with redo", () => {
    const blocks = useCanvasStore.getState().blocks;
    render(
      <>
        <MultiSelectToolbar
          selectedNodes={[nodeFor(blocks[0]), nodeFor(blocks[1])]}
          onUpdatePositions={() => {}}
          onRequestDelete={() => {}}
        />
        <HistoryControls />
      </>
    );
    fireEvent.click(screen.getByTestId("multi-select-group"));
    expect(useCanvasStore.getState().blocks).toHaveLength(4);

    fireEvent.click(screen.getByTestId("history-undo"));
    expect(useCanvasStore.getState().blocks).toHaveLength(3);
    expect((screen.getByTestId("history-undo") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("history-redo"));
    expect(useCanvasStore.getState().blocks).toHaveLength(4);
  });
});

describe("MultiSelectToolbar - alignment history", () => {
  it("aligns nested-aware coordinates as one undo step and supports redo", () => {
    const [a, b, c] = useCanvasStore.getState().blocks;
    const movedA = { ...a, x: 40 };
    const movedB = { ...b, x: 260 };
    useCanvasStore.setState({ blocks: [movedA, movedB, c] });
    render(
      <>
        <MultiSelectToolbar
          selectedNodes={[nodeFor(movedA), nodeFor(movedB)]}
          onUpdatePositions={() => {}}
          onRequestDelete={() => {}}
        />
        <HistoryControls />
      </>
    );

    fireEvent.click(screen.getByTitle("Align left"));
    expect(
      useCanvasStore
        .getState()
        .blocks.slice(0, 2)
        .map((block) => block.x)
    ).toEqual([40, 40]);
    fireEvent.click(screen.getByTestId("history-undo"));
    expect(
      useCanvasStore
        .getState()
        .blocks.slice(0, 2)
        .map((block) => block.x)
    ).toEqual([40, 260]);
    expect((screen.getByTestId("history-undo") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("history-redo"));
    expect(
      useCanvasStore
        .getState()
        .blocks.slice(0, 2)
        .map((block) => block.x)
    ).toEqual([40, 40]);
  });
});

describe("MultiSelectToolbar - tidy (C3)", () => {
  it("lines three scattered blocks up into a row in reading order, and one Undo puts them back", () => {
    const [a, b, c] = useCanvasStore.getState().blocks;
    const scattered = [
      { ...a, x: 500, y: 40 },
      { ...b, x: 80, y: 300 },
      { ...c, x: 900, y: 10 },
    ];
    useCanvasStore.setState({ blocks: scattered });
    const moved: Array<{ id: string; x: number; y: number }>[] = [];
    render(
      <>
        <MultiSelectToolbar
          selectedNodes={scattered.map(nodeFor)}
          onUpdatePositions={(u) => moved.push(u)}
          onRequestDelete={() => {}}
        />
        <HistoryControls />
      </>
    );

    fireEvent.click(screen.getByTestId("multi-select-tidy-row"));
    const at = (id: string) => {
      const block = useCanvasStore.getState().blocks.find((x) => x.id === id)!;
      return { x: block.x, y: block.y };
    };
    // Left to right as they were (b, a, c), from the selection's top-left, 24px apart, tops aligned.
    expect(at("b")).toEqual({ x: 80, y: 10 });
    expect(at("a")).toEqual({ x: 80 + 360 + 24, y: 10 });
    expect(at("c")).toEqual({ x: 80 + 2 * (360 + 24), y: 10 });
    // React Flow is told too, so the nodes move on screen.
    expect(moved).toHaveLength(1);
    expect(moved[0]).toHaveLength(3);

    fireEvent.click(screen.getByTestId("history-undo"));
    expect(at("a")).toEqual({ x: 500, y: 40 });
    expect(at("b")).toEqual({ x: 80, y: 300 });
    expect(at("c")).toEqual({ x: 900, y: 10 });
  });

  it("lines blocks up into a column top to bottom", () => {
    const [a, b] = useCanvasStore.getState().blocks;
    const scattered = [
      { ...a, x: 300, y: 400 },
      { ...b, x: 20, y: 50 },
    ];
    useCanvasStore.setState({ blocks: scattered });
    render(
      <MultiSelectToolbar
        selectedNodes={scattered.map(nodeFor)}
        onUpdatePositions={() => {}}
        onRequestDelete={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId("multi-select-tidy-column"));
    const blocks = useCanvasStore.getState().blocks;
    expect(blocks.find((x) => x.id === "b")).toMatchObject({ x: 20, y: 50 });
    expect(blocks.find((x) => x.id === "a")).toMatchObject({ x: 20, y: 50 + 120 + 24 });
  });
});
