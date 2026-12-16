/**
 * The design library v1 (DESIGN-LIBRARY §3.3, §4, §5, §6): 5 skeletons and 15 blocks, each with
 * the line the model sees (intent, needs, capacity, where it fits, when not to use it) and what
 * code keeps (the data-shape rule it checks, the .pptx primitive, geometry, text specs, blueprint
 * hints, the drawing function). Pure data; the checks (checks.ts) read their limits from `SHAPE`,
 * so each limit is written once.
 */

import type { RegionId } from "./geometry.js";
import type { BlockType, SkeletonId } from "./storyboard.js";

/* ── The limits code checks (V5), one place ────────────────────────── */

type Range = readonly [number, number];

export const SHAPE = {
  column: { series: [1, 3] as Range, points: [2, 12] as Range, labelChars: 16 },
  bar_ranked: { items: [2, 12] as Range, labelWords: 6 },
  stacked: { labels: [2, 10] as Range, series: [2, 6] as Range, labelsBelow: 0.04 },
  line: { series: [1, 4] as Range, points: [5, 40] as Range, markersUpTo: 12, valuesUpTo: 8 },
  donut: { parts: [2, 5] as Range, minShare: 0.05, tolerance: 0.01 },
  waterfall: { steps: [2, 8] as Range, tolerance: 0.01 },
  scatter: { items: [4, 12] as Range },
  area: { labels: [3, 20] as Range, series: [2, 5] as Range },
  combo: { labels: [2, 12] as Range, bars: [1, 2] as Range },
  table: {
    rows: [2, 8] as Range,
    /** Columns in all, the row labels' column included, by the region the table sits in. */
    columns: { full: 6, two_thirds: 5, half: 3, one_third: 2 } as Record<RegionId, number>,
    textWords: 6,
  },
  kpi_tiles: { tiles: [2, 6] as Range },
  points: { items: [2, 6] as Range, halfMax: 3 },
  two_sided: { perSide: [2, 5] as Range },
  timeline: { events: [3, 8] as Range, twoThirdsMax: 5 },
  flow: { stages: [3, 6] as Range, twoThirdsMax: 4 },
  matrix_2x2: { perQuadrant: [0, 4] as Range },
  profile: { figures: [1, 4] as Range, facts: [1, 4] as Range },
} as const satisfies Record<BlockType, unknown>;

/**
 * Word limits the model aims inside (a skill states them; code checks them with the fit, V6). The headline's is an aim
 * only: code holds a headline to its two lines, not to a word count, so a title the analyst signed off that fits is
 * built as written (sprint B, 10 Nov).
 */
export const WORDS = {
  headline: 18,
  takeawayLead: 4,
  takeaway: 18,
  takeawaysTotal: 70,
  sowhat: 13,
  note: 20,
  findingLead: 6,
  finding: 24,
  lede: 16,
} as const;

/** The icons a storyboard may name (§7): all are Lucide icons. */
export const ICONS = [
  "trending-up",
  "trending-down",
  "factory",
  "truck",
  "ship",
  "package",
  "warehouse",
  "globe",
  "landmark",
  "scale",
  "gavel",
  "coins",
  "banknote",
  "percent",
  "zap",
  "battery",
  "fuel",
  "droplets",
  "leaf",
  "recycle",
  "cpu",
  "wrench",
  "flask-conical",
  "users",
  "building-2",
  "store",
  "shopping-cart",
  "handshake",
  "shield-alert",
  "triangle-alert",
  "target",
  "lightbulb",
  "rocket",
  "gauge",
  "calendar",
  "map-pin",
] as const;
export type IconName = (typeof ICONS)[number];
export const isIcon = (s: string): s is IconName => (ICONS as readonly string[]).includes(s);

/* ── Blueprint hints (§6): which blocks each section is likely to use ─ */

export type ReportType = "market" | "category" | "country";

export const HINTS: Record<ReportType, Record<string, BlockType[]>> = {
  market: {
    "market-size": ["column", "kpi_tiles", "line"],
    "drivers-constraints": ["two_sided", "kpi_tiles", "points"],
    "product-segments": ["bar_ranked", "donut", "stacked", "scatter"],
    "end-use-segments": ["donut", "bar_ranked", "stacked", "points"],
    "regional-split": ["bar_ranked", "table"],
    prices: ["line", "table", "column"],
    "competitive-landscape": ["bar_ranked", "stacked", "table"],
    "company-profiles": ["profile", "table"],
    "value-chain": ["flow", "waterfall", "donut"],
    technology: ["stacked", "points", "table"],
    distribution: ["bar_ranked", "donut", "points", "kpi_tiles"],
    "policy-regulation": ["timeline", "table", "points"],
    trade: ["column", "bar_ranked", "line"],
    investment: ["table", "timeline", "kpi_tiles"],
    outlook: ["column", "kpi_tiles", "two_sided"],
  },
  category: {
    "category-overview": ["kpi_tiles", "column", "points"],
    "demand-drivers": ["donut", "bar_ranked", "two_sided", "points"],
    "supply-capacity": ["bar_ranked", "column", "timeline"],
    "cost-structure": ["waterfall", "donut", "stacked"],
    "input-prices": ["line", "table"],
    "price-trends": ["line", "table", "column"],
    "price-outlook": ["line", "two_sided", "table"],
    "pricing-models": ["table", "two_sided", "points"],
    "supplier-landscape": ["bar_ranked", "table", "matrix_2x2"],
    "supplier-profiles": ["profile", "table"],
    "trade-flows": ["bar_ranked", "column", "table"],
    "sourcing-strategy": ["matrix_2x2", "points", "table"],
    "supply-risks": ["table", "matrix_2x2", "two_sided"],
    sustainability: ["points", "timeline", "kpi_tiles"],
  },
  country: {
    economy: ["kpi_tiles", "column", "line", "table"],
    "public-finances": ["column", "kpi_tiles", "line"],
    "population-labour": ["kpi_tiles", "column", "points"],
    "sector-size": ["column", "kpi_tiles", "line"],
    "sector-structure": ["donut", "bar_ranked", "stacked", "table"],
    "policy-regulation": ["timeline", "points", "table"],
    trade: ["column", "bar_ranked", "stacked"],
    investment: ["column", "bar_ranked", "table"],
    "key-players": ["bar_ranked", "table", "profile"],
    infrastructure: ["points", "kpi_tiles", "timeline"],
    "business-environment": ["points", "table", "two_sided"],
    risks: ["table", "matrix_2x2", "kpi_tiles"],
    outlook: ["kpi_tiles", "column", "two_sided"],
  },
};

/** The report type whose blueprint names most of these sections (null when none does). */
export function reportTypeOf(sectionIds: readonly string[]): ReportType | null {
  let best: ReportType | null = null;
  let bestN = 0;
  for (const t of Object.keys(HINTS) as ReportType[]) {
    const n = sectionIds.filter((id) => id in HINTS[t]).length;
    if (n > bestN) [best, bestN] = [t, n];
  }
  return best;
}

function hintsFor(block: BlockType): Record<ReportType, string[]> {
  const out = { market: [], category: [], country: [] } as Record<ReportType, string[]>;
  for (const t of Object.keys(HINTS) as ReportType[])
    for (const [section, blocks] of Object.entries(HINTS[t]))
      if (blocks.includes(block)) out[t].push(section);
  return out;
}

/* ── The entries ───────────────────────────────────────────────────── */

export interface TextSpec {
  font: "Arial";
  pt: number;
  bold?: boolean;
  lines: number;
}

export interface BlockEntry {
  id: BlockType;
  kind: "block";
  model: {
    intent: string[];
    needs: string;
    capacity: { items: Range; series?: Range; words: Record<string, number> };
    fits: RegionId[];
    dont_use_when: string[];
    /** The one line the menu shows (§7). */
    menu: string;
  };
  code: {
    shape: (typeof SHAPE)[BlockType];
    pptx: { primitive: string; type?: string; options?: Record<string, unknown> };
    geometry: { min_w_in: number; min_h_in: number; header: boolean };
    text: Record<string, TextSpec>;
    hints: Record<ReportType, string[]>;
    draw: string;
    status: "v1";
  };
}

export interface SkeletonEntry {
  id: SkeletonId;
  kind: "skeleton";
  model: {
    intent: string;
    needs: string;
    capacity: Record<string, Range | number>;
    dont_use_when: string[];
    menu: string;
  };
  code: {
    regions: string;
    text: Record<string, TextSpec>;
    draw: string;
    status: "v1";
  };
}

const arial = (pt: number, lines: number, bold = false): TextSpec => ({
  font: "Arial",
  pt,
  lines,
  ...(bold ? { bold } : {}),
});

const DRAW = "packages/shared/src/design/layout.ts (geometry) → apps/web/components/slide-design";

function block(
  id: BlockType,
  model: BlockEntry["model"],
  pptx: BlockEntry["code"]["pptx"],
  geometry: BlockEntry["code"]["geometry"],
  text: Record<string, TextSpec>
): BlockEntry {
  return {
    id,
    kind: "block",
    model,
    code: { shape: SHAPE[id], pptx, geometry, text, hints: hintsFor(id), draw: DRAW, status: "v1" },
  };
}

export const BLOCKS: Record<BlockType, BlockEntry> = {
  column: block(
    "column",
    {
      intent: ["change_over_time", "magnitude"],
      needs:
        "one measure across ordered periods or a few groups; a 2nd or 3rd series in the same unit",
      capacity: {
        items: SHAPE.column.points,
        series: SHAPE.column.series,
        words: { title: 8, label_chars: 16, series_name: 4 },
      },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: [
        "labels longer than 16 characters -> bar_ranked",
        "more than 12 periods -> line",
        "parts of one whole at one time -> donut or bar_ranked",
      ],
      menu: "column | change over time, size | one measure over periods/groups | 2-12 pts, <=3 series, labels <=16 chars | long labels",
    },
    {
      primitive: "addChart",
      type: "bar",
      options: {
        barDir: "col",
        barGrouping: "clustered",
        showValue: true,
        dataLabelPosition: "outEnd",
        valAxisHidden: true,
        valAxisMinVal: 0,
        catAxisLabelRotate: 0,
        layout: "fixed plot area",
      },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    { label: arial(10, 2), data_label: arial(10, 1), title: arial(12, 1, true) }
  ),
  bar_ranked: block(
    "bar_ranked",
    {
      intent: ["ranking", "magnitude"],
      needs: "one measure across items at one time",
      capacity: { items: SHAPE.bar_ranked.items, words: { title: 8, label: 6 } },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: ["items have a natural order, such as years -> column"],
      menu: "bar_ranked | ranking | one measure across items, one time | 2-12 bars, labels <=6 words | items in time order",
    },
    {
      primitive: "addChart",
      type: "bar",
      options: { barDir: "bar", showValue: true, dataLabelPosition: "outEnd", valAxisHidden: true },
    },
    { min_w_in: 5.83, min_h_in: 2.6, header: true },
    { label: arial(10, 2), data_label: arial(10, 1), title: arial(12, 1, true) }
  ),
  stacked: block(
    "stacked",
    {
      intent: ["part_to_whole", "change_over_time"],
      needs: "parts of a total across periods or groups; percent for a mix shift",
      capacity: {
        items: SHAPE.stacked.labels,
        series: SHAPE.stacked.series,
        words: { title: 8, part: 4 },
      },
      fits: ["full", "two_thirds"],
      dont_use_when: ["one period only -> donut or bar_ranked"],
      menu: "stacked | parts of a total over time; percent:true = mix shift | parts x periods | 2-6 parts x 2-10 bars | one period",
    },
    {
      primitive: "addChart",
      type: "bar",
      options: {
        barDir: "col",
        barGrouping: "stacked|percentStacked",
        dataLabelPosition: "ctr",
        showLegend: true,
        legendPos: "t",
      },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    {
      label: arial(10, 2),
      segment_label: arial(10, 1),
      legend: arial(10, 1),
      title: arial(12, 1, true),
    }
  ),
  line: block(
    "line",
    {
      intent: ["change_over_time"],
      needs: "1-4 series over 5 or more ordered periods",
      capacity: {
        items: SHAPE.line.points,
        series: SHAPE.line.series,
        words: { title: 8, series_name: 4 },
      },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: ["fewer than 5 periods -> column"],
      menu: "line | trend | 1-4 series over >=5 periods | <=40 pts | <5 periods",
    },
    {
      primitive: "addChart",
      type: "line",
      options: { lineSize: 2, lineDataSymbol: "circle", valGridLine: "light", legendPos: "t" },
    },
    { min_w_in: 5.83, min_h_in: 2.6, header: true },
    { axis: arial(10, 1), legend: arial(10, 1), title: arial(12, 1, true) }
  ),
  donut: block(
    "donut",
    {
      intent: ["part_to_whole"],
      needs: "one whole at one time, parts at least 5% each",
      capacity: { items: SHAPE.donut.parts, words: { title: 8, part: 4 } },
      fits: ["two_thirds", "half", "one_third"],
      dont_use_when: [
        "parts don't add up",
        "more than 5 parts",
        "comparing periods -> stacked with percent",
      ],
      menu: "donut | parts of ONE whole | parts adding to 100%, each >=5% | 2-5 parts | anything else -> bar_ranked",
    },
    {
      primitive: "addChart",
      type: "doughnut",
      options: { holeSize: 55, showValue: true, legendPos: "r" },
    },
    { min_w_in: 3.75, min_h_in: 2.4, header: true },
    { legend: arial(10, 2), centre: arial(16, 1, true), title: arial(12, 1, true) }
  ),
  waterfall: block(
    "waterfall",
    {
      intent: ["flow", "part_to_whole"],
      needs: "a start, signed steps and an end (cost build-up, growth split)",
      capacity: { items: SHAPE.waterfall.steps, words: { title: 8, step: 4 } },
      fits: ["full", "two_thirds"],
      dont_use_when: ["steps don't sum to the end"],
      menu: "waterfall | bridge start -> end | start, steps with up/down, end | 2-8 steps | steps don't add up",
    },
    {
      primitive: "addChart",
      type: "bar",
      options: { barGrouping: "stacked", base: "invisible series", connectors: "addShape line" },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    { label: arial(10, 2), data_label: arial(10, 1), title: arial(12, 1, true) }
  ),
  scatter: block(
    "scatter",
    {
      intent: ["correlation"],
      needs: "two measures for each of several items (+ an optional size)",
      capacity: { items: SHAPE.scatter.items, words: { title: 8, axis_title: 5, point: 3 } },
      fits: ["full", "two_thirds"],
      dont_use_when: ["only one measure per item"],
      menu: "scatter | relationship | 2 measures per item | 4-12 items | one measure only",
    },
    {
      primitive: "addChart",
      type: "scatter|bubble",
      options: { dataLabelFormatScatter: "custom" },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    { axis: arial(10, 1), point: arial(10, 1), title: arial(12, 1, true) }
  ),
  area: block(
    "area",
    {
      intent: ["part_to_whole", "change_over_time"],
      needs: "parts of a total across many periods, in one unit",
      capacity: {
        items: SHAPE.area.labels,
        series: SHAPE.area.series,
        words: { title: 8, part: 4 },
      },
      fits: ["full", "two_thirds"],
      dont_use_when: ["a few periods only -> stacked", "parts that are not in one unit"],
      menu: "area | parts of a total over many periods | parts x periods | 2-5 parts x 3-20 periods | few periods",
    },
    {
      primitive: "addChart",
      type: "area",
      options: { barGrouping: "stacked", showLegend: true, legendPos: "t" },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    { label: arial(10, 1), legend: arial(10, 1), title: arial(12, 1, true) }
  ),
  combo: block(
    "combo",
    {
      intent: ["change_over_time", "magnitude"],
      needs: "two measures of the same periods: an amount as columns, a rate or share as a line",
      capacity: {
        items: SHAPE.combo.labels,
        series: SHAPE.combo.bars,
        words: { title: 8, series: 4 },
      },
      fits: ["full", "two_thirds"],
      dont_use_when: ["one measure only -> column or line"],
      menu: "combo | an amount and a rate over the same periods | 1-2 column series + 1 line | 2-12 periods | one measure",
    },
    {
      primitive: "addChart",
      type: "bar+line",
      options: { secondaryValAxis: true, secondaryCatAxis: true, showLegend: true, legendPos: "t" },
    },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    {
      label: arial(10, 1),
      axis: arial(10, 1),
      legend: arial(10, 1),
      title: arial(12, 1, true),
    }
  ),
  table: block(
    "table",
    {
      intent: ["options", "magnitude"],
      needs: "attributes of several items side by side: numbers, short text, ratings, trends",
      capacity: { items: SHAPE.table.rows, words: { title: 8, column: 3, row_label: 6, cell: 6 } },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: ["a chart shows it (one measure)"],
      menu: "table | attributes side by side | numbers, text <=6 words, High/Medium/Low, up/down/flat | <=8 rows x 6 cols | one measure (chart it)",
    },
    { primitive: "addTable", options: { colW: "measured", rowH: "measured", autoPage: false } },
    { min_w_in: 5.83, min_h_in: 1.6, header: true },
    {
      header: arial(10, 2, true),
      cell: arial(11, 2),
      dense_cell: arial(10, 2),
      title: arial(12, 1, true),
    }
  ),
  kpi_tiles: block(
    "kpi_tiles",
    {
      intent: ["kpi"],
      needs: "2-6 headline figures, each with a label",
      capacity: { items: SHAPE.kpi_tiles.tiles, words: { label: 6, label_three_across: 12 } },
      fits: ["full", "two_thirds", "half", "one_third"],
      dont_use_when: ["a series of the same measure -> chart it"],
      menu: "kpi_tiles | headline figures | 2-6 numbers + labels <=6 words | 2-6 | a series (chart it)",
    },
    { primitive: "addShape+addText", type: "rect with a 3 pt accent bar" },
    { min_w_in: 3.75, min_h_in: 1.2, header: false },
    { value: arial(28, 1, true), label: arial(10, 2), delta: arial(10, 1) }
  ),
  points: block(
    "points",
    {
      intent: ["list"],
      needs: "2-6 parallel points, each with an icon, a heading and a line",
      capacity: { items: SHAPE.points.items, words: { heading: 6, text: 24 } },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: ["the points are two opposing sides -> two_sided"],
      menu: "points | parallel points | icon + heading <=6 + text <=24 | 2-6 | two opposing sides",
    },
    { primitive: "addImage+addText", type: "icon PNG, heading and text boxes on a tint rect" },
    { min_w_in: 5.83, min_h_in: 2.0, header: false },
    { heading: arial(12, 2, true), text: arial(11, 4) }
  ),
  two_sided: block(
    "two_sided",
    {
      intent: ["options"],
      needs: "two labelled groups: drivers vs constraints, opportunities vs risks, before vs after",
      capacity: { items: SHAPE.two_sided.perSide, words: { side_title: 4, item: 16 } },
      fits: ["full", "two_thirds"],
      dont_use_when: [
        "one side would be empty or padded",
        "items carry numbers that rank -> bar_ranked",
        "more than two sides -> points",
      ],
      menu: "two_sided | two sides: drivers/constraints, risks/opportunities | 2-5 items <=16 words per side | | one side empty",
    },
    { primitive: "addShape+addText", type: "rect band, triangle marker, roundRect pill" },
    { min_w_in: 7.9, min_h_in: 2.6, header: false },
    { side_title: arial(12, 1, true), item: arial(11, 3) }
  ),
  timeline: block(
    "timeline",
    {
      intent: ["sequence"],
      needs: "dated events in order",
      capacity: { items: SHAPE.timeline.events, words: { title: 8, event: 13 } },
      fits: ["full", "two_thirds"],
      dont_use_when: ["dates are unknown or vague"],
      menu: "timeline | dated events | date + text <=13 | 3-8 events | vague dates",
    },
    { primitive: "addShape+addText", type: "axis line, ellipse markers" },
    { min_w_in: 7.9, min_h_in: 2.2, header: true },
    { date: arial(10, 1, true), event: arial(10, 4) }
  ),
  flow: block(
    "flow",
    {
      intent: ["structure", "sequence"],
      needs: "stages in order (value chain, process, route)",
      capacity: { items: SHAPE.flow.stages, words: { name: 4, text: 16 } },
      fits: ["full", "two_thirds"],
      dont_use_when: ["no real order; it is really a list -> points"],
      menu: "flow | ordered stages: value chain, process | name <=4 + text <=16 | 3-6 stages | no real order",
    },
    { primitive: "addShape+addText", type: "homePlate then chevrons" },
    { min_w_in: 7.9, min_h_in: 2.2, header: true },
    { name: arial(11, 2, true), text: arial(10, 4), value: arial(12, 1, true) }
  ),
  matrix_2x2: block(
    "matrix_2x2",
    {
      intent: ["structure"],
      needs: "items in four named quadrants of two named axes, or four text quadrants (SWOT)",
      capacity: { items: SHAPE.matrix_2x2.perQuadrant, words: { quadrant_title: 4, item: 6 } },
      fits: ["full", "two_thirds", "half"],
      dont_use_when: ["the section does not state the placements"],
      menu: "matrix_2x2 | four named quadrants, or SWOT | <=4 items <=6 words per quadrant | | the section doesn't state placements",
    },
    { primitive: "addShape+addText", type: "4 rects, axis lines with arrow ends" },
    { min_w_in: 5.83, min_h_in: 2.8, header: true },
    { quadrant_title: arial(11, 1, true), item: arial(10, 1), axis: arial(10, 1) }
  ),
  profile: block(
    "profile",
    {
      intent: ["kpi", "list"],
      needs: "one company: 2-4 figures, 2-4 facts",
      capacity: { items: [1, 1], words: { fact_label: 3, fact: 25 } },
      fits: ["full", "two_thirds"],
      dont_use_when: ["comparing 3 or more companies -> table"],
      menu: "profile | one company | <=4 figures + <=4 facts <=25 words | 1 | 3+ companies -> table",
    },
    { primitive: "addShape+addText", type: "as addProfile: name, tiles, facts" },
    { min_w_in: 7.9, min_h_in: 2.6, header: false },
    { name: arial(16, 1, true), figure: arial(22, 1, true), fact: arial(11, 3) }
  ),
};

export const SKELETONS: Record<SkeletonId, SkeletonEntry> = {
  panel: {
    id: "panel",
    kind: "skeleton",
    model: {
      intent: "one message proved by one exhibit plus reasons",
      needs: "one block that fits two_thirds, and 2-4 takeaways",
      capacity: {
        blocks: [1, 1],
        takeaways: [2, 4],
        headline: WORDS.headline,
        takeaway_lead: WORDS.takeawayLead,
        takeaway: WORDS.takeaway,
        takeaways_total: WORDS.takeawaysTotal,
        sowhat: WORDS.sowhat,
      },
      dont_use_when: [
        "the exhibit needs full width (table > 5 columns, flow > 4 stages, timeline > 5 events, line > 24 points)",
        "there is nothing to say beyond the headline -> full",
      ],
      menu: "panel   one block (2/3 width) + 2-4 takeaways beside it. The default.",
    },
    code: {
      regions: "block in two_thirds; takeaways in one_third; optional so-what strip",
      text: { headline: arial(22, 2, true), takeaway: arial(11, 4), sowhat: arial(14, 1, true) },
      draw: DRAW,
      status: "v1",
    },
  },
  full: {
    id: "full",
    kind: "skeleton",
    model: {
      intent: "one wide exhibit",
      needs: "one block",
      capacity: { blocks: [1, 1], headline: WORDS.headline, sowhat: WORDS.sowhat },
      dont_use_when: ["the exhibit is small (<= 5 bars, a donut, <= 3 tiles) -> panel"],
      menu: "full    one wide block (tables >5 cols, long series, flows, timelines, profiles).",
    },
    code: {
      regions: "block in full",
      text: { headline: arial(22, 2, true), sowhat: arial(14, 1, true) },
      draw: DRAW,
      status: "v1",
    },
  },
  two: {
    id: "two",
    kind: "skeleton",
    model: {
      intent: "two exhibits that make ONE point",
      needs: "two blocks; an optional note under each",
      capacity: {
        blocks: [2, 2],
        note: WORDS.note,
        headline: WORDS.headline,
        sowhat: WORDS.sowhat,
      },
      dont_use_when: ["the two exhibits make different points -> two slides"],
      menu: "two     two blocks making ONE point (then vs now, size vs share, KPI tiles beside a chart).",
    },
    code: {
      regions: "half + half, or two_thirds + one_third (code picks by what each block fits)",
      text: { headline: arial(22, 2, true), note: arial(10, 2), sowhat: arial(14, 1, true) },
      draw: DRAW,
      status: "v1",
    },
  },
  summary: {
    id: "summary",
    kind: "skeleton",
    model: {
      intent: "the deck's answer first: executive summary, once per deck",
      needs: "4-5 findings and 3-4 KPI tiles",
      capacity: {
        findings: [3, 5],
        tiles: [2, 4],
        finding_lead: WORDS.findingLead,
        finding: WORDS.finding,
      },
      dont_use_when: ["anywhere but right after the contents"],
      menu: "summary executive summary only: 4-5 findings + 3-4 KPI tiles.",
    },
    code: {
      regions: "findings in two_thirds, each with a page pointer by code; kpi_tiles in one_third",
      text: { headline: arial(22, 2, true), finding: arial(12, 3), pointer: arial(10, 1) },
      draw: DRAW,
      status: "v1",
    },
  },
  opener: {
    id: "opener",
    kind: "skeleton",
    model: {
      intent: "section opener; code makes it, the model adds a lede",
      needs: "a lede of at most 16 words",
      capacity: { lede: WORDS.lede },
      dont_use_when: ["never chosen for a content slide"],
      menu: "opener  made by code: number, title, lede, the section's headlines.",
    },
    code: {
      regions: "picture band at left; number, title (36 bold), lede (16), In this section (11)",
      text: { title: arial(36, 2, true), lede: arial(16, 2), list: arial(11, 2) },
      draw: DRAW,
      status: "v1",
    },
  },
};

/** Where each skeleton puts its blocks. `two` is decided per slide (twoRegions). */
export function fitsRegion(block: BlockType, region: RegionId): boolean {
  return BLOCKS[block].model.fits.includes(region);
}
