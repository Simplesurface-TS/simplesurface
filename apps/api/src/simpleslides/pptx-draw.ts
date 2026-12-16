/**
 * Laid-out elements (the design library's SlideLayout elements, in points) drawn onto a pptxgenjs slide: text boxes carry
 * the paragraph at the measured widths with exact line spacing, charts are native charts with their data and the
 * layout's plot area, tables are native tables, frameworks are shapes and text boxes. Icons are Lucide's own SVGs
 * recoloured (lucide-static), so nothing needs a browser. simpleslides' .pptx (export-pptx.ts) draws its native charts
 * and the words around them with these; the old builder (slide-maker/pptx.ts) draws its whole pages with them.
 *
 * Deterministic: the same elements give the same shapes.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type pptxgenModule from "pptxgenjs";
import {
  DEFAULT_SLIDE_FONT,
  DONUT_LEGEND_GAP,
  hex,
  type ChartXml,
  type DrawEl,
  type El,
  type TableEl,
  type TextEl,
  type TextRun,
} from "@simplesurface/shared/design";

type Pres = InstanceType<typeof pptxgenModule>;
type Slide = ReturnType<Pres["addSlide"]>;

const I = (pt: number) => pt / 72;
/**
 * The font the slide being drawn is set in: the one drawElements is given (the layout's, the slide theme's,
 * skill:design/theme; Arial when the layout names none). Set around each call; drawing a slide is synchronous, so two
 * decks never mix.
 */
let FONT = DEFAULT_SLIDE_FONT;

/* ── Icons ─────────────────────────────────────────────────────────── */

const require = createRequire(import.meta.url);
let iconDir: string | null | undefined;
const svgCache = new Map<string, string | null>();

/** A Lucide icon recoloured, as an SVG data URI; null when it is not a Lucide icon. */
function iconSvg(name: string, color: string): string | null {
  if (!/^[a-z0-9-]+$/.test(name)) return null;
  if (iconDir === undefined) {
    try {
      iconDir = path.join(path.dirname(require.resolve("lucide-static/package.json")), "icons");
    } catch {
      iconDir = null;
    }
  }
  if (!iconDir) return null;
  if (!svgCache.has(name)) {
    try {
      svgCache.set(name, readFileSync(path.join(iconDir, `${name}.svg`), "utf8"));
    } catch {
      svgCache.set(name, null);
    }
  }
  const svg = svgCache.get(name);
  if (!svg) return null;
  const c = `#${hex(color)}`;
  const out = svg
    .replace(/stroke="currentColor"/g, `stroke="${c}"`)
    .replace(/fill="currentColor"/g, `fill="${c}"`);
  return `data:image/svg+xml;base64,${Buffer.from(out).toString("base64")}`;
}

/* ── Elements ──────────────────────────────────────────────────────── */

function runsOf(runs: TextRun[], el: { size: number; color: string; font?: string }) {
  const face = el.font ?? FONT;
  return runs.map((r) => ({
    text: r.text,
    options: { bold: r.bold, color: hex(r.color ?? el.color), fontFace: face, fontSize: el.size },
  }));
}

function text(slide: Slide, el: TextEl) {
  if (!el.runs.length || !el.runs.some((r) => r.text.trim())) return;
  slide.addText(runsOf(el.runs, el), {
    x: I(el.box.x),
    y: I(el.box.y),
    w: I(el.box.w),
    h: I(Math.max(el.box.h, el.lines.length * el.lineHeight)),
    margin: 0,
    valign: el.valign,
    align: el.align,
    // A lab frame's title names its own typeface (the template's heading font); every other text is the slide's.
    fontFace: el.font ?? FONT,
    fontSize: el.size,
    color: hex(el.color),
    italic: !!el.italic,
    lineSpacing: el.lineHeight,
    ...(el.tracking ? { charSpacing: el.tracking } : {}),
    wrap: true,
    fit: "none",
  });
}

function line(slide: Slide, e: Extract<DrawEl, { kind: "line" }>) {
  slide.addShape("line", {
    x: I(Math.min(e.x1, e.x2)),
    y: I(Math.min(e.y1, e.y2)),
    w: I(Math.abs(e.x2 - e.x1)),
    h: I(Math.abs(e.y2 - e.y1)),
    flipH: e.x2 < e.x1,
    flipV: e.y2 < e.y1,
    line: {
      color: hex(e.color),
      width: e.width,
      dashType: e.dash ? "dash" : "solid",
      ...(e.arrow ? { endArrowType: "triangle" as const } : {}),
      ...(e.arrow === "both" ? { beginArrowType: "triangle" as const } : {}),
    },
  });
}

const SHAPE = {
  chevron: "chevron",
  homePlate: "homePlate",
  triangle: "triangle",
  downTriangle: "triangle",
  diamond: "diamond",
} as const;

function table(slide: Slide, e: TableEl) {
  const rows = e.rows.map((row) =>
    row.cells.map((c) => ({
      text: runsOf(c.lines.length ? c.runs : [], { size: c.size, color: c.color }),
      options: {
        fontFace: FONT,
        fontSize: c.size,
        color: hex(c.color),
        align: c.align,
        valign: "middle" as const,
        margin: [1, e.pad, 1, e.pad] as [number, number, number, number],
        ...(c.fill ? { fill: { color: hex(c.fill) } } : {}),
        border: [
          { type: "none" as const },
          { type: "none" as const },
          { type: "solid" as const, color: hex(row.rule.color), pt: row.rule.width },
          { type: "none" as const },
        ],
      },
    }))
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slide.addTable(rows as any, {
    x: I(e.box.x),
    y: I(e.box.y),
    w: I(e.box.w),
    colW: e.cols.map(I),
    rowH: e.rows.map((r) => I(r.h)),
    autoPage: false,
  });
}

/**
 * A chart's options within the schema's ranges, whatever block wrote them: a bar gap of 0–500% (ST_GapAmount) and an
 * overlap of −100–100% (ST_Overlap). pptxgenjs lets a gap up to 1000 through, and PowerPoint then won't open the file
 * (a 2-bar ranked bar wrote 558, 14 Nov).
 */
export function schemaOptions(options: object): object {
  const o = { ...(options as Record<string, unknown>) };
  const clamp = (key: string, lo: number, hi: number) => {
    const v = o[key];
    if (typeof v === "number" && Number.isFinite(v)) o[key] = Math.min(hi, Math.max(lo, v));
  };
  clamp("barGapWidthPct", 0, 500);
  clamp("barOverlapPct", -100, 100);
  return o;
}

/** The name a chart's frame carries when its part needs what PptxGenJS cannot write (ChartXml), read back by chartXmlOf. */
const CHART_XML = "ss-chart ";

/** A chart frame's name for its ChartXml. */
export const chartXmlName = (x: ChartXml): string => `${CHART_XML}${JSON.stringify(x)}`;

/** The ChartXml a chart frame's name carries (its XML attribute, as written), or null when it carries none. */
export function chartXmlOf(name: string): ChartXml | null {
  // As PptxGenJS escapes it (a bubble's point names can hold any of these), `&amp;` last.
  const raw = name
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  if (!raw.startsWith(CHART_XML)) return null;
  try {
    return JSON.parse(raw.slice(CHART_XML.length)) as ChartXml;
  } catch {
    return null;
  }
}

/**
 * A written chart part with its ChartXml set: the categories' crossing, the bar labels' place, the legend's box, a
 * scatter's point names in the chart's label text, a bubble chart's point names, each series' line width.
 */
export function withChartXml(xml: string, x: ChartXml): string {
  let out = xml;
  if (x.crossBetween)
    out = out.replace(
      /<c:crossBetween val="[^"]*"\/>/g,
      `<c:crossBetween val="${x.crossBetween}"/>`
    );
  // Each bar group's value labels, series and chart alike, placed past the bar's end where the file names no place.
  const pos = x.labelPos;
  if (pos)
    out = out.replace(/<c:barChart>[\s\S]*?<\/c:barChart>/g, (bars) =>
      bars.replace(/<c:dLbls>[\s\S]*?<\/c:dLbls>/g, (lbls) =>
        lbls.includes("<c:dLblPos ")
          ? lbls
          : lbls.replace(/(\s*)<c:showLegendKey /, `$1<c:dLblPos val="${pos}"/>$1<c:showLegendKey `)
      )
    );
  const lg = x.legend;
  if (lg) {
    const v = (n: number) => +n.toFixed(4);
    out = out.replace(
      /(<c:legend>\s*<c:legendPos val="[^"]*"\/>)/,
      `$1<c:layout><c:manualLayout><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="${v(lg.x)}"/><c:y val="${v(lg.y)}"/></c:manualLayout></c:layout>`
    );
  }
  if (x.pointLabels)
    out = out.replace(/<c:scatterChart>[\s\S]*?<\/c:scatterChart>/g, (group) => {
      // The chart's own label text: the run properties of its data labels (the group's dLbls that carry a txPr).
      const own = /<c:txPr>[\s\S]*?(<a:defRPr\b[^>]*[^/]>[\s\S]*?<\/a:defRPr>)/.exec(group)?.[1];
      return own
        ? group.replace(/<c:dLbl>[\s\S]*?<\/c:dLbl>/g, (lbl) =>
            lbl.replace("<a:defRPr/>", () => own)
          )
        : group;
    });
  if (x.bubbleNames?.some((s) => s.some((n) => n !== "")))
    out = out.replace(/<c:bubbleChart>[\s\S]*?<\/c:bubbleChart>/g, (group) =>
      bubbleLabels(group, x.bubbleNames!)
    );
  const widths = x.lineWidths;
  if (widths) {
    let i = 0;
    out = out.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => {
      const w = widths[i++];
      return w === undefined
        ? ser
        : ser.replace(/<a:ln w="\d+"/, `<a:ln w="${Math.round(w * 12700)}"`);
    });
  }
  return out;
}

const xmlText = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * colour-gaps: a bubble chart group with each named point's name as its label, as the page draws it beside the bubble.
 * PptxGenJS writes only the group's data labels (its `<c:dLbls>` after the series, holding the chart's label text and
 * place); each series gets its own `<c:dLbls>` (before its x values, where the schema puts it) with a `<c:dLbl>` per
 * named point in that text and place, and shows nothing for a point it does not name. A group with no label text is
 * left as it is.
 */
function bubbleLabels(group: string, names: string[][]): string {
  // The group's own data labels follow its last series.
  const tail = group.slice(group.lastIndexOf("</c:ser>"));
  const own = /<c:dLbls>[\s\S]*?<c:txPr>[\s\S]*?(<a:defRPr\b[^>]*[^/]>[\s\S]*?<\/a:defRPr>)/.exec(
    tail
  )?.[1];
  if (!own) return group;
  const pos = /<c:dLbls>[\s\S]*?(<c:dLblPos val="[^"]*"\/>)/.exec(tail)?.[1] ?? "";
  const none =
    '<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/>' +
    '<c:showPercent val="0"/><c:showBubbleSize val="0"/>';
  let i = 0;
  return group.replace(/<c:ser>[\s\S]*?<\/c:ser>/g, (ser) => {
    const named = (names[i++] ?? []).flatMap((n, idx) =>
      n === ""
        ? []
        : [
            `<c:dLbl><c:idx val="${idx}"/><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr>${own}</a:pPr>` +
              `<a:r><a:rPr lang="en-US"/><a:t>${xmlText(n)}</a:t></a:r></a:p></c:rich></c:tx>` +
              `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${pos}${none}</c:dLbl>`,
          ]
    );
    return named.length && ser.includes("<c:xVal>")
      ? ser.replace("<c:xVal>", () => `<c:dLbls>${named.join("")}${none}</c:dLbls><c:xVal>`)
      : ser;
  });
}

/**
 * Whether the slide being drawn sets what only the written chart part can carry (a clustered bar's labels past its end,
 * ChartXml `labelPos`; a doughnut's legend beside its ring, `legend`): only a file whose chart parts are finished with
 * their ChartXml (drawElements `chartXml`). The old builder writes none, so its files stay as they were.
 */
let XML_PASS = false;

/**
 * A clustered bar or column chart that shows its values past each bar's end (`outEnd`). PptxGenJS allows only ctr,
 * inBase and inEnd on a clustered bar and drops `outEnd` from the file, so it is set on the written part (ChartXml).
 */
function labelsPastEnd(spec: Extract<El, { kind: "chart" }>["spec"]): boolean {
  // A chart of two kinds is left as it is: PptxGenJS checks a label place only on a chart of one kind (its options an
  // array for two), so a group's own "outEnd" is written, and the place would land on every bar group of the part.
  if (spec.groups) return false;
  const o = spec.options as {
    barGrouping?: unknown;
    showValue?: unknown;
    dataLabelPosition?: unknown;
  };
  return (
    spec.type === "bar" &&
    !!o.showValue &&
    o.dataLabelPosition === "outEnd" &&
    (o.barGrouping ?? "clustered") === "clustered"
  );
}

/**
 * A scatter chart that names its points (each point's label, a per-point `<c:dLbl>` in the file): its labels
 * take the chart's label text on the written part (ChartXml `pointLabels`).
 */
function pointNames(spec: Extract<El, { kind: "chart" }>["spec"]): boolean {
  return spec.type === "scatter" && spec.data.some((d) => !!d.labels?.some((l) => l !== ""));
}

/**
 * colour-gaps: a bubble chart's point names, by bubble series (its series past the x values) and point, for the written
 * part (ChartXml `bubbleNames`); undefined for any other chart, or a bubble chart that names no point.
 */
function bubbleNames(spec: Extract<El, { kind: "chart" }>["spec"]): string[][] | undefined {
  if (spec.type !== "bubble") return undefined;
  const names = spec.data.slice(1).map((d) => d.labels ?? []);
  return names.some((s) => s.some((n) => n !== "")) ? names : undefined;
}

/** An editor's legend row, as a share of its text size (one line and the gap to the next). */
const LEGEND_ROW = 1.5;

/**
 * A doughnut's right-hand legend beside its ring, where the page draws it (charts.ts donut: DONUT_LEGEND_GAP past the
 * ring), its rows centred on the ring's middle: the corner as fractions of the chart's box. Only the corner: given a
 * size, LibreOffice spreads the entries across it in a row. None for any other chart, or a legend placed elsewhere.
 */
function legendBeside(e: Extract<El, { kind: "chart" }>): ChartXml["legend"] {
  const o = e.spec.options as {
    showLegend?: unknown;
    legendPos?: unknown;
    legendFontSize?: unknown;
  };
  if (e.spec.type !== "doughnut" || !o.showLegend || o.legendPos !== "r") return undefined;
  const { box, plot } = e;
  const x = plot.x + plot.w + DONUT_LEGEND_GAP;
  if (box.w <= 0 || box.h <= 0 || x >= box.x + box.w) return undefined;
  const size = typeof o.legendFontSize === "number" ? o.legendFontSize : 10;
  const rows = e.spec.data[0]?.labels?.length ?? 0;
  const y = Math.max(plot.y, plot.y + plot.h / 2 - (rows * size * LEGEND_ROW) / 2);
  return { x: (x - box.x) / box.w, y: (y - box.y) / box.h };
}

function chart(slide: Slide, e: Extract<El, { kind: "chart" }>) {
  // Copies: PptxGenJS marks the series it is given.
  const data = e.spec.data.map((d) =>
    (e.spec.type === "scatter" || e.spec.type === "bubble") && d.labels
      ? { ...d, labels: [d.labels] }
      : { ...d }
  );
  const legend = XML_PASS ? legendBeside(e) : undefined;
  const pastEnd = XML_PASS && labelsPastEnd(e.spec);
  const named = XML_PASS && pointNames(e.spec);
  const bubbles = XML_PASS ? bubbleNames(e.spec) : undefined;
  const xml: ChartXml | undefined =
    pastEnd || legend || named || bubbles
      ? {
          ...e.spec.xml,
          ...(pastEnd ? { labelPos: "outEnd" as const } : {}),
          ...(legend ? { legend } : {}),
          ...(named ? { pointLabels: true as const } : {}),
          ...(bubbles ? { bubbleNames: bubbles } : {}),
        }
      : e.spec.xml;
  const place = {
    ...(xml ? { objectName: chartXmlName(xml) } : {}),
    x: I(e.box.x),
    y: I(e.box.y),
    w: I(e.box.w),
    h: I(e.box.h),
    layout: {
      x: (e.plot.x - e.box.x) / e.box.w,
      y: (e.plot.y - e.box.y) / e.box.h,
      w: e.plot.w / e.box.w,
      h: e.plot.h / e.box.h,
    },
  };
  const options = { ...schemaOptions(e.spec.options as object), ...place };
  // A chart of two kinds (a combo): PptxGenJS's array form, one chart in the file with a group per kind.
  const groups = e.spec.groups?.map((g) => ({
    type: g.type,
    data: g.data.map((d) => ({ ...d })),
    options: schemaOptions(g.options),
  }));
  // The array form takes the options where the series would go.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (groups) slide.addChart(groups as any, options as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  else slide.addChart(e.spec.type as any, data as any, options);
}

function draw(slide: Slide, els: El[]) {
  for (const e of els) {
    switch (e.kind) {
      case "text":
        text(slide, e);
        break;
      case "rect":
        slide.addShape(e.radius ? "roundRect" : "rect", {
          x: I(e.box.x),
          y: I(e.box.y),
          w: I(Math.max(0.01, e.box.w)),
          h: I(Math.max(0.01, e.box.h)),
          fill: e.fill ? { color: hex(e.fill) } : { type: "none" },
          line: e.stroke
            ? {
                color: hex(e.stroke),
                width: e.strokeWidth ?? 0.75,
                dashType: e.dash ? "dash" : "solid",
              }
            : { type: "none" },
          ...(e.radius ? { rectRadius: I(e.radius) } : {}),
        } as never);
        break;
      case "ellipse":
        slide.addShape("ellipse", {
          x: I(e.box.x),
          y: I(e.box.y),
          w: I(e.box.w),
          h: I(e.box.h),
          fill: e.fill ? { color: hex(e.fill) } : { type: "none" },
          line: e.stroke
            ? { color: hex(e.stroke), width: e.strokeWidth ?? 0.75 }
            : { type: "none" },
        } as never);
        break;
      case "line":
        line(slide, e);
        break;
      case "shape":
        slide.addShape(SHAPE[e.shape], {
          x: I(e.box.x),
          y: I(e.box.y),
          w: I(e.box.w),
          h: I(e.box.h),
          fill: { color: hex(e.fill) },
          line: { type: "none" },
          ...(e.shape === "downTriangle" ? { flipV: true } : {}),
          ...(e.rotate ? { rotate: e.rotate } : {}),
        } as never);
        break;
      case "icon": {
        const data = iconSvg(e.name, e.color);
        if (data)
          slide.addImage({ data, x: I(e.box.x), y: I(e.box.y), w: I(e.box.w), h: I(e.box.h) });
        break;
      }
      case "path":
        // Screen only: the marks inside a native chart.
        break;
      case "chart":
        chart(slide, e);
        break;
      case "table":
        table(slide, e);
        break;
    }
  }
}

/**
 * Laid-out elements (points) onto a slide, set in `font`: a simpleslides deck's native charts and the words around them
 * (export-pptx.ts), or a whole page of the old builder (slide-maker/pptx.ts buildPptx).
 */
export function drawElements(
  slide: Slide,
  els: El[],
  font: string,
  /** The file is finished by a pass that writes each chart's ChartXml (simpleslides export-pptx.ts finish). */
  opts: { chartXml?: true } = {}
): void {
  const was = { font: FONT, xmlPass: XML_PASS };
  FONT = font;
  XML_PASS = !!opts.chartXml;
  try {
    draw(slide, els);
  } finally {
    FONT = was.font;
    XML_PASS = was.xmlPass;
  }
}
