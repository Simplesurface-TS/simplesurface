// @vitest-environment jsdom

/**
 * C2 — Moe's changes to blocks already on the canvas, on the page: applied only when the block is as Moe read it,
 * into the analyst's undo history, and put back by the Keep / Undo line's Undo.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { blockHash, type CanvasBlock, type NoteBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import { useCanvasHistory } from "../use-canvas-history";
import {
  applyMoeCanvasChange,
  keepMoeCanvasChanges,
  moeCanvasBatchKey,
  recordMoePlacedChart,
  undoMoeCanvasChanges,
  useMoeCanvasChanges,
} from "../moe-canvas-changes";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { MoeCanvasChangesLine } from "@/components/workspace/moe-canvas-changes-line";

const note = (id: string, content: string, over: Partial<CanvasBlock> = {}): CanvasBlock =>
  ({
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 320,
    height: 160,
    data: {
      type: "note",
      content,
      category: "insight",
      collapsed: false,
      title: `Note ${id}`,
      sessionId: "run-0",
    },
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
    ...over,
  }) as CanvasBlock;

const turn = { sessionId: "run-1", sourceMessageSequenceNum: 4 };
const key = moeCanvasBatchKey(turn);

beforeEach(() => {
  cleanup();
  useMoeCanvasChanges.setState({ batches: {} });
  useCanvasStore.setState({
    workspaceId: "ws-1",
    blocks: [note("n1", "A long first note."), note("n2", "Second.", { x: 600 })],
    connections: [],
    deletedBlockIds: [],
    pendingTombstoneAdds: [],
    pendingTombstoneRemoves: [],
  });
});

const blocks = () => useCanvasStore.getState().blocks;

describe("applyMoeCanvasChange", () => {
  it("edits the block when it is as Moe read it, keeping who made it and where it sits", () => {
    const before = blocks()[0]!;
    const ok = applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: blockHash(before),
      title: "Note n1",
      content: { text: "Short.", category: "insight" },
    });
    expect(ok).toBe(true);
    const after = blocks()[0]!;
    expect((after.data as NoteBlockData).content).toBe("Short.");
    expect((after.data as NoteBlockData & { sessionId?: string }).sessionId).toBe("run-0");
    expect({ x: after.x, y: after.y }).toEqual({ x: before.x, y: before.y });
    expect(useMoeCanvasChanges.getState().batches[key]).toMatchObject({
      applied: 1,
      state: "open",
    });
  });

  it("does not overwrite a block the analyst changed after Moe read it", () => {
    const stale = blockHash(blocks()[0]!);
    useCanvasStore.getState().updateBlock("n1", {
      data: { ...(blocks()[0]!.data as NoteBlockData), content: "Analyst's edit." },
    });
    const ok = applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: stale,
      content: { text: "Moe's edit." },
    });
    expect(ok).toBe(false);
    expect((blocks()[0]!.data as NoteBlockData).content).toBe("Analyst's edit.");
    expect(useMoeCanvasChanges.getState().batches[key]).toMatchObject({ applied: 0, skipped: 1 });
  });

  it("moves a block beside another without overlapping anything", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "move",
      blockType: "note",
      expectHash: null,
      nearBlockId: "n2",
    });
    const moved = blocks().find((b) => b.id === "n1")!;
    expect({ x: moved.x, y: moved.y }).toEqual({ x: 952, y: 0 });
  });
});

describe("Undo after Moe's changes", () => {
  it("puts every changed block back, removed ones included, and goes into the canvas history", () => {
    const original = JSON.parse(JSON.stringify(blocks())) as CanvasBlock[];
    const history = renderHook(() => useCanvasHistory());
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: blockHash(blocks()[0]!),
      content: { text: "Short." },
    });
    applyMoeCanvasChange({
      ...turn,
      blockId: "n2",
      action: "remove",
      blockType: "note",
      expectHash: blockHash(blocks()[1]!),
    });
    expect(blocks().map((b) => b.id)).toEqual(["n1"]);
    expect(useCanvasStore.getState().deletedBlockIds).toEqual(["n2"]);
    history.rerender();
    expect(history.result.current.canUndo).toBe(true);

    undoMoeCanvasChanges(key);
    const restored = blocks();
    expect(restored.map((b) => b.id).sort()).toEqual(["n1", "n2"]);
    expect((restored.find((b) => b.id === "n1")!.data as NoteBlockData).content).toBe(
      (original[0]!.data as NoteBlockData).content
    );
    // The removed block is back and no longer tombstoned, so a reload keeps it.
    expect(useCanvasStore.getState().deletedBlockIds).toEqual([]);
    expect(useMoeCanvasChanges.getState().batches[key]!.state).toBe("undone");
  });

  it("Keep leaves the changes and closes the offer; Undo then does nothing", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: null,
      content: { text: "Short." },
    });
    keepMoeCanvasChanges(key);
    undoMoeCanvasChanges(key);
    expect((blocks()[0]!.data as NoteBlockData).content).toBe("Short.");
    expect(useMoeCanvasChanges.getState().batches[key]!.state).toBe("kept");
  });

  it("never writes one workspace's blocks onto another's canvas", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "remove",
      blockType: "note",
      expectHash: null,
    });
    useCanvasStore.setState({ workspaceId: "ws-2", blocks: [] });
    undoMoeCanvasChanges(key);
    expect(blocks()).toEqual([]);
  });
});

describe("The Keep / Undo line counts blocks, not edits", () => {
  it("offers to undo one change when Moe changed one block twice", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: blockHash(blocks()[0]!),
      content: { text: "Shorter." },
    });
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "move",
      blockType: "note",
      expectHash: null,
      nearBlockId: "n2",
    });
    render(<MoeCanvasChangesLine batchKey={key} />);
    // H5: in the receipt's words (copy:receipt.CANVAS), one block named once.
    expect(screen.getByTestId("moe-canvas-changes").textContent).toContain(
      "Changed on the canvas: a note"
    );
    expect(screen.getByTestId("moe-canvas-changes-undo").textContent).toBe("Undo Moe's change");
  });

  it("counts a chart Moe added (C4) with the blocks it changed", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: blockHash(blocks()[0]!),
      content: { text: "Shorter." },
    });
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "move",
      blockType: "note",
      expectHash: null,
      nearBlockId: "n2",
    });
    recordMoePlacedChart({
      ...turn,
      blockId: "chart-1",
      blockType: "chart",
      content: {},
      geometry: { x: 0, y: 0, width: 400, height: 300 },
      createdAt: "2026-10-28T00:00:00.000Z",
    } as never);
    render(<MoeCanvasChangesLine batchKey={key} />);
    expect(screen.getByTestId("moe-canvas-changes-undo").textContent).toBe("Undo Moe's 2 changes");
  });
});
