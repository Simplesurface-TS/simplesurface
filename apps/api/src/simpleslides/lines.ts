/**
 * A line chart as code draws it on a simpleslides page and in its .pptx (17 Nov deck A slide 7). The shared line block
 * (charts.ts, the old builder's) spaces its points evenly and cuts its axis round the data; this one does neither. Here:
 *
 *   y labels  measured in the house face and set inside the box, right-aligned to the plot: never cut at the left edge.
 *   x         proportional to time when every label is a year (2024, 2025, 2030 sit 1 and 5 years apart); even otherwise.
 *   zero      the value axis includes zero (a level drawn on a cut axis makes a 17% fall look like 80%; a series that
 *             goes below zero gets its zero line too). A Bench setting (setting:slides.line_zero, on by default, read by
 *             the caller): off, the axis is cut round the data, as a price, a rate or an index reads (G1).
 *   unit      the unit line says the measure in full: currency, scale and the physical unit ("USD/kWh, 2024–2030").
 *
 *   words     the kit's (chart-type.ts): its face, inherited from the page, and its size steps; every value below zero
 *             with a real minus (signs.ts), on the axis and on the points.
 *
 * Colours are the frame's CSS properties, so the same drawing reads on the light ground and the dark one. The .pptx path
 * draws the same layout (lineElements): the words, gridlines and labels where the page sets them, the lines native.
 */
import { hex, measureIn, type El, type Resolved } from "@simplesurface/shared/design";
import { slidesKit } from "./bench/catalogue.js";
import { hiddenInk, Placer, type Placing } from "./chart-place.js";
import { sized, stepPx } from "./chart-type.js";
import { realMinus, signed } from "./signs.js";

/** The kit's text face, as code measures it (the page sets it; the drawing inherits it). */
const face = () => slidesKit().font;

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r1 = (n: number) => Math.round(n * 10) / 10;

export type LineData = {
  title: string;
  labels: readonly string[];
  series: readonly { name: string; values: readonly (Resolved | null)[] }[];
  focus?: string;
};

const YEAR = /^\s*((?:19|20)\d{2})\s*$/;

/** The years the labels are, when every one is a year and they rise; else null. */
function yearsOf(labels: readonly string[]): number[] | null {
  const years = labels.map((l) => YEAR.exec(l)?.[1]);
  if (labels.length < 2 || !years.every((y): y is string => !!y)) return null;
  const ys = years.map(Number);
  const increasing = ys.every((y, i) => i === 0 || y > ys[i - 1]!);
  return increasing && ys.at(-1)! > ys[0]! ? ys : null;
}

/** Each label's x share of the plot (0 to 1): by year when every label is a year, else evenly spaced. */
export function xShares(labels: readonly string[]): number[] {
  const n = labels.length;
  if (n === 1) return [0.5];
  const ys = yearsOf(labels);
  if (ys) {
    const lo = ys[0]!;
    const span = ys.at(-1)! - lo;
    return ys.map((y) => (y - lo) / span);
  }
  return labels.map((_, i) => i / (n - 1));
}

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}

/** A value axis that always includes zero, with round ticks (about four steps). */
export function zeroScale(min: number, max: number): { lo: number; hi: number; ticks: number[] } {
  const lo0 = Math.min(0, min);
  const hi0 = Math.max(0, max);
  const span = hi0 - lo0 || Math.abs(hi0) || 1;
  const step = niceStep(span / 4);
  const lo = lo0 < 0 ? Math.floor((lo0 - span * 0.04) / step) * step : 0;
  const hi = hi0 > 0 ? Math.ceil((hi0 + span * 0.04) / step) * step : 0;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi: hi === lo ? lo + step : hi, ticks };
}

/**
 * A value axis cut round the data, with round ticks (about four steps): a little room past the lowest and the highest
 * value, never below zero for data that is not (an index from 112 to 124 reads 110 to 125).
 */
export function dataScale(min: number, max: number): { lo: number; hi: number; ticks: number[] } {
  const span = max - min || Math.abs(max) || 1;
  const step = niceStep(span / 4);
  let lo = Math.floor((min - span * 0.04) / step) * step;
  if (min >= 0 && lo < 0) lo = 0;
  let hi = Math.ceil((max + span * 0.04) / step) * step;
  if (max <= 0 && hi > 0) hi = 0;
  if (hi <= lo) hi = lo + step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}

const tickText = (v: number, step: number) => {
  const d = Math.min(2, (String(+step.toFixed(6)).split(".")[1] ?? "").length);
  return realMinus(
    v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })
  );
};

/** A line chart as code draws it: each value read once, as the axis places it and as its point prints it. */
export type LineIn = {
  title: string;
  labels: readonly string[];
  series: readonly { name: string; values: readonly ({ at: number; text: string } | null)[] }[];
  focus?: string;
  /** The unit line: the measure in full, and the period ("USD/kWh, 2024–2030"); empty for none. */
  unitLine: string;
  /** The value axis includes zero (setting:slides.line_zero); false: it is cut round the data. */
  zero: boolean;
};

/** A line chart's input: each value as the axis places it and as its point prints it (signed: signs.ts). */
export function lineIn(
  d: LineData,
  unitLine: string,
  valueText: (v: Resolved) => string,
  valueOf: (v: Resolved) => number = (v) => v.value,
  zero = true
): LineIn {
  return {
    title: d.title,
    labels: d.labels,
    ...(d.focus !== undefined ? { focus: d.focus } : {}),
    series: d.series.map((s) => ({
      name: s.name,
      values: s.values.map((v) =>
        v ? { at: valueOf(v), text: signed(valueText(v), valueOf(v)) } : null
      ),
    })),
    unitLine,
    zero,
  };
}

/** Where every mark of the line chart goes in a box of `w` × `h` px: what the page and the .pptx both draw. */
function lineLayout(d: LineIn, box: { w: number; h: number }) {
  const { w, h } = box;
  const TITLE = stepPx("m");
  const UNIT = stepPx("s");
  const LABEL = stepPx("s");
  const VALUE = stepPx("s");
  let top = TITLE + 8;
  const unitAt = d.unitLine ? top + UNIT : null;
  if (unitAt !== null) top = unitAt + 8;
  const k = d.series.length;
  const focus = d.series.findIndex((s) => s.name === d.focus);
  const colour = (i: number) =>
    k === 1 || i === focus ? "--lead" : focus < 0 && i === 0 ? "--lead" : "--grey";
  const legend: { x: number; y: number; name: string; colour: string }[] = [];
  if (k >= 2) {
    let x = 0;
    top += 10;
    d.series.forEach((s, i) => {
      legend.push({ x, y: top, name: s.name, colour: colour(i) });
      x += 20 + measureIn(face(), s.name, LABEL, 400) + 18;
    });
    top += 6;
  }
  const base = { w, h, TITLE, LABEL, unitAt, legend, colour, focus, k };
  const all = d.series
    .flatMap((s) => s.values)
    .filter((v): v is { at: number; text: string } => !!v);
  if (!all.length || !d.labels.length) return { ...base, plot: null };
  const sc = (d.zero ? zeroScale : dataScale)(
    Math.min(...all.map((v) => v.at)),
    Math.max(...all.map((v) => v.at))
  );
  const step = sc.ticks.length > 1 ? sc.ticks[1]! - sc.ticks[0]! : 1;
  // The y labels are measured in the face they are set in, and the plot starts after the widest: none runs off the box.
  const ticks = sc.ticks.map((t) => ({ t, s: tickText(t, step) }));
  const axisW = Math.max(...ticks.map((x) => measureIn(face(), x.s, LABEL, 400))) + 10;
  const valuesOn = k === 1 && d.labels.length <= 12;
  const labelW = Math.max(...d.labels.map((l) => measureIn(face(), l, LABEL, 400)));
  const pad = Math.max(16, labelW / 2 + 4);
  const plot = {
    x: axisW + pad,
    y: top + (valuesOn ? VALUE + 10 : 8),
    w: Math.max(40, w - axisW - pad * 2),
    h: 0,
  };
  plot.h = Math.max(40, h - plot.y - (LABEL + 12));
  const yOf = (v: number) => plot.y + ((sc.hi - v) / (sc.hi - sc.lo)) * plot.h;
  const shares = xShares(d.labels);
  const xOf = (i: number) => plot.x + shares[i]! * plot.w;
  // Category labels: every one that does not run into the one before it.
  let lastEnd = -Infinity;
  const cats: { x: number; text: string }[] = [];
  d.labels.forEach((l, i) => {
    const lw = measureIn(face(), l, LABEL, 400);
    const x = xOf(i);
    if (x - lw / 2 < lastEnd + 8) return;
    lastEnd = x + lw / 2;
    cats.push({ x, text: l });
  });
  const order = d.series.map((_, i) => i).sort((a, b) => (a === focus ? 1 : b === focus ? -1 : 0));
  return { ...base, plot, sc, ticks, axisW, valuesOn, yOf, xOf, shares, cats, order };
}

/** A line chart as the page draws it: an SVG in px, its colours the frame's CSS properties. */
export function lineSvg(d: LineIn, box: { w: number; h: number }): string {
  const L = lineLayout(d, box);
  const { w, LABEL } = L;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r1(w)} ${r1(L.h)}" preserveAspectRatio="xMinYMin meet" role="img" aria-label="${esc(d.title)}">`,
    `<text x="0" y="${L.TITLE}" font-weight="600" ${sized("m", "fill:var(--ink)")}>${esc(d.title)}</text>`,
  ];
  if (L.unitAt !== null)
    out.push(
      `<text x="0" y="${L.unitAt}" ${sized("s", "fill:var(--muted)")}>${esc(d.unitLine)}</text>`
    );
  for (const g of L.legend)
    out.push(
      `<rect x="${r1(g.x)}" y="${r1(g.y - 9)}" width="14" height="3" style="fill:var(${g.colour})"/>`,
      `<text x="${r1(g.x + 20)}" y="${r1(g.y - 4)}" ${sized("s", "fill:var(--body)")}>${esc(g.name)}</text>`
    );
  if (!L.plot) return `${out.join("")}</svg>`;
  const { plot, yOf, xOf } = L;
  for (const { t, s } of L.ticks) {
    const y = yOf(t);
    out.push(
      `<line x1="${r1(L.axisW)}" y1="${r1(y)}" x2="${r1(w)}" y2="${r1(y)}" stroke-width="${t === 0 ? 1 : 0.5}" style="stroke:var(${t === 0 ? "--rule" : "--grid"})"/>`,
      `<text x="${r1(L.axisW - 10)}" y="${r1(y + LABEL * 0.35)}" text-anchor="end" ${sized("s", "fill:var(--muted)")}>${esc(s)}</text>`
    );
  }
  for (const c of L.cats)
    out.push(
      `<text x="${r1(c.x)}" y="${r1(plot.y + plot.h + LABEL + 6)}" text-anchor="middle" ${sized("s", "fill:var(--muted)")}>${esc(c.text)}</text>`
    );
  for (const si of L.order) {
    const s = d.series[si]!;
    let path = "";
    s.values.forEach((v, i) => {
      if (!v) return;
      path += `${path && s.values[i - 1] ? "L" : "M"}${r1(xOf(i))},${r1(yOf(v.at))} `;
    });
    out.push(
      `<path d="${path.trim()}" fill="none" stroke-width="${si === L.focus || L.k === 1 ? 2.5 : 2}" style="stroke:var(${L.colour(si)})"/>`
    );
    s.values.forEach((v, i) => {
      if (!v) return;
      const x = xOf(i);
      const y = yOf(v.at);
      out.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="3.5" style="fill:var(${L.colour(si)})"/>`);
      if (L.valuesOn)
        out.push(
          `<text x="${r1(x)}" y="${r1(y - 9)}" text-anchor="middle" font-weight="600" ${sized("s", "fill:var(--ink)")}>${esc(v.text)}</text>`
        );
    });
  }
  out.push("</svg>");
  return out.join("");
}

/**
 * A line chart on a .pptx slide, from the same layout as the page: the words, gridlines and axis labels where the page
 * sets them, and the lines a native chart over them (each series' values in its workbook). Labels that are years in
 * order make a scatter with lines, so each point sits at its year (2024, 2025, 2030 are 1 and 5 years apart) and the
 * workbook's first column is the years; any other labels make a line chart with the labels as its categories, its first
 * and last on the plot's edges as the page puts them. Its axes are hidden; the scale is the page's (zero on it unless
 * setting:slides.line_zero is off), and each line is as thick as the page draws it.
 */
export function lineElements(d: LineIn, box: { w: number; h: number }, at: Placing): El[] {
  const L = lineLayout(d, box);
  const P = new Placer(at);
  const c = (v: string) => P.colour(v.replace(/^--/, ""));
  const { LABEL } = L;
  P.text(d.title, 0, L.TITLE, L.TITLE, { bold: true, color: c("--ink") });
  if (L.unitAt !== null) P.text(d.unitLine, 0, L.unitAt, stepPx("s"), { color: c("--muted") });
  for (const g of L.legend) {
    P.rect(g.x, g.y - 9, 14, 3, c(g.colour));
    P.text(g.name, g.x + 20, g.y - 4, LABEL, { color: c("--body") });
  }
  if (!L.plot) return P.els;
  const { plot, yOf, xOf, sc } = L;
  for (const { t, s } of L.ticks) {
    const y = yOf(t);
    P.line(L.axisW, y, L.w, y, c(t === 0 ? "--rule" : "--grid"), t === 0 ? 1 : 0.5);
    P.text(s, L.axisW - 10, y + LABEL * 0.35, LABEL, { anchor: "end", color: c("--muted") });
  }
  for (const x of L.cats)
    P.text(x.text, x.x, plot.y + plot.h + LABEL + 6, LABEL, {
      anchor: "middle",
      color: c("--muted"),
    });
  const order = L.order;
  const series = order.map((si) => ({
    name: d.series[si]!.name || d.title,
    values: d.series[si]!.values.map((v) => (v ? v.at : null)) as number[],
  }));
  const options = {
    chartColors: order.map((si) => hex(c(L.colour(si)))),
    // The page's dots (7px across) at the slot's scale; each line's stroke is set per series (xml.lineWidths).
    lineSize: P.size(2.5),
    lineDataSymbol: "circle",
    lineDataSymbolSize: Math.max(2, Math.round(P.size(7))),
    valAxisMinVal: sc!.lo,
    valAxisMaxVal: sc!.hi,
    valAxisHidden: true,
    catAxisHidden: true,
    valGridLine: { style: "none" },
    catGridLine: { style: "none" },
    showLegend: false,
    showValue: false,
    displayBlanksAs: "gap",
    ...hiddenInk(c("--muted")),
  };
  // The page's strokes: 2.5px for a single line and the focus, 2px for the lines beside it.
  const lineWidths = order.map((si) => P.size(si === L.focus || L.k === 1 ? 2.5 : 2));
  // Room round the plot for the markers: the chart's area is wider than its plot, which keeps the page's places.
  const m = 6;
  const area = { x: plot.x - m, y: plot.y - m, w: plot.w + 2 * m, h: plot.h + 2 * m };
  const years = yearsOf(d.labels);
  if (years)
    P.chart(
      plot,
      {
        type: "scatter",
        data: [{ name: "Year", values: years }, ...series],
        options: {
          ...options,
          catAxisMinVal: years[0]!,
          catAxisMaxVal: years.at(-1)!,
        },
        xml: { lineWidths },
      },
      area
    );
  else
    P.chart(
      plot,
      {
        type: "line",
        data: series.map((s) => ({ ...s, labels: [...d.labels] })),
        options,
        // Two or more points span the plot edge to edge (xShares); one sits in its middle, as PowerPoint puts it.
        xml: d.labels.length > 1 ? { crossBetween: "midCat", lineWidths } : { lineWidths },
      },
      area
    );
  if (L.valuesOn)
    for (const si of order)
      d.series[si]!.values.forEach((v, i) => {
        if (v)
          P.text(v.text, xOf(i), yOf(v.at) - 9, LABEL, {
            anchor: "middle",
            bold: true,
            color: c("--ink"),
          });
      });
  return P.els;
}
