"use client";

/**
 * The plot of a simple.docs chart block: bar, line or pie from a ChartSpec, drawn with recharts (the library the
 * canvas charts use). Fixed width and height — the caller measures — so the same component draws on screen and
 * into the off-screen render behind "copy as PNG". Title, legend and source line are drawn by the caller.
 *
 * House look (as the report charts): values on the marks when there are few and no y-axis then, a hairline grid,
 * thin lines, ink text (never the series colour), a legend only when it says something.
 */
import type { ReactElement } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartSpec } from "@simplesurface/simpledoc";
import { formatChartValue } from "./chart-format";
import { seriesColor, type ChartPalette } from "./chart-palette";

export interface ChartFigureProps {
  spec: ChartSpec;
  width: number;
  height: number;
  palette: ChartPalette;
  /** Hover tooltips (on screen only). */
  interactive?: boolean;
  /** Draw-in animation (on screen only; a copied PNG must be fully drawn). */
  animate?: boolean;
}

type Row = Record<string, string | number | null>;

const rowsOf = (spec: ChartSpec): Row[] =>
  spec.categories.map((name, i) => {
    const row: Row = { name };
    spec.series.forEach((s, k) => {
      row[`s${k}`] = s.values[i] ?? null;
    });
    return row;
  });

/** Pie slices: the first series, positive values only. */
export function pieSlices(spec: ChartSpec): { name: string; value: number; index: number }[] {
  const first = spec.series[0];
  if (!first) return [];
  return spec.categories
    .map((name, index) => ({ name, value: first.values[index] ?? 0, index }))
    .filter((s) => s.value > 0);
}

/** Many or long category names read better as horizontal bars. */
export function prefersHorizontal(spec: ChartSpec): boolean {
  const longest = Math.max(0, ...spec.categories.map((c) => c.length));
  return (
    spec.kind === "bar" &&
    (spec.categories.length > 10 || (spec.categories.length > 5 && longest > 14))
  );
}

/** How tall the plot wants to be at `width`. */
export function figureHeight(spec: ChartSpec, width: number): number {
  if (spec.kind === "pie") return Math.round(Math.min(340, Math.max(240, width * 0.5)));
  if (prefersHorizontal(spec)) {
    return Math.min(640, 40 + spec.categories.length * (spec.series.length * 16 + 12));
  }
  return Math.round(Math.min(360, Math.max(240, width * 0.42)));
}

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function ChartFigure(props: ChartFigureProps): ReactElement {
  const { spec, width, height, palette, interactive = false, animate = false } = props;
  const tick = { fill: palette.axis, fontSize: 12, fontFamily: palette.font };
  const fmt = (v: unknown) => (typeof v === "number" ? formatChartValue(v, spec.unit) : "");
  const tooltip = interactive ? (
    <Tooltip
      formatter={(v) => fmt(v)}
      contentStyle={{
        background: "var(--color-paper-white, #fff8f0)",
        border: "1px solid var(--color-paper-parchment, #ded4c2)",
        borderRadius: 6,
        fontSize: 12,
        color: "var(--color-ink-black, #1a1a1a)",
      }}
      cursor={{ fill: "rgba(128,128,128,0.08)" }}
    />
  ) : null;

  if (spec.kind === "pie") {
    const slices = pieSlices(spec);
    const total = slices.reduce((a, s) => a + s.value, 0);
    return (
      <PieChart width={width} height={height}>
        {tooltip}
        <Pie
          data={slices}
          dataKey="value"
          nameKey="name"
          cx="50%"
          cy="50%"
          outerRadius={Math.max(60, Math.min(height / 2 - 36, width / 2 - 90))}
          stroke={palette.gap}
          strokeWidth={2}
          isAnimationActive={animate}
          labelLine={{ stroke: palette.grid }}
          label={(p: {
            name?: string;
            value?: number;
            x?: number;
            y?: number;
            textAnchor?: "start" | "middle" | "end" | "inherit";
          }) => (
            <text
              x={p.x}
              y={p.y}
              textAnchor={p.textAnchor}
              dominantBaseline="central"
              fill={palette.ink}
              fontSize={12}
              fontFamily={palette.font}
            >
              {`${clip(p.name ?? "", 22)} ${Math.round(((p.value ?? 0) / total) * 100)}%`}
            </text>
          )}
        >
          {slices.map((s) => (
            <Cell key={s.index} fill={seriesColor(palette, s.index)} />
          ))}
        </Pie>
      </PieChart>
    );
  }

  const data = rowsOf(spec);
  const marks = spec.categories.length * spec.series.length;
  const labelled = spec.kind === "bar" && marks <= 12;

  if (spec.kind === "line") {
    return (
      <LineChart
        width={width}
        height={height}
        data={data}
        margin={{ top: 12, right: 20, bottom: 4, left: 4 }}
      >
        <CartesianGrid stroke={palette.grid} vertical={false} />
        <XAxis
          dataKey="name"
          tick={tick}
          tickLine={false}
          axisLine={{ stroke: palette.grid }}
          tickFormatter={(v) => clip(String(v), 14)}
        />
        <YAxis tick={tick} tickLine={false} axisLine={false} width={52} tickFormatter={fmt} />
        {tooltip}
        {spec.series.map((s, k) => (
          <Line
            key={k}
            type="monotone"
            dataKey={`s${k}`}
            name={s.name}
            stroke={seriesColor(palette, k)}
            strokeWidth={2}
            dot={{ r: 3, fill: seriesColor(palette, k), stroke: palette.gap }}
            activeDot={{ r: 4 }}
            connectNulls={false}
            isAnimationActive={animate}
          />
        ))}
      </LineChart>
    );
  }

  if (prefersHorizontal(spec)) {
    const longest = Math.max(...spec.categories.map((c) => Math.min(c.length, 26)));
    return (
      <BarChart
        width={width}
        height={height}
        data={data}
        layout="vertical"
        margin={{ top: 4, right: 56, bottom: 4, left: 4 }}
        barCategoryGap="22%"
      >
        <XAxis type="number" hide />
        <YAxis
          dataKey="name"
          type="category"
          tick={tick}
          tickLine={false}
          axisLine={{ stroke: palette.grid }}
          width={Math.min(170, Math.max(60, longest * 6.6 + 12))}
          interval={0}
          tickFormatter={(v) => clip(String(v), 26)}
        />
        {tooltip}
        {spec.series.map((s, k) => (
          <Bar
            key={k}
            dataKey={`s${k}`}
            name={s.name}
            fill={seriesColor(palette, k)}
            radius={[0, 2, 2, 0]}
            isAnimationActive={animate}
          >
            <LabelList
              dataKey={`s${k}`}
              position="right"
              formatter={fmt}
              fill={palette.ink}
              fontSize={11}
              fontFamily={palette.font}
            />
          </Bar>
        ))}
      </BarChart>
    );
  }

  return (
    <BarChart
      width={width}
      height={height}
      data={data}
      margin={{ top: labelled ? 22 : 12, right: 12, bottom: 4, left: 4 }}
      barCategoryGap="24%"
    >
      <CartesianGrid stroke={palette.grid} vertical={false} />
      <XAxis
        dataKey="name"
        tick={tick}
        tickLine={false}
        axisLine={{ stroke: palette.grid }}
        interval={0}
        tickFormatter={(v) => clip(String(v), 14)}
      />
      {labelled ? (
        <YAxis hide />
      ) : (
        <YAxis tick={tick} tickLine={false} axisLine={false} width={52} tickFormatter={fmt} />
      )}
      {tooltip}
      {spec.series.map((s, k) => (
        <Bar
          key={k}
          dataKey={`s${k}`}
          name={s.name}
          fill={seriesColor(palette, k)}
          radius={[2, 2, 0, 0]}
          isAnimationActive={animate}
        >
          {labelled ? (
            <LabelList
              dataKey={`s${k}`}
              position="top"
              formatter={fmt}
              fill={palette.ink}
              fontSize={11}
              fontFamily={palette.font}
            />
          ) : null}
        </Bar>
      ))}
    </BarChart>
  );
}

/** Legend entries: one per series when there are two or more (a pie names its slices on the plot). */
export function legendItems(
  spec: ChartSpec,
  palette: ChartPalette
): { name: string; color: string }[] {
  if (spec.kind === "pie" || spec.series.length < 2) return [];
  return spec.series.map((s, k) => ({ name: s.name, color: seriesColor(palette, k) }));
}
