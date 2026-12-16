/**
 * The chart blocks (DESIGN-LIBRARY §2.5, §4.2): column, bar_ranked, stacked, line, donut,
 * waterfall, scatter, area (stacked) and combo (columns and a line on a second axis). Each lays out a fixed plot area and draws its marks for the screen, and
 * hands the .pptx a native chart with the same plot area, the same scale, the same colours
 * (data editable in PowerPoint). Pure.
 *
 * House rules code enforces: bars start at zero, labels on the marks (no value axis on labelled
 * bars), no rotated labels, one highlight (the focus in the accent, the rest grey), time left to
 * right, ranked bars biggest first with "Others" last, numbers formatted by code with the unit
 * and period in the unit line.
 */

import {
  contrast,
  hex,
  inkOnAll,
  mix,
  type ChartEl,
  type Color,
  type DrawEl,
  type TextEl,
} from "./elements.js";
import {
  type Frame,
  exhibitHeader,
  linesFor,
  numRun,
  plainRuns,
  textBox,
  widthOf,
  type RunData,
} from "./frame.js";
import { lineHeight, type Box, type RegionId } from "./geometry.js";
import { SHAPE } from "./library.js";
import { DEFAULT_SLIDE_FONT, type RunIn } from "./metrics.js";
import { formatNumber, type Resolved } from "./numbers.js";
import { AGGREGATE, dateOrder, type BlockData } from "./resolve.js";

type Of<T extends BlockData["type"]> = Extract<BlockData, { type: T }>;

/** The least a bar shows on screen, in points: a small value is still a bar, never an empty row. */
const MIN_BAR = 3;

/* ── Units: one scale and one unit line per chart ──────────────────── */

export interface Units {
  scale: number;
  /** The decimals every value prints with when they share one count (`same`); else the most any value has. */
  decimals: number;
  /**
   * Every value prints, as its source writes it, with the same decimals: then one label format (PowerPoint's, one per
   * chart) shows each exactly. Otherwise each label is the value's own text.
   */
  same: boolean;
  /** "USD billion", "%", "units". */
  unit: string;
  indian: boolean;
}

const SCALE_WORD: Record<string, number> = {
  thousand: 1e3,
  lakh: 1e5,
  million: 1e6,
  crore: 1e7,
  billion: 1e9,
  trillion: 1e12,
  "lakh crore": 1e12,
};

/** The scale a value is written at: 1e9 for "USD 106.08 billion", 1 for a per cent or a plain count. */
const scaleOfValue = (v: Resolved) =>
  v.measure !== "pp" && !v.measure.percent && v.measure.scale ? SCALE_WORD[v.measure.scale]! : 1;

/**
 * The decimals that print `v` at `scale` exactly as its source writes it: its own decimals at its own scale; moved to a
 * larger scale, as many more as the shift needs ("780 million" in billions is 0.78), never fewer. Never rounds.
 */
function exactDecimals(v: Resolved, scale: number): { min: number; max: number } {
  const shift = Math.round(Math.log10(scale / scaleOfValue(v)));
  const max = Math.max(0, v.decimals + shift);
  return { min: Math.min(v.decimals, max), max };
}

export function unitsOf(values: readonly Resolved[]): Units {
  const vs = values.filter(Boolean);
  const first = vs[0];
  if (!first) return { scale: 1, decimals: 0, same: true, unit: "", indian: false };
  // Each value printed as its source writes it at the chart's scale ("4", "4.835"): one shared count of decimals lets
  // one label format show them all; any other count would pad ("4.000") or round ("4.84").
  const withDecimals = (u: Omit<Units, "decimals" | "same">): Units => {
    const counts = vs
      .filter((v) => !v.range)
      .map((v) => (cellText(v, { ...u, decimals: 0, same: true }).split(".")[1] ?? "").length);
    const same = counts.every((c) => c === counts[0]);
    return { ...u, decimals: Math.max(0, ...counts), same };
  };
  if (first.measure === "pp")
    return withDecimals({ scale: 1, unit: "percentage points", indian: false });
  if (first.measure.percent) return withDecimals({ scale: 1, unit: "%", indian: false });
  const m = first.measure;
  const counts = new Map<string, number>();
  for (const v of vs)
    if (v.measure !== "pp" && v.measure.scale)
      counts.set(v.measure.scale, (counts.get(v.measure.scale) ?? 0) + 1);
  const scaleWord =
    [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || SCALE_WORD[b[0]]! - SCALE_WORD[a[0]]!
    )[0]?.[0] ?? null;
  return withDecimals({
    scale: scaleWord ? SCALE_WORD[scaleWord]! : 1,
    unit: [m.currency, scaleWord, m.unit].filter(Boolean).join(" "),
    indian: vs.some((v) => v.prefix === "" && /,\d{2},/.test(v.text)),
  });
}

export const isPeriodLabel = (label: string) => dateOrder(label) !== null;

/** The unit line: "USD billion, 2025–2031", "%, 2024". */
export function unitLine(
  u: Units,
  labels: readonly string[],
  values: readonly Resolved[]
): string | null {
  const periods = labels.length >= 2 && labels.every(isPeriodLabel);
  let when = "";
  if (periods) when = `${labels[0]}–${labels[labels.length - 1]}`;
  else {
    const ps = new Set(values.map((v) => v.period?.label ?? ""));
    if (ps.size === 1 && [...ps][0]) when = [...ps][0]!;
  }
  const text = [u.unit, when].filter(Boolean).join(", ");
  return text || null;
}

/**
 * A value's label on a chart: as its source writes it, at the chart's scale (never padded, never rounded). A value below
 * zero carries a real minus ("−39", never "-39"), and never loses it (19 Nov: a figure is never shown without its sign).
 */
export const labelOf = (v: Resolved, u: Units) => {
  const t = cellText(v, u).replace(/^[-–](?=\d)/, "−");
  return v.value < 0 && !/^[−+]/.test(t) && /^\d/.test(t) ? `−${t}` : t;
};

/**
 * A value as one cell of a column prints it under the column's unit: exactly as its source writes it, at the column's
 * scale, with its own decimals ("4", "4.835", "5.50" side by side; never "4.00" or "4.84"). A range or a worked-out
 * figure prints its own text.
 */
export function cellText(v: Resolved, u: Units): string {
  if (v.range) return v.text;
  const d = exactDecimals(v, u.scale);
  const shown = v.measure !== "pp" && !v.measure.percent ? v.value / u.scale : v.value;
  return shown.toLocaleString(u.indian ? "en-IN" : "en-US", {
    minimumFractionDigits: d.min,
    maximumFractionDigits: d.max,
  });
}

const fmtCode = (decimals: number) => (decimals > 0 ? `#,##0.${"0".repeat(decimals)}` : "#,##0");

/* ── Shared drawing ────────────────────────────────────────────────── */

/** An axis tick as the screen marks print it: below zero with a real minus ("−6", never "-6"), as labelOf. */
const tickOf = (v: number, decimals: number) => formatNumber(v, decimals).replace(/^-(?=\d)/, "−");

/** A text element drawn only on screen (inside a native chart). */
function mark(
  f: Frame,
  box: Box,
  runs: RunIn<RunData>[],
  o: Partial<TextEl> & { size?: number; color: Color },
  what?: string
): TextEl {
  // Labels at the frame's size (Frame.type): what is measured here is what is drawn.
  const LABEL = f.type.label;
  const el = textBox(f, box, runs, {
    size: o.size ?? LABEL,
    color: o.color,
    align: o.align ?? "center",
    valign: o.valign ?? "top",
    maxLines: 2,
    what: what ?? "A chart label",
  });
  f.els.pop();
  return el;
}

function legend(
  f: Frame,
  x: number,
  y: number,
  w: number,
  items: { label: string; color: Color }[],
  into: DrawEl[]
) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  let cx = x;
  let cy = y;
  for (const it of items) {
    const tw = widthOf(plainRuns(it.label), LABEL);
    if (cx > x && cx + 12 + tw > x + w) {
      cx = x;
      cy += LH + 2;
    }
    into.push({ kind: "rect", box: { x: cx, y: cy + 2, w: 8, h: 8 }, fill: it.color });
    into.push(
      mark(f, { x: cx + 12, y: cy, w: tw + 2, h: LH }, plainRuns(it.label), {
        color: f.p.inkMuted,
        align: "left",
      })
    );
    cx += 12 + tw + 14;
  }
  return cy + LH - y;
}

function chart(f: Frame, box: Box, plot: Box, spec: ChartEl["spec"], marks: DrawEl[]): ChartEl {
  return f.add({ kind: "chart", box, plot, spec, marks });
}

const baseOpts = (f: Frame) => ({
  catAxisLabelColor: hex(f.p.inkMuted),
  catAxisLabelFontSize: f.type.label,
  catAxisLabelFontFace: f.p.font ?? DEFAULT_SLIDE_FONT,
  catAxisLineShow: true,
  catAxisLineColor: hex(f.p.rule),
  catAxisLabelRotate: 0,
  catAxisMajorTickMark: "none",
  valAxisMajorTickMark: "none",
  dataLabelFontSize: f.type.label,
  dataLabelFontFace: f.p.font ?? DEFAULT_SLIDE_FONT,
  dataLabelColor: hex(f.p.ink),
  legendFontSize: f.type.label,
  legendFontFace: f.p.font ?? DEFAULT_SLIDE_FONT,
  legendColor: hex(f.p.inkMuted),
});

/** Category labels under equal slots, at most two lines; returns the height they take. */
function catLabels(
  f: Frame,
  labels: string[],
  x: number,
  slot: number,
  y: number,
  bold: (i: number) => boolean,
  into: DrawEl[],
  measureOnly = false
): number {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const lines = Math.max(
    1,
    ...labels.map((l) => Math.min(2, linesFor(plainRuns(l), slot - 4, LABEL)))
  );
  if (labels.some((l) => linesFor(plainRuns(l), slot - 4, LABEL) > 2))
    f.overflow(
      `A category label runs past two lines (${labels.find((l) => linesFor(plainRuns(l), slot - 4, LABEL) > 2)})`
    );
  if (!measureOnly)
    labels.forEach((l, i) =>
      into.push(
        mark(f, { x: x + i * slot + 2, y, w: slot - 4, h: lines * LH }, plainRuns(l, bold(i)), {
          color: bold(i) ? f.p.ink : f.p.inkMuted,
        })
      )
    );
  return lines * LH;
}

/* ── column ────────────────────────────────────────────────────────── */

export function column(f: Frame, d: Of<"column">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const values = d.series.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
  const u = unitsOf(values);
  let top = exhibitHeader(f, R, d.title, unitLine(u, d.categories, values));
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const k = d.series.length;
  const n = d.categories.length;
  if (!n || !k) return;
  const focusSeries = d.series.findIndex((s) => s.name && s.name === d.focus);
  const focusCat = focusSeries < 0 ? d.categories.indexOf(d.focus ?? "") : -1;
  const seriesColors =
    focusSeries >= 0
      ? d.series.map((_, i) =>
          i === focusSeries ? p.accent : i % 2 ? mix(p.grey, p.paper, 0.4) : p.grey
        )
      : d.series.map((_, i) => p.series[i]!);
  const chartTop = top;
  if (k >= 2)
    top +=
      legend(
        f,
        R.x,
        top,
        R.w,
        d.series.map((s, i) => ({ label: s.name, color: seriesColors[i]! })),
        marks
      ) + 6;
  const band = d.annotations.length ? 24 : 0;
  const slot = R.w / n;
  const catH = catLabels(f, d.categories, R.x, slot, 0, () => false, [], true) + 6;
  const plot: Box = { x: R.x, y: top + band, w: R.w, h: R.y + R.h - catH - top - band };
  if (plot.h < 40) f.overflow("The columns have no room to draw");
  const scaled = d.series.map((s) =>
    s.values.map((v) =>
      v ? v.value / (v.measure !== "pp" && !v.measure.percent ? u.scale : 1) : 0
    )
  );
  const all = scaled.flat();
  const vMax = Math.max(0, ...all) * 1.15 || 1;
  const vMin = Math.min(0, ...all) * 1.15;
  const yOf = (v: number) => plot.y + ((vMax - v) / (vMax - vMin)) * plot.h;
  const zero = yOf(0);
  const maxBar = k === 1 ? 56 : 36;
  const gap = Math.min(400, Math.max(50, (slot / maxBar - k) * 100));
  const barW = slot / (k + gap / 100);
  const forecastAt = d.forecastFrom ? d.categories.indexOf(d.forecastFrom) : -1;
  const isForecast = (i: number) =>
    (forecastAt >= 0 && i >= forecastAt) || /\d[FE]$/.test(d.categories[i]!);
  // One colour per bar for a single series (focus, forecast, aggregate); per series otherwise.
  const pointColors = d.categories.map((c, i) => {
    const agg = AGGREGATE.test(c);
    if (focusCat >= 0)
      return i === focusCat ? p.accent : agg || isForecast(i) ? mix(p.grey, p.paper, 0.4) : p.grey;
    return agg ? p.series[p.series.length - 1]! : isForecast(i) ? p.forecast : seriesColors[0]!;
  });
  const labelFits = d.series.every((s) =>
    s.values.every(
      (v) => !v || widthOf([{ text: labelOf(v, u) }], LABEL) <= slot / k + (k === 1 ? -4 : 2)
    )
  );
  if (!labelFits) f.overflow("Value labels are wider than their columns");
  d.series.forEach((s, si) =>
    s.values.forEach((v, i) => {
      if (!v) return;
      const val = scaled[si]![i]!;
      const x = plot.x + i * slot + (slot - k * barW) / 2 + si * barW;
      const drawn = Math.abs(yOf(val) - zero);
      const h = val && drawn < MIN_BAR ? MIN_BAR : drawn;
      const y = val && drawn < MIN_BAR ? (val > 0 ? zero - h : zero) : Math.min(yOf(val), zero);
      const fill = k === 1 ? pointColors[i]! : seriesColors[si]!;
      marks.push({
        kind: "rect",
        box: { x, y, w: barW, h },
        fill,
        num: { key: v.key, check: v.check },
      });
      const focus = (k === 1 && i === focusCat) || si === focusSeries;
      const ly = val >= 0 ? y - LH - 1 : y + h + 1;
      (u.same ? marks : own).push(
        mark(f, { x: x + barW / 2 - 40, y: ly, w: 80, h: LH }, [numRun(v, labelOf(v, u), focus)], {
          color: p.ink,
        })
      );
    })
  );
  marks.push({
    kind: "line",
    x1: plot.x,
    y1: zero,
    x2: plot.x + plot.w,
    y2: zero,
    color: p.rule,
    width: 0.75,
  });
  catLabels(f, d.categories, R.x, slot, plot.y + plot.h + 6, (i) => i === focusCat, marks);
  // Growth labels: a CAGR arrow over the bars, or the change between neighbours.
  const annotations: DrawEl[] = [];
  const barMid = (i: number) => plot.x + i * slot + slot / 2;
  for (const a of d.annotations) {
    f.calcs.push(a.value);
    const sign = a.value.value < 0 ? "−" : "+";
    if (d.growth === "cagr") {
      const y = plot.y - 8;
      annotations.push({
        kind: "line",
        x1: barMid(a.from),
        y1: y,
        x2: barMid(a.to),
        y2: y,
        color: p.inkMuted,
        width: 1,
        arrow: "end",
      });
      const runs: RunIn<RunData>[] = [
        { text: "CAGR " },
        numRun(a.value, `${sign}${a.value.text}`, true),
      ];
      const w = widthOf(runs, LABEL) + 8;
      const cx = (barMid(a.from) + barMid(a.to)) / 2;
      annotations.push({
        kind: "rect",
        box: { x: cx - w / 2, y: y - LH / 2 - 1, w, h: LH + 2 },
        fill: p.paper,
      });
      annotations.push(
        textBox(f, { x: cx - w / 2, y: y - LH / 2, w, h: LH }, runs, {
          size: LABEL,
          color: p.ink,
          align: "center",
          maxLines: 1,
          what: "Growth label",
        })
      );
      f.els.pop();
    } else {
      const cx = (barMid(a.from) + barMid(a.to)) / 2;
      annotations.push(
        textBox(
          f,
          { x: cx - slot / 2, y: plot.y - LH - 6, w: slot, h: LH },
          [numRun(a.value, `${sign}${a.value.text}`)],
          {
            size: LABEL,
            color: p.inkMuted,
            align: "center",
            maxLines: 1,
            what: "Growth label",
          }
        )
      );
      f.els.pop();
    }
  }
  const box: Box = { x: R.x, y: chartTop, w: R.w, h: R.y + R.h - chartTop };
  chart(
    f,
    box,
    plot,
    {
      type: "bar",
      data: d.series.map((s, si) => ({
        name: s.name || d.title,
        labels: d.categories,
        values: scaled[si]!,
      })),
      options: {
        ...baseOpts(f),
        barDir: "col",
        barGrouping: "clustered",
        barGapWidthPct: Math.round(gap),
        chartColors: (k === 1 ? pointColors : seriesColors).map(hex),
        valAxisHidden: true,
        valAxisMinVal: vMin,
        valAxisMaxVal: vMax,
        valGridLine: { style: "none" },
        catAxisLabelPos: vMin < 0 ? "low" : "nextTo",
        showValue: u.same,
        dataLabelPosition: "outEnd",
        dataLabelFormatCode: fmtCode(u.decimals),
        showLegend: k >= 2,
        legendPos: "t",
      },
    },
    marks
  );
  for (const el of own) f.add(el);
  for (const a of annotations) f.add(a);
}

/* ── bar_ranked ────────────────────────────────────────────────────── */

export function barRanked(f: Frame, d: Of<"bar_ranked">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const u = unitsOf(d.items.map((i) => i.value));
  const top = exhibitHeader(
    f,
    R,
    d.title,
    unitLine(
      u,
      [],
      d.items.map((i) => i.value)
    )
  );
  const named = d.items
    .filter((i) => !AGGREGATE.test(i.label))
    .sort((a, b) => b.value.value - a.value.value);
  const items = [...named, ...d.items.filter((i) => AGGREGATE.test(i.label))];
  const n = items.length;
  if (!n) return;
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const labelW = Math.min(165.6, R.w * 0.38);
  const texts = items.map((i) => labelOf(i.value, u));
  const valueRoom = Math.max(...texts.map((t) => widthOf([{ text: t, bold: true }], LABEL))) + 10;
  const plot: Box = { x: R.x + labelW, y: top, w: R.w - labelW - valueRoom, h: R.y + R.h - top };
  const rowH = plot.h / n;
  const thick = Math.min(22, rowH * 0.62);
  // The schema's gap is 0–500% (ST_GapAmount): past it PowerPoint won't open the file (2 bars, no so-what: 558). At the
  // cap the native bars come out a little thicker than the marks; their centres, under the labels, stay where they are.
  const gap = Math.min(500, Math.max(10, (rowH / thick - 1) * 100));
  const vals = items.map(
    (i) => i.value.value / (i.value.measure !== "pp" && !i.value.measure.percent ? u.scale : 1)
  );
  const vMax = Math.max(0, ...vals) || 1;
  const vMin = Math.min(0, ...vals);
  const xOf = (v: number) => plot.x + ((v - vMin) / (vMax - vMin)) * plot.w;
  const focus = items.findIndex((i) => i.label === d.focus);
  const colors = items.map((it, i) =>
    focus >= 0
      ? i === focus
        ? p.accent
        : p.grey
      : AGGREGATE.test(it.label)
        ? p.series[p.series.length - 1]!
        : p.series[0]!
  );
  const barEnds: number[] = [];
  items.forEach((it, i) => {
    const cy = plot.y + i * rowH + rowH / 2;
    const lines = linesFor(plainRuns(it.label), labelW - 8, LABEL);
    if (lines > 2 || lines * LH > rowH) f.overflow(`The label "${it.label}" does not fit its row`);
    const lh = Math.min(lines, 2) * LH;
    marks.push(
      mark(f, { x: R.x, y: cy - lh / 2, w: labelW - 8, h: lh }, plainRuns(it.label, i === focus), {
        color: p.ink,
        align: "right",
      })
    );
    const x0 = xOf(0);
    const x1 = xOf(vals[i]!);
    const drawn = Math.abs(x1 - x0);
    const thin = !!vals[i]! && drawn < MIN_BAR;
    const w = thin ? MIN_BAR : drawn;
    const left = thin ? (vals[i]! > 0 ? x0 : x0 - w) : Math.min(x0, x1);
    const right = thin ? left + w : Math.max(x0, x1);
    marks.push({
      kind: "rect",
      box: { x: left, y: cy - thick / 2, w, h: thick },
      fill: colors[i]!,
      num: { key: it.value.key, check: it.value.check },
    });
    const tw = widthOf([{ text: texts[i]!, bold: i === focus }], LABEL);
    barEnds[i] = right + 4 + tw;
    (u.same ? marks : own).push(
      mark(
        f,
        { x: right + 4, y: cy - LH / 2, w: tw + 4, h: LH },
        [numRun(it.value, texts[i]!, i === focus)],
        { color: p.ink, align: "left" }
      )
    );
  });
  marks.push({
    kind: "line",
    x1: xOf(0),
    y1: plot.y,
    x2: xOf(0),
    y2: plot.y + plot.h,
    color: p.rule,
    width: 0.75,
  });
  chart(
    f,
    { x: R.x, y: top, w: R.w, h: R.y + R.h - top },
    plot,
    {
      type: "bar",
      data: [
        {
          name: d.title,
          labels: [...items].reverse().map((i) => i.label),
          values: [...vals].reverse(),
        },
      ],
      options: {
        ...baseOpts(f),
        catAxisLabelColor: hex(p.ink),
        barDir: "bar",
        barGrouping: "clustered",
        barGapWidthPct: Math.round(gap),
        chartColors: [...colors].reverse().map(hex),
        valAxisHidden: true,
        valAxisMinVal: vMin,
        valAxisMaxVal: vMax,
        valGridLine: { style: "none" },
        showValue: u.same,
        dataLabelPosition: "outEnd",
        dataLabelFormatCode: fmtCode(u.decimals),
        showLegend: false,
      },
    },
    marks
  );
  for (const el of own) f.add(el);
  // The gap on two bars: how many times the bigger is the smaller, by the smaller bar's value. A text box of
  // its own over the native chart (the .pptx carries it too).
  if (d.gap && n === 2) {
    const runs = [numRun(d.gap, d.gap.text, true)];
    const w = widthOf(runs, LABEL) + 6;
    const x = barEnds[1]! + 10;
    if (x + w > R.x + R.w) f.overflow("The gap label runs past the chart");
    textBox(f, { x, y: plot.y + 1.5 * rowH - LH / 2, w, h: LH }, runs, {
      size: LABEL,
      color: p.ink,
      align: "left",
      maxLines: 1,
      what: "Gap label",
    });
  }
}

/* ── stacked ───────────────────────────────────────────────────────── */

export function stacked(f: Frame, d: Of<"stacked">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const values = d.series.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
  const u = unitsOf(values);
  let top = exhibitHeader(
    f,
    R,
    d.title,
    d.percent
      ? unitLine({ ...u, unit: "% of total" }, d.labels, values)
      : unitLine(u, d.labels, values)
  );
  const chartTop = top;
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const n = d.labels.length;
  const k = d.series.length;
  if (!n || !k) return;
  const focus = d.series.findIndex((s) => s.name === d.focus);
  const colors = d.series.map((_, i) =>
    focus < 0
      ? p.series[i % p.series.length]!
      : i === focus
        ? p.accent
        : mix(p.grey, p.paper, (i % 3) * 0.25)
  );
  top +=
    legend(
      f,
      R.x,
      top,
      R.w,
      d.series.map((s, i) => ({ label: s.name, color: colors[i]! })),
      marks
    ) + 6;
  const slot = R.w / n;
  const totalsH = d.percent ? 0 : LH + 2;
  const catH = catLabels(f, d.labels, R.x, slot, 0, () => false, [], true) + 6;
  const plot: Box = { x: R.x, y: top + totalsH, w: R.w, h: R.y + R.h - catH - top - totalsH };
  const raw = d.series.map((s) =>
    s.values.map((v) =>
      v ? v.value / (v.measure !== "pp" && !v.measure.percent ? u.scale : 1) : 0
    )
  );
  const totals = d.labels.map((_, i) => raw.reduce((a, s) => a + (s[i] ?? 0), 0));
  const totalDecimals = d.labels.map((_, i) =>
    Math.max(
      0,
      ...d.series.map((s) => {
        const v = s.values[i];
        return v ? (labelOf(v, u).split(".")[1] ?? "").length : 0;
      })
    )
  );
  const shares = raw.map((s) => s.map((v, i) => (totals[i] ? v / totals[i]! : 0)));
  const plotted = d.percent ? shares.map((s) => s.map((v) => v * 100)) : raw;
  const vMax = d.percent ? 100 : Math.max(...totals) || 1;
  const gap = Math.min(300, Math.max(40, (slot / 64 - 1) * 100));
  const barW = slot / (1 + gap / 100);
  // PowerPoint draws every segment's value, so small segments give their labels up everywhere.
  const labels = !shares.some((s) => s.some((v) => v > 0 && v < SHAPE.stacked.labelsBelow));
  if (!labels) f.note("Some parts are under 4% of their bar: values are left off the segments.");
  const labelInk = inkOnAll(colors);
  d.labels.forEach((_, i) => {
    let acc = 0;
    const x = plot.x + i * slot + (slot - barW) / 2;
    d.series.forEach((s, si) => {
      const v = s.values[i];
      const val = plotted[si]![i]!;
      const y1 = plot.y + plot.h - ((acc + val) / vMax) * plot.h;
      const h = (val / vMax) * plot.h;
      acc += val;
      if (!v || h <= 0) return;
      marks.push({
        kind: "rect",
        box: { x, y: y1, w: barW, h: Math.max(0, h - 0.75) },
        fill: colors[si]!,
        num: { key: v.key, check: v.check },
      });
      if (labels && h >= LH + 1)
        (u.same ? marks : own).push(
          mark(f, { x, y: y1 + h / 2 - LH / 2, w: barW, h: LH }, [numRun(v, labelOf(v, u))], {
            color: labelInk,
          })
        );
      else if (labels) f.overflow(`A segment of "${d.labels[i]}" is too short for its value`);
    });
  });
  const extras: DrawEl[] = [];
  if (!d.percent)
    totals.forEach((t, i) => {
      const x = plot.x + i * slot;
      const y = plot.y + plot.h - (t / vMax) * plot.h - LH - 2;
      extras.push(
        textBox(
          f,
          { x, y, w: slot, h: LH },
          // A bar's total has the decimals its own parts have (4 + 4.835 is 8.835, 12.5 + 7 is 19.5), never the chart's.
          [{ text: formatNumber(t, totalDecimals[i]!, u.indian), bold: true }],
          { size: LABEL, color: p.ink, align: "center", maxLines: 1, trim: true }
        )
      );
      f.els.pop();
    });
  marks.push({
    kind: "line",
    x1: plot.x,
    y1: plot.y + plot.h,
    x2: plot.x + plot.w,
    y2: plot.y + plot.h,
    color: p.rule,
    width: 0.75,
  });
  catLabels(f, d.labels, R.x, slot, plot.y + plot.h + 6, () => false, marks);
  chart(
    f,
    { x: R.x, y: chartTop, w: R.w, h: R.y + R.h - chartTop },
    plot,
    {
      type: "bar",
      data: d.series.map((s, si) => ({ name: s.name, labels: d.labels, values: raw[si]! })),
      options: {
        ...baseOpts(f),
        catAxisLabelColor: hex(p.ink),
        barDir: "col",
        barGrouping: d.percent ? "percentStacked" : "stacked",
        barGapWidthPct: Math.round(gap),
        chartColors: colors.map(hex),
        valAxisHidden: true,
        valAxisMinVal: 0,
        ...(d.percent ? {} : { valAxisMaxVal: vMax }),
        valGridLine: { style: "none" },
        showValue: labels && u.same,
        dataLabelPosition: "ctr",
        dataLabelColor: hex(labelInk),
        dataLabelFormatCode: fmtCode(u.decimals),
        showLegend: true,
        legendPos: "t",
      },
    },
    marks
  );
  for (const el of own) f.add(el);
  for (const e of extras) f.add(e);
}

/* ── line ──────────────────────────────────────────────────────────── */

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

/** A value axis with round ticks around [min, max] (slides/model.ts niceScale). */
export function niceScale(min: number, max: number) {
  const span = max - min || Math.abs(max) || 1;
  const step = niceStep(span / 4);
  const lo = Math.floor((min - span * 0.08) / step) * step;
  const hi = Math.ceil((max + span * 0.08) / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  // As many decimals as the step has (2.5 keeps one; slides/model.ts rounded it to "3").
  const decimals = Math.min(2, (String(+step.toFixed(6)).split(".")[1] ?? "").length);
  return { lo, hi, step, ticks, decimals };
}

export function line(f: Frame, d: Of<"line">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const values = d.series.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
  const u = unitsOf(values);
  let top = exhibitHeader(f, R, d.title, unitLine(u, d.labels, values));
  const chartTop = top;
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const n = d.labels.length;
  const k = d.series.length;
  if (!n || !k) return;
  const focus = d.series.findIndex((s) => s.name === d.focus);
  const others = d.series.map((_, i) => i).filter((i) => i !== focus);
  const colors = d.series.map((_, i) =>
    focus < 0
      ? p.series[i]!
      : i === focus
        ? p.accent
        : mix(p.grey, p.ink, 0.25 - 0.25 * (others.indexOf(i) % 2))
  );
  if (k >= 2)
    top +=
      legend(
        f,
        R.x,
        top,
        R.w,
        d.series.map((s, i) => ({ label: s.name, color: colors[i]! })),
        marks
      ) + 6;
  const scaled = d.series.map((s) =>
    s.values.map((v) =>
      v ? v.value / (v.measure !== "pp" && !v.measure.percent ? u.scale : 1) : null
    )
  );
  const all = scaled.flat().filter((v): v is number => v !== null);
  const sc = niceScale(Math.min(...all), Math.max(...all));
  const tickText = (v: number) => tickOf(v, sc.decimals);
  const axisW = Math.max(...sc.ticks.map((t) => widthOf([{ text: tickText(t) }], LABEL))) + 6;
  const slotAll = (R.w - axisW) / n;
  const every = Math.max(
    1,
    Math.ceil(Math.max(...d.labels.map((l) => widthOf(plainRuns(l), LABEL))) / (slotAll - 4))
  );
  const shown = d.labels.map((l, i) => (i % every === 0 ? l : ""));
  const catH = LH + 6;
  const valuesOn = k === 1 && n <= SHAPE.line.valuesUpTo;
  const plot: Box = {
    x: R.x + axisW,
    y: top + (valuesOn ? LH + 4 : 4),
    w: R.w - axisW,
    h: R.y + R.h - catH - top - (valuesOn ? LH + 4 : 4),
  };
  const slot = plot.w / n;
  const yOf = (v: number) => plot.y + ((sc.hi - v) / (sc.hi - sc.lo)) * plot.h;
  const xOf = (i: number) => plot.x + (i + 0.5) * slot;
  for (const t of sc.ticks) {
    marks.push({
      kind: "line",
      x1: plot.x,
      y1: yOf(t),
      x2: plot.x + plot.w,
      y2: yOf(t),
      color: p.gridline,
      width: 0.5,
    });
    marks.push(
      mark(f, { x: R.x, y: yOf(t) - LH / 2, w: axisW - 6, h: LH }, [{ text: tickText(t) }], {
        color: p.inkMuted,
        align: "right",
      })
    );
  }
  shown.forEach((l, i) => {
    if (l)
      marks.push(
        mark(
          f,
          { x: xOf(i) - (slot * every) / 2, y: plot.y + plot.h + 6, w: slot * every, h: LH },
          plainRuns(l),
          { color: p.inkMuted }
        )
      );
  });
  const markers = n <= SHAPE.line.markersUpTo;
  d.series.forEach((s, si) => {
    const pts = scaled[si]!.map((v, i) => (v === null ? null : ([xOf(i), yOf(v)] as const)));
    let dPath = "";
    pts.forEach((pt, i) => {
      if (!pt) return;
      dPath += `${dPath && pts[i - 1] ? "L" : "M"}${pt[0].toFixed(2)},${pt[1].toFixed(2)} `;
    });
    marks.push({
      kind: "path",
      d: dPath.trim(),
      stroke: colors[si]!,
      strokeWidth: si === focus ? 2.5 : 2,
      fill: "none",
    });
    pts.forEach((pt, i) => {
      const v = s.values[i];
      if (!pt || !v) return;
      if (markers)
        marks.push({
          kind: "ellipse",
          box: { x: pt[0] - 3, y: pt[1] - 3, w: 6, h: 6 },
          fill: colors[si]!,
          stroke: p.paper,
          strokeWidth: 1,
          num: { key: v.key, check: v.check },
        });
      if (valuesOn)
        (u.same ? marks : own).push(
          mark(f, { x: pt[0] - 40, y: pt[1] - LH - 4, w: 80, h: LH }, [numRun(v, labelOf(v, u))], {
            color: p.ink,
          })
        );
    });
  });
  chart(
    f,
    { x: R.x, y: chartTop, w: R.w, h: R.y + R.h - chartTop },
    plot,
    {
      type: "line",
      data: d.series.map((s, si) => ({
        name: s.name,
        labels: d.labels,
        values: scaled[si]!.map((v) => v ?? 0),
      })),
      options: {
        ...baseOpts(f),
        chartColors: colors.map(hex),
        lineSize: 2,
        lineDataSymbol: markers ? "circle" : "none",
        lineDataSymbolSize: 6,
        valAxisMinVal: sc.lo,
        valAxisMaxVal: sc.hi,
        valAxisMajorUnit: sc.step,
        valAxisLabelFormatCode: fmtCode(sc.decimals),
        valAxisLabelFontSize: LABEL,
        valAxisLabelFontFace: p.font ?? DEFAULT_SLIDE_FONT,
        valAxisLabelColor: hex(p.inkMuted),
        valAxisLineShow: false,
        valGridLine: { color: hex(p.gridline), size: 0.5 },
        catAxisLabelFrequency: every,
        showValue: valuesOn && u.same,
        dataLabelPosition: "t",
        dataLabelFormatCode: fmtCode(u.decimals),
        showLegend: k >= 2,
        legendPos: "t",
      },
    },
    marks
  );
  for (const el of own) f.add(el);
}

/* ── donut ─────────────────────────────────────────────────────────── */

function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const pt = (r: number, a: number) =>
    `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${pt(r1, a0)} A${r1},${r1} 0 ${large} 1 ${pt(r1, a1)} L${pt(r0, a1)} A${r0},${r0} 0 ${large} 0 ${pt(r0, a0)} Z`;
}

/** The room between a doughnut's ring and its legend (pt), on the page and in the file (pptx-draw.ts chart). */
export const DONUT_LEGEND_GAP = 16;

export function donut(f: Frame, d: Of<"donut">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const u = unitsOf(d.parts.map((x) => x.value));
  const top = exhibitHeader(
    f,
    R,
    d.title,
    unitLine(
      u,
      [],
      d.parts.map((x) => x.value)
    )
  );
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const vals = d.parts.map((x) => x.value.value);
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  const percentParts = d.parts.every((x) => x.value.measure !== "pp" && x.value.measure.percent);
  const focus = d.parts.findIndex((x) => x.label === d.focus);
  const colors = d.parts.map((x, i) =>
    focus >= 0
      ? i === focus
        ? p.accent
        : mix(p.grey, p.paper, (i % 3) * 0.28)
      : AGGREGATE.test(x.label)
        ? p.series[p.series.length - 1]!
        : p.series[i % p.series.length]!
  );
  const H = R.y + R.h - top;
  const legendW = Math.min(R.w * 0.5, 200);
  const D = Math.min(H - 8, R.w - legendW - DONUT_LEGEND_GAP);
  if (D < 90) f.overflow("The donut has no room to draw");
  const cx = R.x + D / 2;
  const cy = top + H / 2;
  const r1 = D / 2;
  const r0 = r1 * 0.55;
  const ink = inkOnAll(colors);
  let a = -Math.PI / 2;
  const shareText = (v: number, part: Resolved) =>
    percentParts ? labelOf(part, u) : `${formatNumber((v / total) * 100, 0)}%`;
  d.parts.forEach((part, i) => {
    const sweep = (vals[i]! / total) * Math.PI * 2;
    marks.push({
      kind: "path",
      d: arc(cx, cy, r0, r1, a, a + sweep - 0.0001),
      fill: colors[i]!,
      stroke: p.paper,
      strokeWidth: 1,
      num: { key: part.value.key, check: part.value.check },
    });
    const mid = a + sweep / 2;
    const lr = (r0 + r1) / 2;
    (percentParts && !u.same ? own : marks).push(
      mark(
        f,
        { x: cx + lr * Math.cos(mid) - 24, y: cy + lr * Math.sin(mid) - LH / 2, w: 48, h: LH },
        [numRun(part.value, shareText(vals[i]!, part.value), i === focus)],
        { color: ink }
      )
    );
    a += sweep;
  });
  // The centre: the focus part's value, or the total of parts in levels.
  const centre = focus >= 0 ? d.parts[focus]! : null;
  const extras: DrawEl[] = [];
  const centreRuns = centre
    ? [numRun(centre.value, shareText(vals[focus]!, centre.value), true)]
    : percentParts
      ? null
      : [{ text: formatNumber(total / u.scale, u.decimals, u.indian), bold: true }];
  if (centreRuns) {
    extras.push(
      textBox(
        f,
        {
          x: cx - r0 + 4,
          y: cy - lineHeight(f.type.display) / 2 - (centre ? 6 : 0),
          w: 2 * r0 - 8,
          h: lineHeight(f.type.display),
        },
        centreRuns,
        {
          size: f.type.display,
          bold: true,
          color: p.ink,
          align: "center",
          maxLines: 1,
          trim: !centre,
          what: "Donut centre",
        }
      )
    );
    f.els.pop();
    if (centre) {
      extras.push(
        textBox(
          f,
          { x: cx - r0 + 4, y: cy + 6, w: 2 * r0 - 8, h: LH * 2 },
          plainRuns(centre.label),
          { size: LABEL, color: p.inkMuted, align: "center", maxLines: 2, trim: true }
        )
      );
      f.els.pop();
    }
  }
  // Legend at the right, in part order.
  const lx = R.x + D + DONUT_LEGEND_GAP;
  const rowH = LH * 2 + 4;
  let ly = cy - (d.parts.length * rowH) / 2;
  d.parts.forEach((part, i) => {
    marks.push({ kind: "rect", box: { x: lx, y: ly + 2, w: 8, h: 8 }, fill: colors[i]! });
    marks.push(
      mark(
        f,
        { x: lx + 12, y: ly, w: R.x + R.w - lx - 12, h: LH * 2 },
        plainRuns(part.label, i === focus),
        { color: p.ink, align: "left" }
      )
    );
    ly += rowH;
  });
  const plot: Box = { x: R.x, y: cy - r1, w: D, h: D };
  chart(
    f,
    { x: R.x, y: top, w: R.w, h: H },
    plot,
    {
      type: "doughnut",
      data: [
        {
          name: d.title,
          labels: d.parts.map((x) => x.label),
          values: vals.map((v) => (percentParts ? v : v / u.scale)),
        },
      ],
      options: {
        ...baseOpts(f),
        chartColors: colors.map(hex),
        holeSize: 55,
        firstSliceAng: 0,
        showValue: percentParts && u.same,
        showPercent: !percentParts,
        showLabel: false,
        dataLabelColor: hex(ink),
        dataLabelFormatCode: percentParts ? `${fmtCode(u.decimals)}` : "0%",
        showLegend: true,
        legendPos: "r",
        legendColor: hex(p.ink),
      },
    },
    marks
  );
  for (const el of own) f.add(el);
  for (const e of extras) f.add(e);
}

/* ── waterfall ─────────────────────────────────────────────────────── */

/** A waterfall's base series colour: pptxgenjs writes it as <a:noFill/>, so the series is drawn invisible. */
const WATERFALL_BASE = "transparent";

export function waterfall(f: Frame, d: Of<"waterfall">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const allVals = [d.start.value, ...d.steps.map((s) => s.value), ...(d.end ? [d.end.value] : [])];
  const u = unitsOf(allVals);
  const top = exhibitHeader(f, R, d.title, unitLine(u, [], allVals));
  const marks: DrawEl[] = [];
  const sc = (v: Resolved) => v.value / (v.measure !== "pp" && !v.measure.percent ? u.scale : 1);
  const bars: {
    label: string;
    base: number;
    value: number;
    kind: "total" | "up" | "down";
    v: Resolved;
  }[] = [];
  let level = sc(d.start.value);
  bars.push({ label: d.start.label, base: 0, value: level, kind: "total", v: d.start.value });
  for (const s of d.steps) {
    const v = Math.abs(sc(s.value));
    if (s.direction === "up") {
      bars.push({ label: s.label, base: level, value: v, kind: "up", v: s.value });
      level += v;
    } else {
      level -= v;
      bars.push({ label: s.label, base: level, value: v, kind: "down", v: s.value });
    }
  }
  if (d.end)
    bars.push({
      label: d.end.label,
      base: 0,
      value: sc(d.end.value),
      kind: "total",
      v: d.end.value,
    });
  const n = bars.length;
  const slot = R.w / n;
  const catH =
    catLabels(
      f,
      bars.map((b) => b.label),
      R.x,
      slot,
      0,
      () => false,
      [],
      true
    ) + 6;
  const plot: Box = { x: R.x, y: top + LH + 4, w: R.w, h: R.y + R.h - catH - top - LH - 4 };
  const vMax = Math.max(...bars.map((b) => b.base + b.value)) * 1.08 || 1;
  const yOf = (v: number) => plot.y + plot.h - (v / vMax) * plot.h;
  const gap = Math.min(300, Math.max(40, (slot / 56 - 1) * 100));
  const barW = slot / (1 + gap / 100);
  const fill = { total: p.titleInk, up: p.accent, down: p.grey };
  const extras: DrawEl[] = [];
  bars.forEach((b, i) => {
    const x = plot.x + i * slot + (slot - barW) / 2;
    const y = yOf(b.base + b.value);
    const h = yOf(b.base) - y;
    marks.push({
      kind: "rect",
      box: { x, y, w: barW, h },
      fill: fill[b.kind],
      num: { key: b.v.key, check: b.v.check },
    });
    const text =
      b.kind === "total"
        ? labelOf(b.v, u)
        : `${b.kind === "up" ? "+" : "−"}${formatNumber(b.value, u.decimals, u.indian)}`;
    extras.push(
      textBox(
        f,
        { x: x + barW / 2 - 40, y: y - LH - 1, w: 80, h: LH },
        [numRun(b.v, text, b.kind === "total")],
        { size: LABEL, color: p.ink, align: "center", maxLines: 1, what: "A waterfall label" }
      )
    );
    f.els.pop();
    if (i < n - 1) {
      const next = bars[i + 1]!;
      const lvl = b.kind === "down" ? b.base : b.base + b.value;
      const nextLvl =
        next.kind === "total"
          ? next.value
          : next.kind === "up"
            ? next.base
            : next.base + next.value;
      if (Math.abs(lvl - nextLvl) < 1e-9 || next.kind !== "total")
        extras.push({
          kind: "line",
          x1: x + barW,
          y1: yOf(lvl),
          x2: x + slot,
          y2: yOf(lvl),
          color: p.inkFaint,
          width: 0.75,
          dash: true,
        });
    }
  });
  if (d.end) {
    const want = sc(d.end.value);
    if (Math.abs(level - want) > Math.abs(want) * SHAPE.waterfall.tolerance)
      f.note(
        `The steps add to ${formatNumber(level, u.decimals, u.indian)}, not ${labelOf(d.end.value, u)}.`
      );
  }
  marks.push({
    kind: "line",
    x1: plot.x,
    y1: plot.y + plot.h,
    x2: plot.x + plot.w,
    y2: plot.y + plot.h,
    color: p.rule,
    width: 0.75,
  });
  catLabels(
    f,
    bars.map((b) => b.label),
    R.x,
    slot,
    plot.y + plot.h + 6,
    () => false,
    marks
  );
  const labels = bars.map((b) => b.label);
  chart(
    f,
    { x: R.x, y: top, w: R.w, h: R.y + R.h - top },
    plot,
    {
      type: "bar",
      data: [
        { name: "Base", labels, values: bars.map((b) => (b.kind === "total" ? 0 : b.base)) },
        { name: "Total", labels, values: bars.map((b) => (b.kind === "total" ? b.value : 0)) },
        { name: "Increase", labels, values: bars.map((b) => (b.kind === "up" ? b.value : 0)) },
        { name: "Decrease", labels, values: bars.map((b) => (b.kind === "down" ? b.value : 0)) },
      ],
      options: {
        ...baseOpts(f),
        catAxisLabelColor: hex(p.ink),
        barDir: "col",
        barGrouping: "stacked",
        barGapWidthPct: Math.round(gap),
        // The base series has no fill at all ("transparent" is pptxgenjs's word for <a:noFill/>): painted in the page
        // colour it showed on a patterned ground, or once a reader restyled the chart.
        chartColors: [WATERFALL_BASE, hex(fill.total), hex(fill.up), hex(fill.down)],
        valAxisHidden: true,
        valAxisMinVal: 0,
        valAxisMaxVal: vMax,
        valGridLine: { style: "none" },
        showValue: false,
        showLegend: false,
      },
    },
    marks
  );
  for (const e of extras) f.add(e);
}

/* ── scatter ───────────────────────────────────────────────────────── */

export function scatter(f: Frame, d: Of<"scatter">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const marks: DrawEl[] = [];
  const ux = unitsOf(d.items.map((i) => i.x));
  const uy = unitsOf(d.items.map((i) => i.y));
  const xs = d.items.map(
    (i) => i.x.value / (i.x.measure !== "pp" && !i.x.measure.percent ? ux.scale : 1)
  );
  const ys = d.items.map(
    (i) => i.y.value / (i.y.measure !== "pp" && !i.y.measure.percent ? uy.scale : 1)
  );
  const sx = niceScale(Math.min(...xs), Math.max(...xs));
  const sy = niceScale(Math.min(...ys), Math.max(...ys));
  // The unit once: a title that already says it in brackets ("Pack cost (USD/kWh)") is left as it is.
  const titled = (t: string, unit: string) =>
    /\(.+\)/.test(t) ? t : [t, unit].filter(Boolean).join(", ");
  const yTitle = titled(d.yTitle, uy.unit);
  const xTitle = titled(d.xTitle, ux.unit);
  // Axis titles are text boxes of their own (the .pptx draws them too), never rotated.
  const titles: DrawEl[] = [
    mark(
      f,
      { x: R.x, y: top, w: R.w, h: LH },
      plainRuns(yTitle, true),
      { color: p.inkMuted, align: "left" },
      "Axis title"
    ),
  ];
  const axisW =
    Math.max(...sy.ticks.map((t) => widthOf([{ text: tickOf(t, sy.decimals) }], LABEL))) + 6;
  const plot: Box = {
    x: R.x + axisW,
    y: top + LH + 8,
    w: R.w - axisW - 70,
    h: R.y + R.h - top - LH - 8 - 2 * LH - 10,
  };
  const X = (v: number) => plot.x + ((v - sx.lo) / (sx.hi - sx.lo)) * plot.w;
  const Y = (v: number) => plot.y + ((sy.hi - v) / (sy.hi - sy.lo)) * plot.h;
  for (const t of sy.ticks) {
    marks.push({
      kind: "line",
      x1: plot.x,
      y1: Y(t),
      x2: plot.x + plot.w,
      y2: Y(t),
      color: p.gridline,
      width: 0.5,
    });
    marks.push(
      mark(
        f,
        { x: R.x, y: Y(t) - LH / 2, w: axisW - 6, h: LH },
        [{ text: tickOf(t, sy.decimals) }],
        { color: p.inkMuted, align: "right" }
      )
    );
  }
  for (const t of sx.ticks)
    marks.push(
      mark(
        f,
        { x: X(t) - 30, y: plot.y + plot.h + 4, w: 60, h: LH },
        [{ text: tickOf(t, sx.decimals) }],
        { color: p.inkMuted }
      )
    );
  marks.push({
    kind: "line",
    x1: plot.x,
    y1: plot.y + plot.h,
    x2: plot.x + plot.w,
    y2: plot.y + plot.h,
    color: p.rule,
    width: 0.75,
  });
  titles.push(
    mark(
      f,
      { x: plot.x, y: plot.y + plot.h + LH + 8, w: plot.w, h: LH },
      plainRuns(xTitle, true),
      { color: p.inkMuted },
      "Axis title"
    )
  );
  const focus = d.items.findIndex((i) => i.label === d.focus);
  const sizes = d.items.map((i) => i.size?.value ?? null);
  const bubbles = sizes.some((s) => s !== null);
  // The native chart's series: every point but the focus, then the focus alone (null: not one point's own series).
  const pointSeries: (number | null)[] = focus >= 0 ? [null, focus] : [null];
  const inSeries = (i: number, only: number | null) => (only === null ? i !== focus : i === only);
  const maxSize = Math.max(0, ...sizes.map((s) => s ?? 0)) || 1;
  d.items.forEach((it, i) => {
    const r = sizes[i] !== null ? 4 + 12 * Math.sqrt(sizes[i]! / maxSize) : 5;
    const color = focus < 0 ? p.series[0]! : i === focus ? p.accent : p.grey;
    const cx = X(xs[i]!);
    const cy = Y(ys[i]!);
    marks.push({
      kind: "ellipse",
      box: { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r },
      fill: color,
      stroke: p.paper,
      strokeWidth: 1,
      num: { key: it.y.key, check: it.y.check || it.x.check },
    });
    marks.push(
      mark(
        f,
        { x: cx + r + 3, y: cy - LH / 2, w: 90, h: LH },
        plainRuns(it.label, i === focus),
        { color: p.ink, align: "left" },
        "A point label"
      )
    );
  });
  chart(
    f,
    { x: R.x, y: top, w: R.w, h: R.y + R.h - top },
    plot,
    {
      type: bubbles ? "bubble" : "scatter",
      // The focus point is a series of its own, so the native chart draws it in the accent as the page does.
      data: [
        { name: xTitle, values: xs },
        ...pointSeries.map((only) => ({
          name: only === null ? yTitle : d.items[only]!.label,
          labels: d.items.map((it, i) => (inSeries(i, only) ? it.label : "")),
          values: ys.map((y, i) => (inSeries(i, only) ? y : null)) as number[],
          ...(bubbles ? { sizes: sizes.map((s, i) => (inSeries(i, only) ? (s ?? 0) : 0)) } : {}),
        })),
      ],
      options: {
        ...baseOpts(f),
        chartColors: pointSeries.map((only) =>
          hex(only !== null ? p.accent : focus < 0 ? p.series[0]! : p.grey)
        ),
        lineSize: 0,
        lineDataSymbol: "circle",
        lineDataSymbolSize: 9,
        valAxisMinVal: sy.lo,
        valAxisMaxVal: sy.hi,
        valAxisMajorUnit: sy.step,
        catAxisMinVal: sx.lo,
        catAxisMaxVal: sx.hi,
        catAxisMajorUnit: sx.step,
        valAxisLabelFontSize: LABEL,
        valAxisLabelColor: hex(p.inkMuted),
        valGridLine: { color: hex(p.gridline), size: 0.5 },
        showLabel: true,
        dataLabelFormatScatter: "custom",
        dataLabelPosition: "r",
        catGridLine: { style: "none" },
        showLegend: false,
      },
    },
    marks
  );
  for (const t of titles) f.add(t);
}

/* ── area and combo: shared pieces ───────────────────────────────────── */

type Scale = { lo: number; hi: number; step: number; ticks: number[]; decimals: number };

/** A scale's ticks from `lo`, `n` steps of `step`. */
function stepped(lo: number, step: number, n: number): Scale {
  const ticks = Array.from({ length: n + 1 }, (_, i) => Math.round((lo + i * step) * 1e6) / 1e6);
  const decimals = Math.min(2, (String(+step.toFixed(6)).split(".")[1] ?? "").length);
  return { lo, hi: lo + n * step, step, ticks, decimals };
}

/** A value axis from zero to round ticks at or above `max`, in about four steps. */
function zeroScale(max: number): Scale {
  const step = niceStep((max || 1) / 4);
  return stepped(0, step, Math.max(1, Math.ceil(max / step - 1e-9)));
}

/**
 * A value axis over [min, max] in exactly `n` round steps, so its ticks sit on another axis's gridlines: from zero when
 * nothing is below it, else from a round step below the least value. No values give the axis 0 to 1.
 */
function pairedScale(values: readonly number[], n: number): Scale {
  const lo0 = Math.min(0, ...values);
  const hi0 = values.length ? Math.max(...values) : 1;
  let step = niceStep((hi0 - lo0 || Math.abs(hi0) || 1) / n);
  // A step rounded down at the bottom can leave the top short: the next round step, until n of them reach the top.
  for (;;) {
    const lo = Math.floor(lo0 / step) * step;
    if (lo + n * step >= hi0 - 1e-9) return stepped(lo, step, n);
    step = niceStep(step * 1.01);
  }
}

/** A value at its chart's scale (USD 4.2 billion is 4.2 under "USD billion"); a share or a point gap as it is. */
const scaledBy = (u: Units) => (v: Resolved | null) =>
  v ? v.value / (v.measure !== "pp" && !v.measure.percent ? u.scale : 1) : null;

/** Value ticks beside the plot, at the side `align` says, with a gridline across for each when `grid`. */
function valueTicks(
  f: Frame,
  plot: Box,
  sc: { lo: number; hi: number; ticks: number[]; decimals: number },
  x: number,
  w: number,
  align: "left" | "right",
  grid: boolean,
  into: DrawEl[]
) {
  const LH = lineHeight(f.type.label);
  const yOf = (v: number) => plot.y + ((sc.hi - v) / (sc.hi - sc.lo)) * plot.h;
  for (const t of sc.ticks) {
    if (grid)
      into.push({
        kind: "line",
        x1: plot.x,
        y1: yOf(t),
        x2: plot.x + plot.w,
        y2: yOf(t),
        color: f.p.gridline,
        width: 0.5,
      });
    into.push(
      mark(f, { x, y: yOf(t) - LH / 2, w, h: LH }, [{ text: tickOf(t, sc.decimals) }], {
        color: f.p.inkMuted,
        align,
      })
    );
  }
}

const tickWidth = (f: Frame, sc: { ticks: number[]; decimals: number }) =>
  Math.max(...sc.ticks.map((t) => widthOf([{ text: tickOf(t, sc.decimals) }], f.type.label))) + 6;

/** Category labels under points at their slots' middles, every `every`th when they would crowd. */
function slotLabels(f: Frame, labels: string[], plot: Box, into: DrawEl[]) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const slot = plot.w / labels.length;
  const every = Math.max(
    1,
    Math.ceil(Math.max(...labels.map((l) => widthOf(plainRuns(l), LABEL))) / (slot - 4))
  );
  labels.forEach((l, i) => {
    if (i % every === 0)
      into.push(
        mark(
          f,
          {
            x: plot.x + (i + 0.5) * slot - (slot * every) / 2,
            y: plot.y + plot.h + 6,
            w: slot * every,
            h: LH,
          },
          plainRuns(l),
          { color: f.p.inkMuted }
        )
      );
  });
  return every;
}

const baseline = (f: Frame, plot: Box): DrawEl => ({
  kind: "line",
  x1: plot.x,
  y1: plot.y + plot.h,
  x2: plot.x + plot.w,
  y2: plot.y + plot.h,
  color: f.p.rule,
  width: 0.75,
});

/* ── area (stacked) ─────────────────────────────────────────────────── */

/**
 * Parts of a total over many periods, stacked as areas from zero: each period a point at its slot's middle (as
 * PowerPoint puts an area chart's points), the value axis on the left, and each part's last value printed in its band.
 */
export function area(f: Frame, d: Of<"area">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const values = d.series.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
  const u = unitsOf(values);
  let top = exhibitHeader(f, R, d.title, unitLine(u, d.labels, values));
  const chartTop = top;
  const marks: DrawEl[] = [];
  const own: TextEl[] = [];
  const n = d.labels.length;
  const k = d.series.length;
  if (!n || !k) return;
  const focus = d.series.findIndex((s) => s.name === d.focus);
  const colors = d.series.map((_, i) =>
    focus < 0
      ? p.series[i % p.series.length]!
      : i === focus
        ? p.accent
        : mix(p.grey, p.paper, (i % 3) * 0.25)
  );
  top +=
    legend(
      f,
      R.x,
      top,
      R.w,
      d.series.map((s, i) => ({ label: s.name, color: colors[i]! })),
      marks
    ) + 6;
  const raw = d.series.map((s) => s.values.map((v) => scaledBy(u)(v) ?? 0));
  const totals = d.labels.map((_, i) => raw.reduce((a, s) => a + (s[i] ?? 0), 0));
  const sc = zeroScale(Math.max(...totals));
  const axisW = tickWidth(f, sc);
  const plot: Box = { x: R.x + axisW, y: top + 4, w: R.w - axisW, h: R.y + R.h - LH - 6 - top - 4 };
  const slot = plot.w / n;
  const xOf = (i: number) => plot.x + (i + 0.5) * slot;
  const yOf = (v: number) => plot.y + ((sc.hi - v) / sc.hi) * plot.h;
  valueTicks(f, plot, sc, R.x, axisW - 6, "right", true, marks);
  // Each band from the parts below it to its own top, point by point.
  const below = d.labels.map(() => 0);
  const labelInk = inkOnAll(colors);
  d.series.forEach((s, si) => {
    const lower = [...below];
    raw[si]!.forEach((v, i) => (below[i]! += v));
    const upper = [...below];
    const pts = [
      ...upper.map((v, i) => `${xOf(i).toFixed(2)},${yOf(v).toFixed(2)}`),
      ...lower.map((v, i) => `${xOf(i).toFixed(2)},${yOf(v).toFixed(2)}`).reverse(),
    ];
    marks.push({
      kind: "path",
      d: `M${pts.join(" L")} Z`,
      fill: colors[si]!,
      stroke: p.paper,
      strokeWidth: 0.75,
    });
    // The part's last value, in its band at the last period, when the band has room for it.
    const last = s.values[n - 1];
    const h = yOf(lower[n - 1]!) - yOf(upper[n - 1]!);
    if (last && h >= LH + 1) {
      const w = widthOf([{ text: labelOf(last, u) }], LABEL) + 4;
      own.push(
        mark(
          f,
          {
            x: xOf(n - 1) - w - 4,
            y: (yOf(lower[n - 1]!) + yOf(upper[n - 1]!)) / 2 - LH / 2,
            w,
            h: LH,
          },
          [numRun(last, labelOf(last, u))],
          { color: labelInk, align: "right" }
        )
      );
    }
  });
  marks.push(baseline(f, plot));
  const every = slotLabels(f, d.labels, plot, marks);
  chart(
    f,
    { x: R.x, y: chartTop, w: R.w, h: R.y + R.h - chartTop },
    plot,
    {
      type: "area",
      data: d.series.map((s, si) => ({ name: s.name, labels: d.labels, values: raw[si]! })),
      options: {
        ...baseOpts(f),
        barGrouping: "stacked",
        chartColors: colors.map(hex),
        valAxisMinVal: 0,
        valAxisMaxVal: sc.hi,
        valAxisMajorUnit: sc.step,
        valAxisLabelFormatCode: fmtCode(sc.decimals),
        valAxisLabelFontSize: LABEL,
        valAxisLabelFontFace: p.font ?? DEFAULT_SLIDE_FONT,
        valAxisLabelColor: hex(p.inkMuted),
        valAxisLineShow: false,
        valGridLine: { color: hex(p.gridline), size: 0.5 },
        catAxisLabelFrequency: every,
        showValue: false,
        showLegend: true,
        legendPos: "t",
      },
    },
    marks
  );
  for (const el of own) f.add(el);
}

/* ── combo: columns and a line on a second axis ─────────────────────── */

/**
 * Two measures of the same periods: the columns (one or two series, side by side) against the left axis from zero, the
 * line against the right axis. Each axis carries its own unit over its ticks, and both axes have as many steps, so one
 * set of gridlines serves both. The line's axis starts at zero too when its values are all at or above it.
 */
export function combo(f: Frame, d: Of<"combo">, R: Box, _region: RegionId) {
  const LABEL = f.type.label;
  const LH = lineHeight(LABEL);
  const p = f.p;
  const barValues = d.bars.flatMap((s) => s.values).filter((v): v is Resolved => !!v);
  const lineValues = d.line.values.filter((v): v is Resolved => !!v);
  const ub = unitsOf(barValues);
  const ul = unitsOf(lineValues);
  let top = exhibitHeader(
    f,
    R,
    d.title,
    unitLine({ ...ub, unit: "" }, d.labels, [...barValues, ...lineValues])
  );
  const chartTop = top;
  const marks: DrawEl[] = [];
  const n = d.labels.length;
  const kb = d.bars.length;
  if (!n || !kb) return;
  // The line is the lead (the accent); the columns are its context, in greys.
  const barColors = d.bars.map((_, i) => mix(p.grey, p.paper, i * 0.35));
  const lineColor = p.accent;
  top +=
    legend(
      f,
      R.x,
      top,
      R.w,
      [
        ...d.bars.map((s, i) => ({ label: s.name, color: barColors[i]! })),
        { label: d.line.name, color: lineColor },
      ],
      marks
    ) + 6;
  const bars = d.bars.map((s) => s.values.map((v) => scaledBy(ub)(v) ?? 0));
  const line = d.line.values.map(scaledBy(ul));
  const lineAll = line.filter((v): v is number => v !== null);
  const left = zeroScale(Math.max(0, ...bars.flat()));
  // The line's axis has as many steps as the columns', so its ticks sit on the same gridlines.
  const right = pairedScale(lineAll, left.ticks.length - 1);
  // Each axis's unit over its ticks, so a reader knows which axis the line reads against.
  const unitH = LH + 2;
  const leftW = Math.max(tickWidth(f, left), widthOf(plainRuns(ub.unit), LABEL) + 2);
  const rightW = Math.max(tickWidth(f, right), widthOf(plainRuns(ul.unit), LABEL) + 2);
  const titles: TextEl[] = [
    mark(
      f,
      { x: R.x, y: top, w: leftW + 40, h: LH },
      plainRuns(ub.unit, true),
      {
        color: p.inkMuted,
        align: "left",
      },
      "Axis title"
    ),
    mark(
      f,
      { x: R.x + R.w - rightW - 40, y: top, w: rightW + 40, h: LH },
      plainRuns(ul.unit, true),
      {
        color: p.inkMuted,
        align: "right",
      },
      "Axis title"
    ),
  ];
  const plot: Box = {
    x: R.x + leftW,
    y: top + unitH + 4,
    w: R.w - leftW - rightW,
    h: R.y + R.h - LH - 6 - top - unitH - 4,
  };
  valueTicks(f, plot, left, R.x, leftW - 6, "right", true, marks);
  valueTicks(f, plot, right, plot.x + plot.w + 6, rightW - 6, "left", false, marks);
  const slot = plot.w / n;
  const gap = Math.min(300, Math.max(40, (slot / (40 * kb) - 1) * 100));
  // PowerPoint's gap is a share of one bar: a slot holds the group's bars and one gap.
  const barW = slot / (kb + gap / 100);
  const groupW = barW * kb;
  const yL = (v: number) => plot.y + ((left.hi - v) / left.hi) * plot.h;
  const yR = (v: number) => plot.y + ((right.hi - v) / (right.hi - right.lo)) * plot.h;
  d.bars.forEach((s, si) =>
    s.values.forEach((v, i) => {
      if (!v) return;
      const val = bars[si]![i]!;
      const h = Math.max(MIN_BAR, plot.y + plot.h - yL(val));
      marks.push({
        kind: "rect",
        box: {
          x: plot.x + i * slot + (slot - groupW) / 2 + si * barW,
          y: plot.y + plot.h - h,
          w: barW,
          h,
        },
        fill: barColors[si]!,
        num: { key: v.key, check: v.check },
      });
    })
  );
  const pts = line.map((v, i) =>
    v === null ? null : ([plot.x + (i + 0.5) * slot, yR(v)] as const)
  );
  let path = "";
  pts.forEach((pt, i) => {
    if (pt) path += `${path && pts[i - 1] ? "L" : "M"}${pt[0].toFixed(2)},${pt[1].toFixed(2)} `;
  });
  marks.push({ kind: "path", d: path.trim(), stroke: lineColor, strokeWidth: 2.5, fill: "none" });
  pts.forEach((pt, i) => {
    const v = d.line.values[i];
    if (!pt || !v) return;
    marks.push({
      kind: "ellipse",
      box: { x: pt[0] - 3, y: pt[1] - 3, w: 6, h: 6 },
      fill: lineColor,
      stroke: p.paper,
      strokeWidth: 1,
      num: { key: v.key, check: v.check },
    });
  });
  marks.push(baseline(f, plot));
  const every = slotLabels(f, d.labels, plot, marks);
  const axis = (sc: { lo: number; hi: number; step: number; decimals: number }) => ({
    valAxisMinVal: sc.lo,
    valAxisMaxVal: sc.hi,
    valAxisMajorUnit: sc.step,
    valAxisLabelFormatCode: fmtCode(sc.decimals),
    valAxisLabelFontSize: LABEL,
    valAxisLabelFontFace: p.font ?? DEFAULT_SLIDE_FONT,
    valAxisLabelColor: hex(p.inkMuted),
    valAxisLineShow: false,
  });
  const barData = d.bars.map((s, si) => ({ name: s.name, labels: d.labels, values: bars[si]! }));
  // A missing point is a gap in the line, as on the page (the workbook's cell is empty).
  const lineData = [{ name: d.line.name, labels: d.labels, values: line as number[] }];
  chart(
    f,
    { x: R.x, y: chartTop, w: R.w, h: R.y + R.h - chartTop },
    plot,
    {
      type: "bar",
      data: [...barData, ...lineData],
      options: {
        ...baseOpts(f),
        catAxisLabelFrequency: every,
        showLegend: true,
        legendPos: "t",
        displayBlanksAs: "gap",
        valAxes: [
          { ...axis(left), valGridLine: { color: hex(p.gridline), size: 0.5 } },
          { ...axis(right), valGridLine: { style: "none" } },
        ],
        catAxes: [{ catAxisLabelFrequency: every }, { catAxisHidden: true }],
      },
      groups: [
        {
          type: "bar",
          data: barData,
          options: {
            barDir: "col",
            barGrouping: "clustered",
            barGapWidthPct: Math.round(gap),
            chartColors: barColors.map(hex),
            showValue: false,
          },
        },
        {
          type: "line",
          data: lineData,
          options: {
            secondaryValAxis: true,
            secondaryCatAxis: true,
            chartColors: [hex(lineColor)],
            lineSize: 2.5,
            lineDataSymbol: "circle",
            lineDataSymbolSize: 6,
            showValue: false,
          },
        },
      ],
    },
    marks
  );
  for (const el of titles) f.add(el);
}

/** Checked in tests: a label colour reads on every fill it sits on. */
export const readableOn = (ink: Color, fills: readonly Color[]) =>
  Math.min(...fills.map((c) => contrast(ink, c)));
