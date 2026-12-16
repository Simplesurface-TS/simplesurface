"use client";

/**
 * A chart drawn from a table (C4) draws itself again from that table as it is now: the chart block's Regenerate
 * button. The same function that made the chart reads the table's cells (shared chartFromTable), so a figure the
 * analyst changed, a row they added or a source they attached shows up; the chart's title and kind stay as they are.
 * One undo step.
 */
import { chartFromTable, type ChartBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "./canvas-store";
import { takeCanvasSnapshot } from "./use-canvas-history";

type RegenerateResult = { ok: true } | { ok: false; message: string };

export function regenerateChart(blockId: string): RegenerateResult {
  const { blocks, updateBlock } = useCanvasStore.getState();
  const chart = blocks.find((b) => b.id === blockId);
  if (!chart || chart.data.type !== "chart")
    return { ok: false, message: "This chart is no longer on the canvas." };
  const data: ChartBlockData = chart.data;
  const from = data.fromTable;
  if (!from) return { ok: false, message: "This chart was not drawn from a table." };
  const table = blocks.find((b) => b.id === from.blockId);
  if (!table || table.data.type !== "table")
    return {
      ok: false,
      message: "The table this chart was drawn from is no longer on the canvas.",
    };

  const drawn = chartFromTable(table.data, { x: from.x, y: from.y, kind: data.kind });
  if (!drawn.ok) return { ok: false, message: drawn.message };

  const { yAxisLabel: _y, sourceCitation: _s, sources: _src, ...kept } = data;
  const { chart: now } = drawn;
  takeCanvasSnapshot();
  updateBlock(blockId, {
    data: {
      ...kept,
      series: now.series,
      ...(now.yAxisLabel ? { yAxisLabel: now.yAxisLabel } : {}),
      ...(now.sourceCitation ? { sourceCitation: now.sourceCitation } : {}),
      ...(now.sources.length ? { sources: now.sources } : {}),
    },
  });
  return { ok: true };
}
