"use client";

/**
 * Chart block — Phase 3 (BlockShell migration).
 *
 * Spec ref: `docs/CANVAS_BLOCK_SHELL_SPEC.md` §§ 2, 5, 9; audit §1.7, P2.4.
 *
 * Phase 3 deltas vs Sprint 38B:
 *   - Drops BlockFrame; wraps in BlockShell. Floating-panel slots:
 *     drag / expand / Moe / context / delete / regenerate (per-type
 *     extra, spec §2.2).
 *   - Memoizes `transposeSeriesForCartesian` (audit P2.4) so a parent
 *     re-render that doesn't change `series` doesn't re-transpose
 *     points on every tick. Pie data uses a similar memo for parity.
 *   - Fixes the `locked` prop typo at the in-chart BlockHeader: it
 *     was being passed as a shorthand boolean (always true) instead
 *     of `locked={locked}` — meaning the title was unconditionally
 *     read-only even on unlocked charts.
 *   - Series metadata + source dataset link drains to the context-view
 *     popover (spec §5 row for Chart).
 */

import { memo, useCallback, useMemo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BlockTag, ChartBlockData, ChartSeries } from "@simplesurface/shared";
import { toast } from "@simplesurface/ui";
import { formatCompactNumber } from "@/lib/number-format";
import { regenerateChart } from "@/lib/regenerate-chart";
import { LockIndicator, TagPills } from "./shared";
import { BlockShell } from "./_block-shared/block-shell";
import { BlockHeader } from "./_block-shared/block-header";
import { AIProvenanceShell } from "@/components/canvas/blocks/ai-provenance-shell";

interface ChartBlockNodeData {
  blockData: ChartBlockData;
  tags: BlockTag[];
  locked: boolean;
  width: number;
  height: number;
  sourceIds?: string[];
  [key: string]: unknown;
}

/**
 * Brand-aligned chart palette. First color is `--accent-amber`; the
 * rest cycle through `--semantic-*` tokens. Six entries cover ~all
 * real-world skill output (TAM/SAM/SOM ≈ 3, market segments ≈ 4-5).
 */
export const CHART_PALETTE = [
  "var(--color-accent-amber, #d4a843)",
  "var(--color-semantic-info, #5c7a9b)",
  "var(--color-semantic-success, #5b8c5a)",
  "var(--color-semantic-warning, #c4943e)",
  "var(--color-semantic-error, #b85c5c)",
  "var(--color-accent-amber-dark, #b08a2e)",
] as const;

export function colorForSeries(idx: number): string {
  return CHART_PALETTE[idx % CHART_PALETTE.length]!;
}

/**
 * Recharts' bar/line input shape: an array of `{ x, [seriesName]:
 * y }` objects. Skill-emitted shape is series-of-points; we transpose
 * once on render. Pure helper exposed for tests.
 */
export function transposeSeriesForCartesian(
  series: ChartSeries[]
): Array<Record<string, string | number>> {
  // Collect every distinct x value across all series in stable order
  // (first series first, then any new x from subsequent series).
  const xOrder: Array<string | number> = [];
  const seen = new Set<string>();
  for (const s of series) {
    for (const p of s.values) {
      const key = String(p.x);
      if (!seen.has(key)) {
        seen.add(key);
        xOrder.push(p.x);
      }
    }
  }
  return xOrder.map((x) => {
    const row: Record<string, string | number> = { x };
    for (const s of series) {
      const point = s.values.find((p) => String(p.x) === String(x));
      if (point) row[s.name] = point.y;
    }
    return row;
  });
}

/**
 * Pie input shape: `[{ name, value }]`. Pie ignores all but the first
 * series — multi-series pies aren't meaningful.
 */
export function pieDataFromSeries(series: ChartSeries[]): Array<{ name: string; value: number }> {
  const first = series[0];
  if (!first) return [];
  return first.values.map((p) => ({ name: String(p.x), value: p.y }));
}

export const ChartBlockNode = memo(function ChartBlockNode({ id, data, selected }: NodeProps) {
  const { blockData, tags, locked, width } = data as ChartBlockNodeData;
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);

  const w = width || 480;

  const moeLabel = blockData.title ? `Chart — ${blockData.title}` : `${blockData.kind} chart`;

  const hasAiProvenance = !!blockData.aiProvenance;

  // Regenerate handler — a chart drawn from a table (C4) re-draws from it;
  // any other chart routes through Moe with a structured prompt
  // pointing at this chart's source dataset. AIProvenanceShell already
  // hosts a RerunSkillButton for skill-spawned charts; the floating-
  // panel regenerate slot is the universal path that works for both
  // skill-spawned and manually-created charts.
  const handleRegenerate = useCallback(() => {
    if (locked) return;
    // C4 — a chart drawn from a table draws itself again from the table as it is now.
    if (blockData.fromTable) {
      const res = regenerateChart(id);
      if (!res.ok) toast.error(res.message);
      return;
    }
    const title = blockData.title ?? "this chart";
    openMoeWithContext(
      { source: "block", blockId: id, label: moeLabel },
      `Regenerate ${title} with the latest dataset, keeping its current series.`
    );
  }, [id, moeLabel, locked, openMoeWithContext, blockData.title, blockData.fromTable]);

  // Empty-data detection — locked spec line 134.
  const totalPoints = blockData.series.flatMap((s) => s.values).length;
  const isEmpty = totalPoints === 0;

  const chartInner = (
    <div
      data-testid="chart-block-node"
      data-chart-kind={blockData.kind}
      className={`nodrag nopan${selected ? " block-selected" : ""}`}
      style={{
        width: w,
        height: "100%",
        background: "var(--color-block-bg)",
        border: locked
          ? "1px dashed var(--color-block-border)"
          : "1px solid var(--color-block-border)",
        borderRadius: 4,
        overflow: "hidden",
        position: "relative",
        display: "flex",
        flexDirection: "column",
        ...(selected
          ? { outline: "2px solid var(--color-accent-amber)", outlineOffset: -1 }
          : null),
      }}
    >
      {locked && <LockIndicator />}

      {tags.length > 0 && (
        <div style={{ padding: "6px 8px" }}>
          <TagPills tags={tags} />
        </div>
      )}

      {/* Title row — suppress when wrapped in <AIProvenanceShell>
          (locked spec line 132). When NOT wrapped, use the shared
          <BlockHeader> so the cross-block title register is uniform.
          Phase 3 fix: pass `locked={locked}` instead of bare `locked`
          (which was a shorthand for `true`, making the chart title
          unconditionally read-only). */}
      {!hasAiProvenance && blockData.title && (
        <div data-testid="chart-block-title" style={{ padding: "8px 12px 4px" }}>
          <BlockHeader
            title={blockData.title}
            titlePlaceholder="Untitled chart"
            locked={locked}
            titleAriaLabel="Chart title"
          />
        </div>
      )}

      {/* Pie multi-series indicator — locked spec line 135. Pie's
          first-series-only failsafe ships a meaningful chart but
          silently drops series 2+; this surface tells the analyst
          which series they're looking at. */}
      {blockData.kind === "pie" && blockData.series.length > 1 && (
        <div
          data-testid="chart-pie-multi-series-indicator"
          className="text-block-meta"
          style={{
            padding: "0 12px 4px",
            color: "var(--color-ink-light)",
            textAlign: "center",
          }}
        >
          (showing series 1 of {blockData.series.length})
        </div>
      )}

      {/* nodrag/nopan so tooltip + legend interactions don't fight
          ReactFlow's pan handler. */}
      <div className="nodrag nopan" style={{ flex: 1, minHeight: 0 }}>
        {isEmpty ? <EmptyDataPanel /> : <ChartBody data={blockData} />}
      </div>

      {/* Gate 5 — always visible, never gated on `selected`: this text has
          to be in the DOM whenever chart-snapshot.ts rasterizes the node,
          which happens on an export click, not necessarily while the block
          is selected. See sourceCitation's doc comment (types/canvas.ts)
          for why this is the actual citation-travel mechanism, not chrome. */}
      {blockData.sourceCitation && (
        <div
          data-testid="chart-source-citation"
          style={{
            padding: "2px 12px 6px",
            fontSize: 9,
            lineHeight: 1.3,
            color: "var(--color-ink-light)",
          }}
        >
          {blockData.sourceCitation}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
      <Handle
        type="target"
        position={Position.Left}
        className="!bg-paper-parchment !border-paper-parchment !w-2 !h-2 opacity-0 hover:opacity-100"
      />
    </div>
  );

  return (
    <BlockShell
      blockId={id}
      blockType="chart"
      selected={!!selected}
      locked={locked}
      moeLabel={moeLabel}
      extraSlots={["regenerate"]}
      onRegenerate={handleRegenerate}
    >
      {hasAiProvenance && blockData.aiProvenance ? (
        <AIProvenanceShell
          blockId={id}
          title={blockData.aiProvenance.title}
          locked={locked}
          provenance={{
            kind: "skill-run",
            runId: blockData.aiProvenance.skillRunId,
            skillName: blockData.aiProvenance.skillName,
            costUsd: blockData.aiProvenance.costUsd,
            durationMs: blockData.aiProvenance.durationMs,
            modelId: blockData.aiProvenance.modelId,
            completedAt: blockData.aiProvenance.completedAt,
            sourcesScraped: blockData.aiProvenance.sourcesScraped,
            verification: blockData.aiProvenance.verification,
          }}
        >
          {chartInner}
        </AIProvenanceShell>
      ) : (
        chartInner
      )}
    </BlockShell>
  );
});

/* ── Empty-data state ──────────────────────────────────────────── */

function EmptyDataPanel() {
  return (
    <div
      data-testid="chart-block-empty"
      className="text-block-aside"
      style={{
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--color-ink-light)",
      }}
    >
      No data
    </div>
  );
}

/* ── Per-kind body renderer ─────────────────────────────────── */

const AXIS_TICK_STYLE = {
  fontSize: 11,
  fontFamily: "var(--font-body)",
  fill: "var(--color-ink-light, #9b9b9b)",
};

const AXIS_LABEL_STYLE = {
  fontSize: 11,
  fontFamily: "var(--font-body)",
  fill: "var(--color-ink-light, #9b9b9b)",
};

/**
 * Explicit YAxis width so formatted ticks (e.g. "474.18B") get room to
 * render instead of clipping against the default (too-narrow) recharts
 * width.
 *
 * The width has to hold BOTH the rotated axis label and the tick text,
 * because `position: "insideLeft"` places the label inside this same
 * band. Budget, at the 11px axis font:
 *
 *   rotated label footprint  ~14px  (font height, not string length)
 *   gap                      ~18px
 *   widest tick "-999.99T"   ~52px
 *   ------------------------------
 *                             84px
 *
 * 64px was too narrow: ticks are right-aligned to the axis line, so
 * "600.00B" started at x~12 while the label sat at x~10-22 and the two
 * collided (verified in the browser, not just in jsdom — a unit test can
 * assert the width prop is present but not that the value is big enough).
 */
export const Y_AXIS_WIDTH = 84;
const CARTESIAN_MARGIN = { top: 8, right: 16, left: 16, bottom: 16 };

/** Longest an axis label renders before we ellipsize it — a long
 * unit string (or a stray seriesKey-shaped value) would otherwise
 * overlap the tick labels next to it. */
const MAX_AXIS_LABEL_CHARS = 20;

/** Pure helper exposed for tests. */
export function truncateAxisLabel(label: string): string {
  return label.length > MAX_AXIS_LABEL_CHARS
    ? `${label.slice(0, MAX_AXIS_LABEL_CHARS - 1)}…`
    : label;
}

/**
 * Shared tickFormatter/Tooltip-formatter for the numeric axis across
 * all three chart kinds — routes numbers through the compact
 * formatter (474183401146 → "474.18B") and leaves anything else
 * (recharts sometimes passes the raw dataKey through) untouched.
 * Pure helper exposed for tests.
 */
export function formatChartValue(value: unknown): string {
  return typeof value === "number" ? formatCompactNumber(value) : String(value);
}

function ChartBody({ data }: { data: ChartBlockData }) {
  // Audit P2.4 — memoize the transpose so a parent re-render that
  // doesn't change `series` doesn't re-walk every point. The series
  // reference is stable across canvas-store updates that don't touch
  // this block's data.
  const cartesian = useMemo(
    () => (data.kind === "pie" ? [] : transposeSeriesForCartesian(data.series)),
    [data.kind, data.series]
  );
  const pieData = useMemo(
    () => (data.kind === "pie" ? pieDataFromSeries(data.series) : []),
    [data.kind, data.series]
  );

  if (data.kind === "pie") {
    return (
      <ResponsiveContainer width="100%" height="100%">
        <PieChart data-testid="chart-pie">
          <Pie
            data={pieData}
            dataKey="value"
            nameKey="name"
            cx="50%"
            cy="50%"
            outerRadius="70%"
            label={(entry: { name?: string }) => entry.name ?? ""}
          >
            {pieData.map((_, idx) => (
              <Cell key={idx} fill={colorForSeries(idx)} />
            ))}
          </Pie>
          <Tooltip formatter={formatChartValue} />
          <Legend wrapperStyle={{ fontSize: 11, fontFamily: "var(--font-body)" }} />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  if (data.kind === "line") {
    return (
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={cartesian} margin={CARTESIAN_MARGIN} data-testid="chart-line">
          <CartesianGrid stroke="var(--color-block-divider, #e8dfc9)" strokeDasharray="3 3" />
          <XAxis
            dataKey="x"
            tick={AXIS_TICK_STYLE}
            label={
              data.xAxisLabel
                ? {
                    value: truncateAxisLabel(data.xAxisLabel),
                    position: "insideBottom",
                    offset: -4,
                    style: AXIS_LABEL_STYLE,
                  }
                : undefined
            }
          />
          <YAxis
            width={Y_AXIS_WIDTH}
            tick={AXIS_TICK_STYLE}
            tickFormatter={formatChartValue}
            label={
              data.yAxisLabel
                ? {
                    value: truncateAxisLabel(data.yAxisLabel),
                    angle: -90,
                    position: "insideLeft",
                    // `insideLeft` measures rightward, so a positive
                    // offset pushes the label INTO the tick text. Pin it
                    // to the left edge of the (now wider) axis band.
                    offset: 0,
                    style: AXIS_LABEL_STYLE,
                  }
                : undefined
            }
          />
          <Tooltip formatter={formatChartValue} />
          <Legend wrapperStyle={{ fontSize: 11, fontFamily: "var(--font-body)" }} />
          {data.series.map((s, idx) => (
            <Line
              key={s.name}
              type="monotone"
              dataKey={s.name}
              stroke={colorForSeries(idx)}
              strokeWidth={2}
              dot={{ r: 3 }}
              activeDot={{ r: 5 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }

  // bar
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={cartesian} margin={CARTESIAN_MARGIN} data-testid="chart-bar">
        <CartesianGrid stroke="var(--color-block-divider, #e8dfc9)" strokeDasharray="3 3" />
        <XAxis
          dataKey="x"
          tick={AXIS_TICK_STYLE}
          label={
            data.xAxisLabel
              ? {
                  value: truncateAxisLabel(data.xAxisLabel),
                  position: "insideBottom",
                  offset: -4,
                  style: AXIS_LABEL_STYLE,
                }
              : undefined
          }
        />
        <YAxis
          width={Y_AXIS_WIDTH}
          tick={AXIS_TICK_STYLE}
          tickFormatter={formatChartValue}
          label={
            data.yAxisLabel
              ? {
                  value: truncateAxisLabel(data.yAxisLabel),
                  angle: -90,
                  position: "insideLeft",
                  // See the line chart above: positive offset moves the
                  // label rightward into the ticks.
                  offset: 0,
                  style: AXIS_LABEL_STYLE,
                }
              : undefined
          }
        />
        <Tooltip formatter={formatChartValue} />
        <Legend wrapperStyle={{ fontSize: 11, fontFamily: "var(--font-body)" }} />
        {data.series.map((s, idx) => (
          <Bar key={s.name} dataKey={s.name} fill={colorForSeries(idx)} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
