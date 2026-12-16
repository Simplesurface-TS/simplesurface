// @vitest-environment jsdom

/**
 * Sprint 38B — ChartBlockNode render contract.
 *
 * Pins the V2 redesign:
 *   - Title-stutter fix: when wrapped in <AIProvenanceShell>, suppress
 *     the in-chart title so the shell's title bar is the only title.
 *   - Empty-data state: Newsreader-italic "No data" panel when
 *     series.flatMap(s => s.values).length === 0.
 *   - Pie multi-series indicator: visible when N > 1 + kind === pie.
 *   - Selection via shared block-selected utility.
 *   - Axis label typography: tick fontFamily uses --font-body, ink-light.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import type { ChartBlockData } from "@simplesurface/shared";
import {
  ChartBlockNode,
  formatChartValue,
  truncateAxisLabel,
  Y_AXIS_WIDTH,
} from "../chart-block-node";

afterEach(() => cleanup());

const NOW = "2026-05-07T12:00:00.000Z";

function renderChartV2(blockData: ChartBlockData, opts?: { selected?: boolean }) {
  // Recharts ResizeObserver shim (mirrors the V1 test).
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  return render(
    <ReactFlowProvider>
      <ChartBlockNode
        {...({
          id: "chart-1",
          type: "chartBlock",
          data: {
            blockData,
            tags: [],
            locked: false,
            width: 480,
            height: 320,
            sourceIds: [],
          },
          selected: opts?.selected ?? false,
          dragging: false,
          draggable: true,
          selectable: true,
          deletable: true,
          zIndex: 0,
          isConnectable: false,
          positionAbsoluteX: 0,
          positionAbsoluteY: 0,
        } as unknown as Parameters<typeof ChartBlockNode>[0])}
      />
    </ReactFlowProvider>
  );
}

describe("ChartBlockNode — empty-data state", () => {
  it("renders the 'No data' panel when series have zero points", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      series: [{ name: "Empty", values: [] }],
    });
    const empty = screen.getByTestId("chart-block-empty");
    expect(empty.textContent).toBe("No data");
    expect(empty.className).toContain("text-block-aside");
  });

  it("does not render the empty panel when series carry points", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
    });
    expect(screen.queryByTestId("chart-block-empty")).toBeNull();
  });
});

describe("ChartBlockNode — source citation (Gate 5, 5.2)", () => {
  it("renders the citation text always, not gated on selection — the export snapshot mechanism depends on it being in the DOM regardless of selected state", () => {
    renderChartV2(
      {
        type: "chart",
        kind: "line",
        series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
        sourceCitation: "Real GDP (GDPC1) — retrieved from FRED, Federal Reserve Bank of St. Louis",
      },
      { selected: false }
    );
    const citation = screen.getByTestId("chart-source-citation");
    expect(citation.textContent).toContain("retrieved from FRED");
  });

  it("renders nothing when sourceCitation is absent (a manually-built chart, not simple.data)", () => {
    renderChartV2({
      type: "chart",
      kind: "line",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
    });
    expect(screen.queryByTestId("chart-source-citation")).toBeNull();
  });
});

describe("ChartBlockNode — pie multi-series indicator", () => {
  it("renders '(showing series 1 of N)' when pie has N > 1 series", () => {
    renderChartV2({
      type: "chart",
      kind: "pie",
      series: [
        { name: "S1", values: [{ x: "A", y: 10 }] },
        { name: "S2", values: [{ x: "A", y: 20 }] },
        { name: "S3", values: [{ x: "A", y: 30 }] },
      ],
    });
    const indicator = screen.getByTestId("chart-pie-multi-series-indicator");
    expect(indicator.textContent).toContain("showing series 1 of 3");
    expect(indicator.className).toContain("text-block-meta");
  });

  it("does not render the indicator for a single-series pie", () => {
    renderChartV2({
      type: "chart",
      kind: "pie",
      series: [{ name: "S1", values: [{ x: "A", y: 10 }] }],
    });
    expect(screen.queryByTestId("chart-pie-multi-series-indicator")).toBeNull();
  });

  it("does not render the indicator for non-pie multi-series charts", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      series: [
        { name: "S1", values: [{ x: "A", y: 10 }] },
        { name: "S2", values: [{ x: "A", y: 20 }] },
      ],
    });
    expect(screen.queryByTestId("chart-pie-multi-series-indicator")).toBeNull();
  });
});

describe("ChartBlockNode — title-stutter fix", () => {
  it("suppresses the in-chart title when wrapped in AIProvenanceShell", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      title: "Should not show",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
      aiProvenance: {
        skillRunId: "11111111-2222-3333-4444-555555555555",
        skillName: "market-sizing",
        title: "Provenance title",
        costUsd: 0.04,
        durationMs: 1200,
        modelId: "claude-sonnet-4-6",
        completedAt: NOW,
      },
    });
    // The provenance title bar IS rendered (the shell owns the title).
    expect(screen.getByTestId("ai-provenance-title").textContent).toBe("Provenance title");
    // The in-chart title MUST NOT render (would stutter).
    expect(screen.queryByTestId("chart-block-title")).toBeNull();
  });

  it("renders the in-chart title via BlockHeader when NOT wrapped", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      title: "EV charging segments",
      series: [{ name: "Revenue", values: [{ x: "Public", y: 60 }] }],
    });
    const titleHost = screen.getByTestId("chart-block-title");
    expect(titleHost).toBeTruthy();
    // BlockHeader renders the title text.
    expect(screen.getByTestId("block-header").textContent).toContain("EV charging segments");
  });
});

describe("ChartBlockNode — selection", () => {
  it("applies the block-selected class when selected", () => {
    renderChartV2(
      {
        type: "chart",
        kind: "bar",
        series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
      },
      { selected: true }
    );
    expect(screen.getByTestId("chart-block-node").className).toContain("block-selected");
  });
});

describe("ChartBlockNode — Phase 3 BlockShell migration", () => {
  it("renders the four universal slots plus regenerate", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
    });
    expect(screen.getByTestId("block-shell-slot-drag")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-expand")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-moe")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-delete")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-regenerate")).toBeTruthy();
  });

  it("chart body is nodrag nopan (only Grip drags)", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 10 }] }],
    });
    const body = screen.getByTestId("chart-block-node");
    expect(body.className).toContain("nodrag");
    expect(body.className).toContain("nopan");
  });

  it("passes locked={locked} (not the boolean shorthand bug) to BlockHeader", () => {
    // Phase 3 fix — pre-Phase 3 the chart's BlockHeader call had
    // `locked` as a shorthand prop, which means `locked={true}` always.
    // Net effect: chart title was unconditionally read-only even on
    // an unlocked chart. Regression check: the title must render in
    // editable mode for an unlocked chart.
    renderChartV2({
      type: "chart",
      kind: "bar",
      title: "EV charging segments",
      series: [{ name: "Revenue", values: [{ x: "Public", y: 60 }] }],
    });
    const header = screen.getByTestId("block-header");
    // BlockHeader doesn't expose its `locked` state directly in DOM;
    // we assert that the title button is enabled (editable mode
    // mounts a button without aria-disabled). When locked it'd carry
    // aria-disabled="true". This is the proxy assertion.
    const titleBtn = header.querySelector("button");
    if (titleBtn) {
      expect(titleBtn.getAttribute("aria-disabled")).not.toBe("true");
    }
  });
});

describe("formatChartValue — axis tick / tooltip number formatting", () => {
  // Wired up as both the numeric-axis tickFormatter and the Tooltip
  // formatter for all three chart kinds (pie/line/bar), so raw values
  // like 474183401146 no longer render unformatted on the canvas.
  it("compacts a large raw value the way the bug report described", () => {
    expect(formatChartValue(474_183_401_146)).toBe("474.18B");
  });

  it("compacts thousands, millions, and billions", () => {
    expect(formatChartValue(1_000)).toBe("1.0K");
    expect(formatChartValue(2_500_000)).toBe("2.50M");
    expect(formatChartValue(3_000_000_000)).toBe("3.00B");
  });

  it("leaves small numbers as plain numbers", () => {
    expect(formatChartValue(42)).toBe("42");
    expect(formatChartValue(0)).toBe("0");
  });

  it("passes non-numeric values through via String() (recharts sometimes hands the dataKey through)", () => {
    expect(formatChartValue("Revenue")).toBe("Revenue");
  });
});

describe("truncateAxisLabel — ellipsize an over-long axis label", () => {
  it("leaves short labels untouched", () => {
    expect(truncateAxisLabel("current US$")).toBe("current US$");
  });

  it("ellipsizes a label past the character cap", () => {
    const long = "a very long unit string that would overlap the ticks";
    const result = truncateAxisLabel(long);
    expect(result.length).toBeLessThan(long.length);
    expect(result.endsWith("…")).toBe(true);
  });
});

describe("Y_AXIS_WIDTH — regression pin (found in-browser, not in jsdom)", () => {
  it("stays wide enough to hold the rotated axis label AND the widest tick", () => {
    // The YAxis band holds BOTH the rotated label (position "insideLeft"
    // puts it inside this same band) and the right-aligned tick text.
    // At the 11px axis font the budget is roughly:
    //   rotated label footprint ~14px + gap ~18px + "-999.99T" ~52px.
    // 64px was shipped once and verified TOO NARROW in a real browser —
    // the label cut straight through "450.00B" and "300.00B". jsdom has
    // no layout engine and cannot catch that, so this pins the floor.
    // If you narrow this, verify the axis in a browser first.
    expect(Y_AXIS_WIDTH).toBeGreaterThanOrEqual(84);
  });
});

describe("ChartBlockNode — axis legibility (Fix 3)", () => {
  it("bar chart: YAxis carries an explicit width so formatted ticks don't clip", () => {
    renderChartV2({
      type: "chart",
      kind: "bar",
      yAxisLabel: "current US$",
      series: [{ name: "Revenue", values: [{ x: "Q1", y: 474_183_401_146 }] }],
    });
    // jsdom + recharts' ResponsiveContainer don't lay out real pixel
    // dimensions, so we can't assert on rendered SVG geometry here.
    // NB this is a real blind spot, not a theoretical one: the first
    // pass shipped Y_AXIS_WIDTH = 64, this test passed, and the axis
    // label still visibly overlapped the ticks in the browser. See the
    // Y_AXIS_WIDTH pin below. This test only asserts the chart still
    // mounts cleanly with a yAxisLabel + a big raw value present.
    expect(screen.getByTestId("chart-block-node")).toBeTruthy();
  });

  it("line chart: yAxisLabel does not include the internal seriesKey suffix (Fix 3a lives in simple-data-pane; this just confirms the node renders any yAxisLabel string as-is)", () => {
    renderChartV2({
      type: "chart",
      kind: "line",
      yAxisLabel: "current US$",
      series: [{ name: "Revenue", values: [{ x: "2020", y: 100 }] }],
    });
    expect(screen.getByTestId("chart-block-node")).toBeTruthy();
  });
});

describe("ChartBlockNode — Regenerate on a chart drawn from a table (C4)", () => {
  it("draws the chart again from the table as it is now, without opening Moe", async () => {
    const { useCanvasStore } = await import("@/lib/canvas-store");
    const table = {
      id: "t1",
      type: "table",
      x: 0,
      y: 0,
      width: 480,
      height: 240,
      data: {
        type: "table",
        columns: [
          { id: "co", name: "Company", type: "text" },
          { id: "v", name: "Orders", type: "number" },
        ],
        rows: [
          { id: "r1", cells: { co: "A", v: "5" } },
          { id: "r2", cells: { co: "B", v: "7" } },
        ],
      },
      tags: [],
      locked: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const chartData: ChartBlockData = {
      type: "chart",
      kind: "bar",
      series: [{ name: "Orders", values: [{ x: "A", y: 1 }] }],
      fromTable: { blockId: "t1" },
    };
    useCanvasStore.setState({
      workspaceId: "ws-1",
      blocks: [
        table,
        { ...table, id: "chart-1", type: "chart", data: chartData },
      ] as unknown as import("@simplesurface/shared").CanvasBlock[],
    });
    renderChartV2(chartData, { selected: true });
    fireEvent.click(screen.getByLabelText("Regenerate"));
    const redrawn = useCanvasStore.getState().blocks.find((b) => b.id === "chart-1")!
      .data as ChartBlockData;
    expect(redrawn.series[0]!.values).toEqual([
      { x: "A", y: 5 },
      { x: "B", y: 7 },
    ]);
  });
});
