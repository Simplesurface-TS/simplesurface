/**
 * The non-chart blocks (DESIGN-LIBRARY §4.2): table, kpi_tiles, points, two_sided, timeline,
 * flow, matrix_2x2, profile. Native shapes and text boxes in the .pptx (editable), the same
 * geometry on screen. Every text is measured; what does not fit is reported (V6). Pure.
 */

import { inkOn, mix, type Color, type TableCellEl, type TextRun } from "./elements.js";
import {
  type Frame,
  exhibitHeader,
  linesFor,
  numRun,
  plainRuns,
  rect,
  textBox,
  widthOf,
  wordLimit,
  type RunData,
} from "./frame.js";
import { TYPE, lineHeight, type Box, type RegionId } from "./geometry.js";
import { SHAPE } from "./library.js";
import { wrapRuns, type RunIn } from "./metrics.js";
import { aloneText, type Resolved } from "./numbers.js";
import { sameMeasure } from "../report-numbers/index.js";
import { cellText, unitsOf, type Units } from "./charts.js";
import type { BlockData, CellData } from "./resolve.js";

type Of<T extends BlockData["type"]> = Extract<BlockData, { type: T }>;

const LABEL = TYPE.label;
const LH = lineHeight(LABEL);
const BODY = TYPE.body;

/** A value with its direction: "+5.8%" / "−1.2 pp" (the words carry no sign for a worked-out figure). */
function signed(v: Resolved): string {
  if (v.kind !== "calc") return v.text;
  return `${v.value < 0 ? "−" : "+"}${v.text}`;
}

/* ── table ─────────────────────────────────────────────────────────── */

function toTextRuns(runs: RunIn<RunData>[]): TextRun[] {
  return runs.map((r) => ({
    text: r.keep ? r.text.replace(/ /g, " ") : r.text,
    bold: !!r.bold,
    ...(r.data?.color ? { color: r.data.color } : {}),
    ...(r.data?.num ? { num: r.data.num } : {}),
  }));
}

export function table(f: Frame, d: Of<"table">, R: Box, region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const ncols = d.columns.length;
  const total = ncols + 1;
  const cap = SHAPE.table.columns[region];
  if (total > cap) f.overflow(`The table has ${total} columns; this space holds ${cap}`);
  const dense = d.rows.length > 6 || total > 4;
  const size = dense ? LABEL : BODY;
  const lh = lineHeight(size);
  const pad = 5;
  const padV = 4;
  // A column whose cells are all numbers of one measure takes its unit into the header, and each cell prints its value
  // as its source writes it (never padded or rounded to its neighbours). A column holding a range ("3¾–4%") prints
  // every cell as written, unit and all.
  const colUnits: (Units | null)[] = d.columns.map((_, ci) => {
    const cells = d.rows.map((r) => r.cells[ci]);
    if (!cells.every((c): c is Extract<CellData, { kind: "num" }> => c?.kind === "num"))
      return null;
    if (cells.some((c) => c.value.range)) return null;
    // Only a column of one measure is rescaled: each cell in the header's currency, unit and per cent, and, under a scale
    // word, with a scale of its own. Else every cell prints as written (staging 10 Nov: "₹52,568 crore" printed 525.68
    // under "USD billion"; "₹1,000+" read without its crore printed 0.0001 under "INR crore").
    const vals = cells.map((c) => c.value);
    if (!vals.length) return null;
    const m0 = vals[0]!.measure;
    if (
      vals.some((v) =>
        v.measure === "pp" || m0 === "pp" ? v.measure !== m0 : !sameMeasure(m0, v.measure)
      )
    )
      return null;
    const u = unitsOf(vals);
    if (u.scale !== 1 && vals.some((v) => v.measure !== "pp" && !v.measure.scale)) return null;
    return u.unit ? u : null;
  });
  const heads = d.columns.map((c, ci) => (colUnits[ci] ? `${c} (${colUnits[ci]!.unit})` : c));
  const numeric = d.columns.map((_, ci) => d.rows.every((r) => r.cells[ci]?.kind === "num"));
  const cellRuns = (c: CellData | undefined, ci: number, bold: boolean): RunIn<RunData>[] => {
    if (!c) return [{ text: "" }];
    switch (c.kind) {
      case "num":
        return [
          numRun(c.value, colUnits[ci] ? cellText(c.value, colUnits[ci]!) : c.value.text, bold),
        ];
      case "text":
        return f.runs(c.text, bold);
      case "rating":
        return [{ text: c.rating, bold: true }];
      case "trend":
        return [{ text: c.trend === "up" ? "▲" : c.trend === "down" ? "▼" : "→", bold }];
    }
  };
  // Widths: the label column by its longest label (a quarter to two fifths), the rest shared.
  const labelNat = Math.max(
    ...d.rows.map((r) => widthOf(plainRuns(r.label, true), size)),
    widthOf(plainRuns(d.labelHeader, true), LABEL)
  );
  const labelW = Math.min(R.w * 0.4, Math.max(R.w * (ncols >= 4 ? 0.22 : 0.3), labelNat + 2 * pad));
  const rest = (R.w - labelW) / Math.max(1, ncols);
  const cols = [labelW, ...d.columns.map(() => rest)];
  const cell = (
    runs: RunIn<RunData>[],
    w: number,
    sz: number,
    color: Color,
    align: TableCellEl["align"],
    fill?: Color
  ): TableCellEl & { n: number } => {
    const lines = wrapRuns(runs, w - 2 * pad, sz);
    return {
      runs: toTextRuns(runs),
      lines: lines.map((l) => ({ runs: toTextRuns(l.runs), width: l.width })),
      size: sz,
      color,
      align,
      ...(fill ? { fill } : {}),
      n: lines.length,
    };
  };
  const headCells = [
    cell(plainRuns(d.labelHeader, true), cols[0]!, LABEL, p.tableHeadInk, "left"),
    ...heads.map((h, ci) =>
      cell(plainRuns(h, true), cols[ci + 1]!, LABEL, p.tableHeadInk, numeric[ci] ? "right" : "left")
    ),
  ];
  const headLines = Math.max(...headCells.map((c) => c.n));
  if (headLines > 2) f.overflow("A column header runs past two lines");
  const rows: { h: number; cells: TableCellEl[]; rule: { color: Color; width: number } }[] = [
    {
      h: Math.min(headLines, 2) * LH + 2 * padV + 2,
      cells: headCells.map(strip),
      rule: { color: p.tableHeadRule, width: 1.25 },
    },
  ];
  d.rows.forEach((r) => {
    const focus = r.label === d.focusRow;
    const fill = focus ? p.tint : undefined;
    const cells = [
      cell(plainRuns(r.label, focus), cols[0]!, size, p.ink, "left", fill),
      ...r.cells.map((c, ci) => {
        if (c.kind === "rating") {
          const rt = p.rating[c.rating];
          return cell(cellRuns(c, ci, true), cols[ci + 1]!, size, rt.fg, "center", rt.bg);
        }
        const align = c.kind === "num" ? "right" : c.kind === "trend" ? "center" : "left";
        return cell(
          cellRuns(c, ci, focus),
          cols[ci + 1]!,
          size,
          c.kind === "trend" ? p.inkMuted : p.ink,
          align,
          fill
        );
      }),
    ];
    const n = Math.max(...cells.map((c) => c.n));
    if (n > 2) f.overflow(`Row "${r.label}" runs past two lines`);
    rows.push({
      h: Math.min(n, 2) * lh + 2 * padV,
      cells: cells.map(strip),
      rule: { color: p.tableRule, width: 0.5 },
    });
  });
  const h = rows.reduce((a, r) => a + r.h, 0);
  if (h > R.y + R.h - top + 0.5)
    f.overflow(`The table is taller than its space (${d.rows.length} rows)`);
  f.add({ kind: "table", box: { x: R.x, y: top, w: R.w, h }, cols, rows, pad });
}

function strip(c: TableCellEl & { n: number }): TableCellEl {
  const { n: _n, ...rest } = c;
  return rest;
}

/* ── kpi_tiles ─────────────────────────────────────────────────────── */

export function kpiTiles(f: Frame, d: Of<"kpi_tiles">, R: Box, region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const n = d.tiles.length;
  if (!n) return;
  const gap = 12;
  const pad = 12;
  // A row of up to 4 (3 from 5 tiles on). A long figure ("USD 106.08 billion") that cannot fit its
  // tile at the smallest KPI size wraps the tiles two to a row instead.
  const first = region === "one_third" ? 1 : region === "half" ? Math.min(n, 2) : n <= 4 ? n : 3;
  const widest = Math.max(
    ...d.tiles.map((t) =>
      widthOf(
        [
          {
            text: t.value.check && f.marks ? `${aloneText(t.value)}*` : aloneText(t.value),
            bold: true,
          },
        ],
        TYPE.kpiSteps[TYPE.kpiSteps.length - 1]!
      )
    )
  );
  const cols =
    [first, Math.min(first, 2)].find((c) => (R.w - (c - 1) * gap) / c - 2 * pad >= widest) ?? first;
  const rows = Math.ceil(n / cols);
  const tileW = (R.w - (cols - 1) * gap) / cols;
  const availH = R.y + R.h - top;
  const tileH = Math.min(region === "one_third" ? 88 : 104, (availH - (rows - 1) * gap) / rows);
  d.tiles.forEach((t, i) => {
    const box = {
      x: R.x + (i % cols) * (tileW + gap),
      y: top + Math.floor(i / cols) * (tileH + gap),
      w: tileW,
      h: tileH,
    };
    wordLimit(f, `Tile ${i + 1} label`, t.label, cols >= 4 ? 6 : 12);
    const labelRuns = plainRuns(t.label);
    const labelLines = linesFor(labelRuns, tileW - 2 * pad, LABEL);
    if (labelLines > 2) f.overflow(`Tile ${i + 1}'s label runs past two lines`);
    const deltaH = t.delta ? LH + 4 : 0;
    const valueText = t.value.check && f.marks ? `${aloneText(t.value)}*` : aloneText(t.value);
    // The value steps down (28, 24, 20) until it fits the tile's width and height; nothing else shrinks.
    const size = TYPE.kpiSteps.find(
      (s) =>
        widthOf([{ text: valueText, bold: true }], s) <= tileW - 2 * pad &&
        3 + 9 + lineHeight(s) + 3 + Math.min(labelLines, 2) * LH + deltaH + 8 <= tileH + 0.5
    );
    if (size === undefined)
      f.overflow(
        `Tile ${i + 1}'s value (${valueText}) does not fit a tile ${cols} to a row: use fewer tiles or the full width`
      );
    const vs = size ?? TYPE.kpiSteps[TYPE.kpiSteps.length - 1]!;
    rect(f, box, p.paper, { stroke: p.rule, strokeWidth: 0.75 });
    rect(f, { x: box.x, y: box.y, w: box.w, h: 3 }, p.accent);
    let y = box.y + 3 + 9;
    textBox(
      f,
      { x: box.x + pad, y, w: tileW - 2 * pad, h: lineHeight(vs) },
      [numRun(t.value, aloneText(t.value), true)],
      {
        size: vs,
        bold: true,
        color: p.titleInk,
        maxLines: 1,
        what: `Tile ${i + 1} value`,
      }
    );
    y += lineHeight(vs) + 3;
    textBox(
      f,
      { x: box.x + pad, y, w: tileW - 2 * pad, h: Math.min(labelLines, 2) * LH },
      labelRuns,
      {
        size: LABEL,
        color: p.inkMuted,
        maxLines: 2,
        what: `Tile ${i + 1} label`,
      }
    );
    y += Math.min(labelLines, 2) * LH + 4;
    if (t.delta) {
      const up = t.delta.value >= 0;
      f.add({
        kind: "shape",
        shape: up ? "triangle" : "downTriangle",
        box: { x: box.x + pad, y: y + 3, w: 7, h: 6 },
        fill: p.inkMuted,
      });
      textBox(
        f,
        { x: box.x + pad + 11, y, w: tileW - 2 * pad - 11, h: LH },
        [numRun(t.delta, signed(t.delta))],
        {
          size: LABEL,
          color: p.inkMuted,
          maxLines: 1,
          what: `Tile ${i + 1} change`,
        }
      );
    }
  });
}

/* ── points ────────────────────────────────────────────────────────── */

const ICON = 21.6;

export function points(f: Frame, d: Of<"points">, R: Box, region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const n = d.items.length;
  if (!n) return;
  const icons = d.items.some((i) => i.icon);
  const availH = R.y + R.h - top;
  d.items.forEach((it, i) => {
    wordLimit(f, `Point ${i + 1} heading`, it.heading, 6);
    wordLimit(f, `Point ${i + 1}`, it.text, 30);
  });
  const list = region === "half" || n >= 5;
  if (!list) {
    // Cards: 2 or 3 across, 4 as two by two.
    const cols = n === 4 ? 2 : n;
    const rows = Math.ceil(n / cols);
    const gap = 14;
    const w = (R.w - (cols - 1) * gap) / cols;
    const pad = 12;
    // Cards as tall as the fullest one (not the whole region): icon, heading, text.
    const need = Math.max(
      ...d.items.map(
        (it) =>
          pad +
          2 +
          (icons ? ICON + 8 : 0) +
          Math.min(2, linesFor(plainRuns(it.heading, true), w - 2 * pad, 12)) * lineHeight(12) +
          5 +
          linesFor(f.runs(it.text), w - 2 * pad, BODY) * lineHeight(BODY) +
          pad
      )
    );
    const room = (availH - (rows - 1) * gap) / rows;
    if (need > room + 0.5) f.overflow("A point's card is taller than its space");
    const h = Math.min(room, Math.max(need, 96));
    d.items.forEach((it, i) => {
      const box = {
        x: R.x + (i % cols) * (w + gap),
        y: top + Math.floor(i / cols) * (h + gap),
        w,
        h,
      };
      rect(f, box, p.tint);
      rect(f, { x: box.x, y: box.y, w: box.w, h: 2.5 }, p.accent);
      let y = box.y + pad + 2;
      if (it.icon)
        f.add({
          kind: "icon",
          box: { x: box.x + pad, y, w: ICON, h: ICON },
          name: it.icon,
          color: p.accent,
        });
      if (icons) y += ICON + 8;
      const hl = Math.min(2, linesFor(plainRuns(it.heading, true), w - 2 * pad, 12));
      textBox(
        f,
        { x: box.x + pad, y, w: w - 2 * pad, h: hl * lineHeight(12) },
        plainRuns(it.heading, true),
        {
          size: 12,
          bold: true,
          color: p.titleInk,
          maxLines: 2,
          what: `Point ${i + 1} heading`,
        }
      );
      y += hl * lineHeight(12) + 5;
      textBox(
        f,
        { x: box.x + pad, y, w: w - 2 * pad, h: box.y + box.h - pad - y },
        f.runs(it.text),
        {
          size: BODY,
          color: p.ink,
          what: `Point ${i + 1}`,
        }
      );
    });
    return;
  }
  // A list: icon, heading and text in one row each.
  if (region === "half" && n > SHAPE.points.halfMax)
    f.overflow(`A half-width list holds ${SHAPE.points.halfMax} points, not ${n}`);
  const indent = icons ? ICON + 12 : 0;
  const w = R.w - indent;
  const heights = d.items.map((it) => {
    const runs = [
      { text: `${it.heading.trim()}${/[.:!?]$/.test(it.heading.trim()) ? "" : "."} `, bold: true },
      ...f.runs(it.text),
    ];
    return { runs, h: Math.max(ICON, linesFor(runs, w, BODY) * lineHeight(BODY)) };
  });
  const used = heights.reduce((a, x) => a + x.h, 0);
  const gap = Math.min(18, (availH - used) / Math.max(1, n - 1));
  if (gap < 6) f.overflow("The points are taller than their space");
  let y = top;
  d.items.forEach((it, i) => {
    if (it.icon)
      f.add({ kind: "icon", box: { x: R.x, y, w: ICON, h: ICON }, name: it.icon, color: p.accent });
    textBox(f, { x: R.x + indent, y, w, h: heights[i]!.h }, heights[i]!.runs as RunIn<RunData>[], {
      size: BODY,
      color: p.ink,
      what: `Point ${i + 1}`,
    });
    y += heights[i]!.h + gap;
    if (i < n - 1)
      f.add({
        kind: "line",
        x1: R.x + indent,
        y1: y - gap / 2,
        x2: R.x + R.w,
        y2: y - gap / 2,
        color: p.rule,
        width: 0.5,
      });
  });
}

/* ── two_sided ─────────────────────────────────────────────────────── */

export function twoSided(f: Frame, d: Of<"two_sided">, R: Box, _region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const gap = 18;
  const colW = (R.w - gap) / 2;
  const bottom = R.y + R.h;
  [d.left, d.right].forEach((side, si) => {
    const x = R.x + si * (colW + gap);
    const fill = side.tone === "up" ? p.accent : side.tone === "down" ? p.titleInk : p.inkMuted;
    wordLimit(f, `${si ? "Right" : "Left"} side title`, side.title, 4);
    rect(f, { x, y: top, w: colW, h: 26 }, fill);
    textBox(f, { x: x + 10, y: top, w: colW - 20, h: 26 }, plainRuns(side.title, true), {
      size: 12,
      bold: true,
      color: inkOn(fill),
      valign: "middle",
      maxLines: 1,
      what: `${si ? "Right" : "Left"} side title`,
    });
    const impact = side.items.some((it) => it.impact);
    const textW = colW - 16 - (impact ? 60 : 0);
    let y = top + 26 + 10;
    side.items.forEach((it, i) => {
      wordLimit(f, `${si ? "Right" : "Left"} item ${i + 1}`, it.text, 16);
      const runs = f.runs(it.text);
      const n = linesFor(runs, textW, BODY);
      const h = Math.min(n, 3) * lineHeight(BODY);
      if (side.tone === "neutral") rect(f, { x: x + 2, y: y + 4, w: 5, h: 5 }, fill);
      else
        f.add({
          kind: "shape",
          shape: side.tone === "up" ? "triangle" : "downTriangle",
          box: { x: x + 1, y: y + 3.5, w: 8, h: 6.5 },
          fill,
        });
      textBox(f, { x: x + 16, y, w: textW, h }, runs, {
        size: BODY,
        color: p.ink,
        maxLines: 3,
        what: `${si ? "Right" : "Left"} item ${i + 1}`,
      });
      if (it.impact) {
        const rt = p.rating[it.impact];
        rect(f, { x: x + colW - 54, y: y + 0.5, w: 54, h: 14 }, rt.mark, { radius: 7 });
        textBox(f, { x: x + colW - 54, y: y + 0.5, w: 54, h: 14 }, plainRuns(it.impact, true), {
          size: 9,
          bold: true,
          color: inkOn(rt.mark),
          align: "center",
          valign: "middle",
          maxLines: 1,
          trim: true,
        });
      }
      y += h + 8;
      if (i < side.items.length - 1)
        f.add({
          kind: "line",
          x1: x + 16,
          y1: y - 4,
          x2: x + colW,
          y2: y - 4,
          color: p.rule,
          width: 0.5,
        });
    });
    if (y - 8 > bottom + 0.5)
      f.overflow(`The ${si ? "right" : "left"} side is taller than its space`);
  });
}

/* ── timeline ──────────────────────────────────────────────────────── */

export function timeline(f: Frame, d: Of<"timeline">, R: Box, _region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const events = [...d.events].sort((a, b) => a.order - b.order);
  const n = events.length;
  if (!n) return;
  const alternate = n > 5;
  const availH = R.y + R.h - top;
  const axisY = alternate ? top + availH / 2 : top + 12;
  const slot = R.w / n;
  const textW = (alternate ? 2 * slot : slot) - 12;
  f.add({ kind: "line", x1: R.x, y1: axisY, x2: R.x + R.w, y2: axisY, color: p.rule, width: 1.5 });
  events.forEach((e, i) => {
    wordLimit(f, `Event ${i + 1}`, e.text, 13);
    const cx = R.x + slot * (i + 0.5);
    f.add({
      kind: "ellipse",
      box: { x: cx - 5, y: axisY - 5, w: 10, h: 10 },
      fill: p.accent,
      stroke: p.paper,
      strokeWidth: 1.5,
    });
    const runs = f.runs(e.text);
    const n4 = Math.min(4, linesFor(runs, textW, LABEL));
    const blockH = LH + 3 + n4 * LH;
    const above = alternate && i % 2 === 0;
    const y = above ? axisY - 12 - blockH : axisY + 12;
    const room = above ? axisY - 12 - top : R.y + R.h - (axisY + 12);
    if (blockH > room + 0.5) f.overflow(`Event ${i + 1} is taller than its space`);
    f.add({
      kind: "line",
      x1: cx,
      y1: above ? y + blockH + 2 : axisY + 5,
      x2: cx,
      y2: above ? axisY - 5 : y - 2,
      color: p.rule,
      width: 0.75,
    });
    textBox(f, { x: cx - textW / 2, y, w: textW, h: LH }, plainRuns(e.date, true), {
      size: LABEL,
      bold: true,
      color: p.titleInk,
      align: "center",
      maxLines: 1,
      what: `Event ${i + 1} date`,
    });
    textBox(f, { x: cx - textW / 2, y: y + LH + 3, w: textW, h: n4 * LH }, runs, {
      size: LABEL,
      color: p.ink,
      align: "center",
      maxLines: 4,
      what: `Event ${i + 1}`,
    });
  });
}

/* ── flow ──────────────────────────────────────────────────────────── */

export function flow(f: Frame, d: Of<"flow">, R: Box, _region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const n = d.stages.length;
  if (!n) return;
  const h = 46;
  const depth = h / 2;
  const w = (R.w + (n - 1) * (depth - 4)) / n;
  const fill = p.titleInk;
  const ink = inkOn(fill);
  d.stages.forEach((s, i) => {
    wordLimit(f, `Stage ${i + 1} name`, s.name, 4);
    wordLimit(f, `Stage ${i + 1}`, s.text, 16);
    const x = R.x + i * (w - depth + 4);
    f.add({
      kind: "shape",
      shape: i === 0 ? "homePlate" : "chevron",
      box: { x, y: top, w, h },
      fill,
    });
    const tx = x + (i === 0 ? 10 : depth + 4);
    const tw = w - depth - (i === 0 ? 12 : depth + 2);
    textBox(f, { x: tx, y: top, w: tw, h }, plainRuns(s.name, true), {
      size: BODY,
      bold: true,
      color: ink,
      valign: "middle",
      maxLines: 2,
      what: `Stage ${i + 1} name`,
    });
    const dx = x + (i === 0 ? 2 : depth - 2);
    const dw = w - depth;
    const runs = f.runs(s.text);
    const lines = Math.min(4, linesFor(runs, dw, LABEL));
    let y = top + h + 10;
    textBox(f, { x: dx, y, w: dw, h: lines * LH }, runs, {
      size: LABEL,
      color: p.ink,
      maxLines: 4,
      what: `Stage ${i + 1}`,
    });
    y += lines * LH + 6;
    if (s.value) {
      textBox(
        f,
        { x: dx, y, w: dw, h: lineHeight(12) },
        [numRun(s.value, aloneText(s.value), true)],
        {
          size: 12,
          bold: true,
          color: p.titleInk,
          maxLines: 1,
          what: `Stage ${i + 1} figure`,
        }
      );
      y += lineHeight(12);
    }
    if (y > R.y + R.h + 0.5) f.overflow(`Stage ${i + 1} is taller than its space`);
  });
}

/* ── matrix_2x2 ────────────────────────────────────────────────────── */

export function matrix(f: Frame, d: Of<"matrix_2x2">, R: Box, _region: RegionId) {
  const p = f.p;
  const top = exhibitHeader(f, R, d.title, null);
  const axes = !!(d.x && d.y);
  const axisW = axes ? 76 : 0;
  const axisH = axes ? 36 : 0;
  const G = { x: R.x + axisW, y: top, w: R.w - axisW, h: R.y + R.h - top - axisH };
  const gap = 6;
  const qw = (G.w - gap) / 2;
  const qh = (G.h - gap) / 2;
  const pad = 10;
  const calm = mix(p.grey, p.paper, 0.82);
  d.quadrants.forEach((q, i) => {
    const box = {
      x: G.x + (i % 2) * (qw + gap),
      y: G.y + Math.floor(i / 2) * (qh + gap),
      w: qw,
      h: qh,
    };
    const focus = d.focus === i;
    rect(f, box, focus ? mix(p.accent, p.paper, 0.78) : calm);
    wordLimit(f, `Quadrant ${i + 1} title`, q.title, 4);
    textBox(
      f,
      { x: box.x + pad, y: box.y + pad, w: qw - 2 * pad, h: lineHeight(BODY) },
      plainRuns(q.title, true),
      {
        size: BODY,
        bold: true,
        color: focus ? p.titleInk : p.ink,
        maxLines: 1,
        what: `Quadrant ${i + 1} title`,
      }
    );
    let y = box.y + pad + lineHeight(BODY) + 4;
    if (q.items.length > SHAPE.matrix_2x2.perQuadrant[1])
      f.overflow(`Quadrant ${i + 1} has ${q.items.length} items (at most 4)`);
    q.items.forEach((it, k) => {
      wordLimit(f, `Quadrant ${i + 1} item ${k + 1}`, it, 6);
      rect(f, { x: box.x + pad, y: y + 4.5, w: 3.5, h: 3.5 }, p.inkMuted);
      textBox(f, { x: box.x + pad + 9, y, w: qw - 2 * pad - 9, h: LH }, plainRuns(it), {
        size: LABEL,
        color: p.ink,
        maxLines: 1,
        what: `Quadrant ${i + 1} item ${k + 1}`,
      });
      y += LH + 2;
    });
    if (y > box.y + box.h + 0.5) f.overflow(`Quadrant ${i + 1} is taller than its box`);
  });
  if (!axes) return;
  const ax = G.x - 12;
  f.add({
    kind: "line",
    x1: ax,
    y1: G.y + G.h,
    x2: ax,
    y2: G.y,
    color: p.inkMuted,
    width: 1,
    arrow: "end",
  });
  const ay = G.y + G.h + 10;
  f.add({
    kind: "line",
    x1: G.x,
    y1: ay,
    x2: G.x + G.w,
    y2: ay,
    color: p.inkMuted,
    width: 1,
    arrow: "end",
  });
  const lw = axisW - 18;
  const small = { size: LABEL, color: p.inkMuted, maxLines: 2, trim: true } as const;
  textBox(f, { x: R.x, y: G.y, w: lw, h: 2 * LH }, plainRuns(d.y!.high), {
    ...small,
    align: "right",
  });
  textBox(f, { x: R.x, y: G.y + G.h - 2 * LH, w: lw, h: 2 * LH }, plainRuns(d.y!.low), {
    ...small,
    align: "right",
    valign: "bottom",
  });
  textBox(
    f,
    { x: R.x, y: G.y + G.h / 2 - 1.5 * LH, w: lw, h: 3 * LH },
    plainRuns(d.y!.title, true),
    { ...small, align: "right", valign: "middle", maxLines: 3, color: p.ink }
  );
  textBox(f, { x: G.x, y: ay + 4, w: G.w / 3, h: LH }, plainRuns(d.x!.low), {
    ...small,
    maxLines: 1,
  });
  textBox(f, { x: G.x + (2 * G.w) / 3, y: ay + 4, w: G.w / 3, h: LH }, plainRuns(d.x!.high), {
    ...small,
    align: "right",
    maxLines: 1,
  });
  textBox(f, { x: G.x + G.w / 3, y: ay + 4, w: G.w / 3, h: LH }, plainRuns(d.x!.title, true), {
    ...small,
    align: "center",
    maxLines: 1,
    color: p.ink,
  });
}

/* ── profile ───────────────────────────────────────────────────────── */

export function profile(f: Frame, d: Of<"profile">, R: Box, _region: RegionId) {
  const p = f.p;
  textBox(f, { x: R.x, y: R.y, w: R.w, h: lineHeight(16) }, plainRuns(d.name, true), {
    size: 16,
    bold: true,
    color: p.titleInk,
    maxLines: 1,
    what: "Company name",
  });
  const top = R.y + lineHeight(16) + 12;
  const leftW = R.w * 0.46;
  const gap = 12;
  const tileW = (leftW - gap) / 2;
  const tileH = 70;
  d.figures.forEach((fg, i) => {
    const box = {
      x: R.x + (i % 2) * (tileW + gap),
      y: top + Math.floor(i / 2) * (tileH + gap),
      w: tileW,
      h: tileH,
    };
    rect(f, box, p.paper, { stroke: p.rule, strokeWidth: 0.75 });
    rect(f, { x: box.x, y: box.y, w: box.w, h: 3 }, p.accent);
    const size = [22, 20, 16].find(
      (s) => widthOf([{ text: aloneText(fg.value), bold: true }], s) <= tileW - 20
    );
    if (size === undefined) f.overflow(`Figure ${i + 1} does not fit its tile`);
    textBox(
      f,
      { x: box.x + 10, y: box.y + 11, w: tileW - 20, h: lineHeight(size ?? 16) },
      [numRun(fg.value, aloneText(fg.value), true)],
      {
        size: size ?? 16,
        bold: true,
        color: p.titleInk,
        maxLines: 1,
        what: `Figure ${i + 1}`,
      }
    );
    textBox(
      f,
      { x: box.x + 10, y: box.y + 11 + lineHeight(size ?? 16) + 3, w: tileW - 20, h: 2 * LH },
      plainRuns(fg.label),
      {
        size: LABEL,
        color: p.inkMuted,
        maxLines: 2,
        what: `Figure ${i + 1} label`,
      }
    );
  });
  const rowsUsed = Math.ceil(d.figures.length / 2);
  if (top + rowsUsed * (tileH + gap) - gap > R.y + R.h + 0.5)
    f.overflow("The figures are taller than their space");
  const fx = R.x + leftW + 24;
  const fw = R.w - leftW - 24;
  let y = top;
  d.facts.forEach((fc, i) => {
    wordLimit(f, `Fact ${i + 1}`, fc.text, 25);
    f.add({ kind: "line", x1: fx, y1: y, x2: fx + fw, y2: y, color: p.rule, width: 0.75 });
    textBox(
      f,
      { x: fx, y: y + 6, w: fw, h: lineHeight(9) },
      plainRuns(fc.label.toUpperCase(), true),
      {
        size: 9,
        bold: true,
        color: p.inkMuted,
        maxLines: 1,
        tracking: 0.8,
        what: `Fact ${i + 1} label`,
      }
    );
    const runs = f.runs(fc.text);
    const n = Math.min(3, linesFor(runs, fw, BODY));
    textBox(f, { x: fx, y: y + 6 + lineHeight(9) + 3, w: fw, h: n * lineHeight(BODY) }, runs, {
      size: BODY,
      color: p.ink,
      maxLines: 3,
      what: `Fact ${i + 1}`,
    });
    y += 6 + lineHeight(9) + 3 + n * lineHeight(BODY) + 10;
  });
  if (y - 10 > R.y + R.h + 0.5) f.overflow("The facts are taller than their space");
}
