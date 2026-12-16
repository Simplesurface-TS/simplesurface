// @vitest-environment jsdom

/**
 * C4 — a chart drawn from a table draws itself again from the table as it is now (the chart's Regenerate button).
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { CanvasBlock, ChartBlockData, TableBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import { regenerateChart } from "../regenerate-chart";

const source = {
  sourceId: "11111111-1111-4111-8111-111111111111",
  sourceUrl: "https://www.statista.com/page",
  sourceTitle: "Statista page",
  rank: 1,
};
const block = (id: string, type: string, data: unknown, x = 0): CanvasBlock =>
  ({
    id,
    type,
    x,
    y: 0,
    width: 480,
    height: 320,
    data,
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  }) as CanvasBlock;

const table = (): TableBlockData => ({
  type: "table",
  columns: [
    { id: "co", name: "Company", type: "text" },
    { id: "rev", name: "Revenue (USD m)", type: "currency" },
  ],
  rows: [
    { id: "r1", cells: { co: "Zepto", rev: "10" }, citations: { rev: source } },
    { id: "r2", cells: { co: "Blinkit", rev: "20" } },
  ],
});
const chart = (over: Partial<ChartBlockData> = {}): ChartBlockData => ({
  type: "chart",
  kind: "bar",
  title: "My title",
  series: [{ name: "Revenue (USD m)", values: [{ x: "Zepto", y: 1 }] }],
  fromTable: { blockId: "t1" },
  sessionId: "run-1",
  ...over,
});

const data = (id: string) => useCanvasStore.getState().blocks.find((b) => b.id === id)!.data;

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: "ws-1",
    blocks: [block("t1", "table", table()), block("c1", "chart", chart(), 700)],
    connections: [],
    deletedBlockIds: [],
  });
});

describe("regenerateChart", () => {
  it("draws the points again from the table as it is now, and keeps the title and who made it", () => {
    expect(regenerateChart("c1")).toEqual({ ok: true });
    const d = data("c1") as ChartBlockData;
    expect(d.series).toEqual([
      {
        name: "Revenue (USD m)",
        values: [
          { x: "Zepto", y: 10e6 },
          { x: "Blinkit", y: 20e6 },
        ],
      },
    ]);
    expect(d).toMatchObject({
      kind: "bar",
      title: "My title",
      sessionId: "run-1",
      fromTable: { blockId: "t1" },
      sourceCitation: "Source: statista.com",
    });
  });

  it("follows a change to the table: a new figure, a new row, and a dropped source", () => {
    useCanvasStore.getState().updateBlock("t1", {
      data: {
        ...table(),
        rows: [
          { id: "r1", cells: { co: "Zepto", rev: "15" } },
          { id: "r2", cells: { co: "Blinkit", rev: "20" } },
          { id: "r3", cells: { co: "Swiggy", rev: "30" } },
        ],
      },
    });
    // The chart was drawn when the table cited a page: its source line is now out of date.
    useCanvasStore.getState().updateBlock("c1", {
      data: chart({ sourceCitation: "Source: statista.com", sources: [source] }),
    });
    expect(regenerateChart("c1")).toEqual({ ok: true });
    const d = data("c1") as ChartBlockData;
    expect(d.series[0]!.values.map((p) => p.y)).toEqual([15e6, 20e6, 30e6]);
    expect(d.sourceCitation).toBeUndefined();
    expect(d.sources).toBeUndefined();
  });

  it("keeps the columns the chart was made with", () => {
    useCanvasStore.getState().updateBlock("t1", {
      data: {
        ...table(),
        columns: [...table().columns, { id: "gm", name: "Margin (USD m)", type: "currency" }],
        rows: [{ id: "r1", cells: { co: "Zepto", rev: "10", gm: "2" } }],
      },
    });
    useCanvasStore.getState().updateBlock("c1", {
      data: chart({ fromTable: { blockId: "t1", y: ["gm"] } }),
    });
    regenerateChart("c1");
    expect((data("c1") as ChartBlockData).series.map((s) => s.name)).toEqual(["Margin (USD m)"]);
  });

  it("says so, in plain words, when the table is gone or the chart has none", () => {
    useCanvasStore.getState().updateBlock("c1", { data: chart({ fromTable: undefined }) });
    expect(regenerateChart("c1")).toEqual({
      ok: false,
      message: "This chart was not drawn from a table.",
    });
    useCanvasStore.getState().updateBlock("c1", { data: chart() });
    useCanvasStore.getState().removeBlock("t1");
    expect(regenerateChart("c1")).toEqual({
      ok: false,
      message: "The table this chart was drawn from is no longer on the canvas.",
    });
    // The chart is left as it was.
    expect((data("c1") as ChartBlockData).series[0]!.values).toEqual([{ x: "Zepto", y: 1 }]);
  });
});
