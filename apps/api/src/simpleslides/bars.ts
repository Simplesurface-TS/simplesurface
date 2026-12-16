/**
 * Bar rows (bold Classic, look study §3 item 5): a ranked bar chart as code draws it on a simpleslides page. A label
 * column, a thick bar on a pale track (a 0–100% track for shares), the value large at the right with its unit small
 * after it, the focus bar in the accent and the rest grey. The chart's title, as written, is its caption over the rows.
 *
 * Below zero (19 Nov staging: Germany −48% drew as an empty bar): when any value is, the track spans the lowest value to
 * the highest with zero marked on it, and each bar runs from zero, left for a value below it; every value is printed
 * with its sign (signs.ts).
 *
 * Every length comes from a resolved figure; the colours are the frame's CSS properties, so the same drawing reads on
 * the light ground and the dark one. Words are the kit's (chart-type.ts): its face, inherited, and its size steps,
 * measured at their defaults.
 *
 * One layout (barLayout) for the page and the .pptx: the page draws it as an SVG (barRowsSvg), the file as words, a track
 * and a native bar chart at the same places (barRowsElements), so the two never differ.
 */
import { hex, measureIn, mix, unitsOf, type El, type Resolved } from "@simplesurface/shared/design";
import { readFigures } from "@simplesurface/shared/figures";
import { slidesKit } from "./bench/catalogue.js";
import { hiddenInk, Placer, type Placing } from "./chart-place.js";
import { sized, stepPx, type Step } from "./chart-type.js";
import { signed } from "./signs.js";
import { BAR_ICON_PX, ICON_STROKE, iconBody } from "./icons.js";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * A figure's numeral and the unit it ends with ("60%" → "60", "%"; "USD 4.2 billion" → "USD 4.2", " billion"). With
 * `long` (a hero or tile value only), a unit of up to three words is one too (fix-walk-1207 A: " percentage points", 18
 * characters, stayed in the numeral at display size and ran out of Charter's rail); covers and bars keep 16 characters.
 */
export function splitUnit(
  text: string,
  opts: { long?: boolean } = {}
): { num: string; unit: string } {
  const at = text.search(/\d(?!.*\d)/);
  if (at < 0) return { num: text, unit: "" };
  const unit = text.slice(at + 1);
  return unit.trim() &&
    (unit.length <= 16 ||
      (!!opts.long && unit.length <= 24 && unit.trim().split(/\s+/).length <= 3))
    ? { num: text.slice(0, at + 1), unit }
    : { num: text, unit: "" };
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * A range's two ends on the bar's scale ("300–400 million" beside "320 million"), or null for a single value. A range's
 * `value` is its low end (shared design numbers), so code reads both ends from its text and scales the high end by their
 * ratio: drawn to its low end alone it sat below a single value inside it (18 Nov demo, slide 4). `false`: a range whose
 * ends code cannot read, which is never drawn as one bar.
 */
export function rangeOf(v: Resolved): { lo: number; hi: number } | null | false {
  const ends = readFigures(v.text, { every: true }).filter((f) => f.range);
  if (ends.length !== 2) return v.range ? false : null;
  const [a, b] = ends as [(typeof ends)[0], (typeof ends)[0]];
  if (!a.value || !Number.isFinite(b.value / a.value)) return false;
  const hi = v.value * (b.value / a.value);
  return { lo: Math.min(v.value, hi), hi: Math.max(v.value, hi) };
}

/** Bar rows as code draws them: each value as code prints it and the unit drawn small after it, read once. */
export type BarRowsIn = {
  title: string;
  items: readonly { label: string; value: Resolved; unit: string }[];
  focus?: string;
  /** Two bars: how many times the bigger is the smaller, worked out by code (shared resolve.ts gapOf). */
  gap?: Resolved;
  /** An icon beside each label, one per item in order (W2-B; assemble.ts checks them): absent, none. */
  icons?: readonly string[];
};

/** fix-walk-1207 C: the least share of the chart's width a bar keeps when a long label widens the label column. */
const BAR_MIN = 0.3;

/** The room an icon takes before a label: its box and the gap after it. */
const ICON_ROOM = BAR_ICON_PX + 10;

/** Where every mark of the bar rows goes in a box of `w` × `h` px: what the page and the .pptx both draw. */
function barLayout(d: BarRowsIn, box: { w: number; h: number }) {
  const { w, h } = box;
  const items = d.items;
  const n = Math.max(1, items.length);
  // Shares sit on a 0–100% track; rates (a CAGR) and anything over 100% are drawn against the largest.
  const share =
    items.every(
      (i) => typeof i.value.measure === "object" && i.value.measure.percent && !i.value.rate
    ) && items.every((i) => i.value.value >= 0 && i.value.value <= 100);
  const spans = items.map((i) => rangeOf(i.value) || null);
  // The scale runs from the lowest value (zero when none is below it) to the highest.
  const lows = items.map((i, k) => spans[k]?.lo ?? i.value.value);
  const highs = items.map((i, k) => spans[k]?.hi ?? i.value.value);
  const lo = share ? 0 : Math.min(0, ...lows);
  const hi = share ? 100 : Math.max(0, ...highs);
  const span = Math.max(1e-9, hi - lo);
  const top = 34;
  const rowH = (h - top) / n;
  const barH = Math.max(10, Math.min(36, rowH * 0.4));
  // The value at the kit's display step when the row has room for it, else at the label's.
  const valueStep: Step = rowH * 0.42 >= stepPx("xl") ? "xl" : "l";
  const valueSize = stepPx(valueStep);
  const unitStep: Step = valueStep === "xl" ? "l" : "s";
  const unitSize = stepPx(unitStep);
  const parts = items.map((i) => {
    const s = splitUnit(signed(i.value.text, i.value.value));
    return { ...s, unit: `${s.unit}${i.unit}` };
  });
  const valueW = Math.max(
    ...parts.map(
      (p) =>
        measureIn(slidesKit().font, p.num, valueSize, 600) +
        measureIn(slidesKit().font, p.unit, unitSize, 400)
    )
  );
  // The label column is as wide as the longest label, up to half the chart: code sets every label as written, at the
  // kit's size, never cut. fix-walk-1207 C (Ledger s8: "Without long-term limiting condition" ran under its bar): a
  // longer label may take more than half while the bar keeps BAR_MIN of the chart; one that still does not fit sets
  // every label a step smaller; one that does not fit even so is the writer's to shorten (labelsCut, a finding).
  const iconW = d.icons ? ICON_ROOM : 0;
  const room = Math.max(w * 0.5, w - valueW - 28 - Math.max(120, w * BAR_MIN));
  const need = (s: Step) =>
    Math.max(...items.map((i) => measureIn(slidesKit().font, i.label, stepPx(s), 600))) +
    28 +
    iconW;
  const labelStep: Step = need("l") <= room ? "l" : "m";
  const labelSize = stepPx(labelStep);
  const labelW = Math.min(need(labelStep) <= w * 0.5 ? w * 0.5 : room, need(labelStep));
  const cut = need(labelStep) > room + 0.5;
  const barX = labelW;
  const barW = Math.max(40, w - labelW - valueW - 28);
  /** A value's place on the track, from its left end. */
  const at = (v: number) => ((Math.max(lo, Math.min(hi, v)) - lo) / span) * barW;
  const zero = at(0);
  const rows = items.map((it, i) => {
    const focus = d.focus !== undefined && it.label === d.focus;
    const mid = top + rowH * (i + 0.5);
    const range = spans[i];
    const end = at(range ? range.lo : it.value.value);
    return {
      label: it.label,
      value: range ? range.lo : it.value.value,
      focus,
      mid,
      range,
      end,
      x0: Math.min(zero, end),
      len: Math.abs(end - zero),
      colour: focus ? "--lead" : "--grey",
      part: parts[i]!,
      icon: d.icons?.[i] ?? null,
    };
  });
  // 28 Nov (3.5.8): two bars name their gap, as the .pptx draws it: code's worked figure ("2.0×") just past the end of
  // the smaller bar, in the muted ink; in the title row's right end when the track has no room past that bar.
  let gap: { text: string; inRow: boolean; x: number; y: number } | null = null;
  if (d.gap && n === 2 && !spans.some(Boolean)) {
    const text = d.gap.text;
    const small = items[0]!.value.value <= items[1]!.value.value ? 0 : 1;
    const end = at(items[small]!.value.value);
    const tw = measureIn(slidesKit().font, text, labelSize, 600);
    const mid = top + rowH * (small + 0.5);
    gap =
      barX + end + 12 + tw <= barX + barW
        ? { text, inRow: true, x: barX + end + 12, y: mid + labelSize * 0.35 }
        : { text, inRow: false, x: w, y: 15 };
  }
  return {
    w,
    h,
    lo,
    hi,
    top,
    barH,
    barX,
    barW,
    iconW,
    at,
    zero,
    labelStep,
    labelSize,
    cut,
    valueStep,
    valueSize,
    unitStep,
    unitSize,
    rows,
    gap,
  };
}

/**
 * fix-walk-1207 C: whether the bar rows' longest label runs under the bars even a step smaller (barLayout `cut`): the
 * writer hears of it (assemble.ts), as for a chart with more bars than its slot holds.
 */
export function barLabelsCut(d: BarRowsIn, box: { w: number; h: number }): boolean {
  return barLayout(d, box).cut;
}

/** Bar rows' input: each item with the unit its source writes after it. */
export function barRowsIn(
  d: Omit<BarRowsIn, "items"> & { items: readonly { label: string; value: Resolved }[] },
  unitAfter: (r: Resolved) => string
): BarRowsIn {
  return { ...d, items: d.items.map((i) => ({ ...i, unit: unitAfter(i.value) })) };
}

/** Bar rows as the page draws them: an SVG in px, its colours the frame's CSS properties. */
export function barRowsSvg(d: BarRowsIn, box: { w: number; h: number }): string {
  const L = barLayout(d, box);
  const { w, h, barX, barW, barH, labelSize, valueSize, valueStep, unitStep } = L;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r1(w)} ${r1(h)}" preserveAspectRatio="xMinYMin meet" role="img" aria-label="${esc(d.title)}">`,
    `<text x="0" y="15" font-weight="600" ${sized("s", "fill:var(--muted)")}>${esc(d.title)}</text>`,
  ];
  for (const row of L.rows) {
    const { focus, mid, range: span, end, x0, len, colour } = row;
    const icon = row.icon ? iconBody(row.icon) : null;
    if (icon !== null)
      out.push(
        `<svg class="ss-icon-svg" x="0" y="${r1(mid - BAR_ICON_PX / 2)}" width="${BAR_ICON_PX}" height="${BAR_ICON_PX}" viewBox="0 0 24 24" fill="none" stroke-width="${ICON_STROKE}" stroke-linecap="round" stroke-linejoin="round" style="color:var(${focus ? "--ink" : "--body"});stroke:currentColor">${icon}</svg>`
      );
    out.push(
      `<text x="${r1(L.iconW)}" y="${r1(mid + labelSize * 0.35)}" font-weight="${focus ? 600 : 400}" ${sized(L.labelStep, `fill:var(${focus ? "--ink" : "--body"})`)}>${esc(row.label)}</text>`,
      `<rect x="${r1(barX)}" y="${r1(mid - barH / 2)}" width="${r1(barW)}" height="${r1(barH)}" style="fill:var(--track)"/>`,
      `<rect x="${r1(barX + x0)}" y="${r1(mid - barH / 2)}" width="${r1(len)}" height="${r1(barH)}" style="fill:var(${colour})"/>`,
      // A range: its low end solid, then the span to its high end in the same colour, lighter, closed by a mark.
      ...(span
        ? [
            `<rect class="ss-range" x="${r1(barX + end)}" y="${r1(mid - barH / 2)}" width="${r1(L.at(span.hi) - end)}" height="${r1(barH)}" fill-opacity="0.4" style="fill:var(${colour})"/>`,
            `<rect x="${r1(barX + L.at(span.hi) - 2)}" y="${r1(mid - barH / 2 - 4)}" width="2" height="${r1(barH + 8)}" style="fill:var(${colour})"/>`,
          ]
        : []),
      `<text x="${r1(w)}" y="${r1(mid + valueSize * 0.35)}" text-anchor="end" style="fill:var(${focus ? "--title" : "--muted"})">` +
        `<tspan font-weight="600" ${sized(valueStep)}>${esc(row.part.num)}</tspan>` +
        (row.part.unit
          ? `<tspan font-weight="400" ${sized(unitStep)}>${esc(row.part.unit)}</tspan>`
          : "") +
        `</text>`
    );
  }
  if (L.gap)
    out.push(
      L.gap.inRow
        ? `<text class="ss-gap" x="${r1(L.gap.x)}" y="${r1(L.gap.y)}" font-weight="600" ${sized(L.labelStep, "fill:var(--muted)")}>${esc(L.gap.text)}</text>`
        : `<text class="ss-gap" x="${r1(L.gap.x)}" y="${L.gap.y}" text-anchor="end" font-weight="600" ${sized("s", "fill:var(--muted)")}>${esc(L.gap.text)}</text>`
    );
  // Zero, where the bars start, when some run left of it.
  if (L.lo < 0)
    out.push(
      `<line class="ss-zero" x1="${r1(barX + L.zero)}" y1="${r1(L.top - 4)}" x2="${r1(barX + L.zero)}" y2="${r1(h)}" stroke-width="1" style="stroke:var(--rule)"/>`
    );
  out.push("</svg>");
  return out.join("");
}

/**
 * The icons beside bar rows' labels, where the page draws them (px in the drawing's box, `x`, `y` its top left): the
 * .pptx places each as a picture there (export-pptx.ts), beside the native chart. Each in its label's colour.
 */
export function barRowIcons(
  d: BarRowsIn,
  box: { w: number; h: number }
): { name: string; x: number; y: number; px: number; colour: "--ink" | "--body" }[] {
  if (!d.icons) return [];
  return barLayout(d, box).rows.flatMap((row) =>
    row.icon
      ? [
          {
            name: row.icon,
            x: 0,
            y: row.mid - BAR_ICON_PX / 2,
            px: BAR_ICON_PX,
            colour: row.focus ? ("--ink" as const) : ("--body" as const),
          },
        ]
      : []
  );
}

/**
 * Bar rows on a .pptx slide, from the same layout as the page: the words and the track as the page sets them, and the
 * bars a native bar chart over the track (each value in its workbook, the scale the track's). A range's bar is its low
 * end, as its value is; the span past it is drawn over the chart as the page draws it.
 */
export function barRowsElements(d: BarRowsIn, box: { w: number; h: number }, at: Placing): El[] {
  const L = barLayout(d, box);
  const P = new Placer(at);
  const c = (v: string) => P.colour(v.replace(/^--/, ""));
  P.text(d.title, 0, 15, stepPx("s"), { bold: true, color: c("--muted") });
  const n = L.rows.length;
  for (const row of L.rows) {
    P.text(row.label, L.iconW, row.mid + L.labelSize * 0.35, L.labelSize, {
      bold: row.focus,
      color: c(row.focus ? "--ink" : "--body"),
    });
    P.rect(L.barX, row.mid - L.barH / 2, L.barW, L.barH, c("--track"));
  }
  if (n) {
    const rowH = (L.h - L.top) / n;
    // Bars run top to bottom on the page; a bar chart's first category is at its foot. The workbook holds each value at
    // the chart's scale (4.2 for USD 4.2 billion), as the unit line says it.
    const rows = [...L.rows].reverse();
    const scale = unitsOf(d.items.map((i) => i.value)).scale;
    // A gap is at most 500% of a bar (ST_GapAmount): a row taller than that (two bars in a tall slot) is split into an
    // odd number of bands, the bar in the middle one and the others empty, so the bar stays the track's thickness.
    const gapOf = (n: number) => Math.round((rowH / n / L.barH - 1) * 100);
    const bands = gapOf(1) <= 500 ? 1 : 2 * Math.ceil((Math.ceil(rowH / (6 * L.barH)) - 1) / 2) + 1;
    const pad = (bands - 1) / 2;
    const padded = <T>(each: (r: (typeof rows)[number]) => T, empty: T): T[] =>
      rows.flatMap((r) => [...Array<T>(pad).fill(empty), each(r), ...Array<T>(pad).fill(empty)]);
    P.chart(
      { x: L.barX, y: L.top, w: L.barW, h: L.h - L.top },
      {
        type: "bar",
        data: [
          {
            name: d.title,
            labels: padded((r) => r.label, ""),
            values: padded<number | null>((r) => r.value / scale, null) as number[],
          },
        ],
        options: {
          barDir: "bar",
          barGrouping: "clustered",
          barGapWidthPct: gapOf(bands),
          chartColors: padded((r) => hex(c(r.colour)), hex(c("--track"))),
          catAxisHidden: true,
          valAxisHidden: true,
          valAxisMinVal: L.lo / scale,
          // An axis whose ends are one value (every bar zero) is a span PowerPoint will not open: one unit wide instead.
          valAxisMaxVal: (L.hi > L.lo ? L.hi : L.lo + scale) / scale,
          valGridLine: { style: "none" },
          catGridLine: { style: "none" },
          showValue: false,
          showLegend: false,
          ...hiddenInk(c("--muted")),
        },
      }
    );
  }
  for (const row of L.rows) {
    if (row.range) {
      const top = row.mid - L.barH / 2;
      P.rect(
        L.barX + row.end,
        top,
        L.at(row.range.hi) - row.end,
        L.barH,
        mix(c(row.colour), c("--track"), 0.6)
      );
      P.rect(L.barX + L.at(row.range.hi) - 2, top - 4, 2, L.barH + 8, c(row.colour));
    }
    // The value large, its unit small after it, ending at the right edge.
    const ink = c(row.focus ? "--title" : "--muted");
    const baseline = row.mid + L.valueSize * 0.35;
    const unitW = row.part.unit ? measureIn(slidesKit().font, row.part.unit, L.unitSize, 400) : 0;
    if (row.part.unit)
      P.text(row.part.unit, L.w, baseline, L.unitSize, { anchor: "end", color: ink });
    P.text(row.part.num, L.w - unitW, baseline, L.valueSize, {
      anchor: "end",
      bold: true,
      color: ink,
    });
  }
  if (L.gap)
    P.text(L.gap.text, L.gap.x, L.gap.y, L.gap.inRow ? L.labelSize : stepPx("s"), {
      anchor: L.gap.inRow ? "start" : "end",
      bold: true,
      color: c("--muted"),
    });
  if (L.lo < 0) P.line(L.barX + L.zero, L.top - 4, L.barX + L.zero, L.h, c("--rule"), 1);
  return P.els;
}
