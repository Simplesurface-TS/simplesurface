// @vitest-environment jsdom

/**
 * C4 — a chart Moe draws from a table joins its answer's Keep / Undo line: Undo takes it away through the canvas's own
 * delete (so a reload does not replay it), Keep leaves it. Other new blocks are not part of the line.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { CanvasBlock, NoteBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import {
  applyMoeCanvasChange,
  keepMoeCanvasChanges,
  moeCanvasBatchKey,
  recordMoePlacedChart,
  undoMoeCanvasChanges,
  useMoeCanvasChanges,
} from "../moe-canvas-changes";

const block = (id: string, type: string, data: Record<string, unknown>, x = 0): CanvasBlock =>
  ({
    id,
    type,
    x,
    y: 0,
    width: 320,
    height: 160,
    data,
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  }) as unknown as CanvasBlock;

const noteData = {
  type: "note",
  content: "A long first note.",
  category: "insight",
  collapsed: false,
  sessionId: "run-0",
};
const chart = block(
  "c1",
  "chart",
  {
    type: "chart",
    kind: "bar",
    series: [{ name: "A", values: [{ x: "x", y: 1 }] }],
    sessionId: "run-1",
  },
  700
);

const turn = { sessionId: "run-1", sourceMessageSequenceNum: 4 };
const key = moeCanvasBatchKey(turn);
const placed = {
  ...turn,
  blockId: "c1",
  blockType: "chart" as const,
  content: {},
  geometry: { x: 0, y: 0, width: 480, height: 320 },
  createdAt: "2026-10-28T00:00:00.000Z",
};

const blocks = () => useCanvasStore.getState().blocks;
const withChart = () =>
  useCanvasStore.setState({
    blocks: [block("n1", "note", noteData), block("n2", "note", noteData, 600), chart],
  });

beforeEach(() => {
  useMoeCanvasChanges.setState({ batches: {} });
  useCanvasStore.setState({
    workspaceId: "ws-1",
    blocks: [],
    connections: [],
    deletedBlockIds: [],
    pendingTombstoneAdds: [],
    pendingTombstoneRemoves: [],
  });
  withChart();
});

describe("a chart Moe placed (C4)", () => {
  it("joins its answer's batch once, so the line offers Keep or Undo", () => {
    recordMoePlacedChart(placed);
    recordMoePlacedChart(placed);
    expect(useMoeCanvasChanges.getState().batches[key]).toMatchObject({
      placed: ["c1"],
      applied: 0,
      state: "open",
    });
  });

  it("is taken away by Undo through the canvas's delete, so a reload does not bring it back", () => {
    recordMoePlacedChart(placed);
    undoMoeCanvasChanges(key);
    expect(blocks().map((b) => b.id)).toEqual(["n1", "n2"]);
    expect(useCanvasStore.getState().deletedBlockIds).toEqual(["c1"]);
    expect(useMoeCanvasChanges.getState().batches[key]!.state).toBe("undone");
  });

  it("is kept by Keep, and Undo then does nothing", () => {
    recordMoePlacedChart(placed);
    keepMoeCanvasChanges(key);
    undoMoeCanvasChanges(key);
    expect(blocks().map((b) => b.id)).toContain("c1");
    expect(useMoeCanvasChanges.getState().batches[key]!.state).toBe("kept");
  });

  it("is undone with the answer's other changes in one go", () => {
    applyMoeCanvasChange({
      ...turn,
      blockId: "n1",
      action: "edit",
      blockType: "note",
      expectHash: null,
      content: { text: "Short." },
    });
    recordMoePlacedChart(placed);
    undoMoeCanvasChanges(key);
    expect(blocks().map((b) => b.id)).toEqual(["n1", "n2"]);
    expect((blocks()[0]!.data as NoteBlockData).content).toBe("A long first note.");
  });

  it("is never removed from another workspace's canvas", () => {
    recordMoePlacedChart(placed);
    useCanvasStore.setState({ workspaceId: "ws-2" });
    undoMoeCanvasChanges(key);
    expect(blocks().map((b) => b.id)).toContain("c1");
  });
});
