/**
 * The pre-filter (DESIGN-LIBRARY §5.4): which blocks a section's data can fill, so the model's
 * menu holds only those. Pure; code evaluates it, the model never sees a block it cannot use.
 *
 *   table, time_series ≤ 12 periods       column, line (≥ 5 periods), table
 *   table, time_series > 12 periods       line, table
 *   table, breakdown (parts make a whole) donut (≤ 5 parts, each ≥ 5%), bar_ranked, waterfall, table
 *   table, breakdown_over_time            stacked, line, table
 *   table, ranking                        bar_ranked, table
 *   table, entities with 2+ measures      + scatter (≥ 4 rows)
 *   table that does not chart             table
 *   prose series (≥ 2 periods, 1 measure) column, line (≥ 5)
 *   prose breakdown (≥ 2 items, 1 period) bar_ranked; donut when the parts make 100%
 *   2+ confirmed numbers                  kpi_tiles
 *   always                                points, two_sided, table (a table of words passes
 *                                         checks.ts V5 only when its cells are words, not marks)
 *   ≥ 3 dated events in the text          timeline
 *   blueprint hint only (§6)              flow, matrix_2x2, profile
 */

import {
  deriveTable,
  isNumber,
  planCharts,
  sameMeasure,
  type ChartIntent,
  type ParsedTable,
} from "../report-numbers/index.js";
import { HINTS, SHAPE, reportTypeOf, type ReportType } from "./library.js";
import type { DesignNumber } from "./numbers.js";
import type { BlockType } from "./storyboard.js";

/** What code read from one table: how it charts, and the blocks it can fill. */
export interface TableFacts {
  id: string;
  intent: ChartIntent;
  /** planCharts' reason: what it draws, or why it stays a table. */
  reason: string;
  /** Points (periods, parts or items) the chart would draw. */
  points: number;
  blocks: BlockType[];
}

export interface Eligibility {
  /** In the library's order. */
  blocks: BlockType[];
  tables: TableFacts[];
  /** The blueprint's hints for this section, eligible ones only (the model may choose otherwise). */
  hints: BlockType[];
}

export interface EligibilityInput {
  section: string;
  /** Every section id of the report, to tell the report type (market, category, country) when
   *  `type` is not given. */
  sectionIds: readonly string[];
  /** The report's type as its plan states it (A4: the run passes it straight through): null for a
   *  report with no blueprint (a custom report), whose sections get no blueprint hints. Absent:
   *  told from the section ids (the design lab's fixtures). */
  type?: ReportType | null;
  tables: readonly ParsedTable[];
  /** The section's own numbers. */
  numbers: readonly DesignNumber[];
  /** The section's sentences (for dated events). */
  sentences: readonly string[];
}

const ORDER: BlockType[] = [
  "column",
  "bar_ranked",
  "stacked",
  "line",
  "donut",
  "waterfall",
  "scatter",
  "table",
  "kpi_tiles",
  "points",
  "two_sided",
  "timeline",
  "flow",
  "matrix_2x2",
  "profile",
];

/** Only where the blueprint hints at them (§6): code cannot see the shape in the data. */
const HINT_ONLY: BlockType[] = ["flow", "matrix_2x2", "profile"];

function tableFacts(t: ParsedTable): TableFacts[] {
  const id = `t${t.index + 1}`;
  const d = deriveTable(t);
  const out: TableFacts[] = [];
  for (const p of planCharts(t, d)) {
    const points = p.seriesIn === "columns" ? p.rows.length : p.columns.length;
    const blocks: BlockType[] = ["table"];
    // A long-format table ranks on one "Value" column that can mix USD and per cents: no chart.
    if (p.intent === "ranking" || p.intent === "breakdown") {
      const cells = p.rows.map((r) => t.rows[r]!.cells[p.columns[0]!]).filter(isNumber);
      const first = cells[0];
      if (first && cells.some((c) => !sameMeasure(c.measure, first.measure))) {
        const header = t.columns[p.columns[0]!]!.header;
        out.push({ id, intent: "table", reason: `${header} mixes measures`, points, blocks });
        continue;
      }
    }
    switch (p.intent) {
      case "time_series":
        if (points <= SHAPE.column.points[1]) blocks.push("column");
        if (points >= SHAPE.line.points[0]) blocks.push("line");
        break;
      case "breakdown": {
        blocks.push("bar_ranked", "waterfall");
        const col = p.columns[0]!;
        const vals = p.rows.map((r) => t.rows[r]!.cells[col]).filter(isNumber);
        const sum = vals.reduce((a, c) => a + c.value, 0);
        if (
          vals.length <= SHAPE.donut.parts[1] &&
          sum > 0 &&
          vals.every((c) => c.value / sum >= SHAPE.donut.minShare)
        )
          blocks.push("donut");
        break;
      }
      case "breakdown_over_time":
        blocks.push("stacked", "line");
        break;
      case "ranking":
        blocks.push("bar_ranked");
        break;
      case "table":
        break;
    }
    out.push({ id, intent: p.intent, reason: p.reason, points, blocks });
  }
  // Two measures per entity, one period: a scatter can place them.
  const measures = new Set(
    t.columns
      .filter((c) => c.role === "value")
      .map((c) => {
        const first = t.rows.map((r) => r.cells[c.index]).find(isNumber);
        return first
          ? `${first.measure.unit}|${first.measure.currency}|${first.measure.percent}`
          : "";
      })
      .filter(Boolean)
  );
  if (t.shape === "entities" && measures.size >= 2 && t.rows.length >= SHAPE.scatter.items[0])
    out[0]!.blocks.push("scatter");
  return out;
}

/** Numbers that count the same thing, rate or level alike. */
function groupsOf(numbers: readonly DesignNumber[]): DesignNumber[][] {
  const out: DesignNumber[][] = [];
  for (const n of numbers) {
    const g = out.find((g) => g[0]!.rate === n.rate && sameMeasure(g[0]!.measure, n.measure));
    if (g) g.push(n);
    else out.push([n]);
  }
  return out;
}

const MONTH_YEAR =
  /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Q[1-4]|H[12])\s+(?:19|20)\d{2}\b/;
const YEAR = /\b(?:19|20)\d{2}\b/g;

/** Dated events: sentences naming a month or quarter of a year, or, where the blueprint expects a
 *  timeline, sentences naming at least 3 different years between them. */
function datedEvents(sentences: readonly string[], hinted: boolean): boolean {
  if (sentences.filter((s) => MONTH_YEAR.test(s)).length >= SHAPE.timeline.events[0]) return true;
  if (!hinted) return false;
  const years = new Set(sentences.flatMap((s) => s.match(YEAR) ?? []));
  return years.size >= SHAPE.timeline.events[0];
}

export function eligibility(input: EligibilityInput): Eligibility {
  const set = new Set<BlockType>(["points", "two_sided", "table"]);
  const tables = input.tables.flatMap(tableFacts);
  for (const t of tables) t.blocks.forEach((b) => set.add(b));

  // Numbers in prose: a series (distinct periods) or a breakdown (one period, several items).
  for (const g of groupsOf(input.numbers)) {
    const years = new Set(g.flatMap((n) => (n.period ? [n.period.label] : [])));
    if (years.size >= SHAPE.column.points[0]) {
      set.add("column");
      if (years.size >= SHAPE.line.points[0]) set.add("line");
    }
    const byPeriod = new Map<string, DesignNumber[]>();
    for (const n of g) {
      const k = n.period?.label ?? "";
      byPeriod.set(k, [...(byPeriod.get(k) ?? []), n]);
    }
    for (const parts of byPeriod.values()) {
      if (parts.length < SHAPE.bar_ranked.items[0] || parts[0]!.rate) continue;
      set.add("bar_ranked");
      const sum = parts.reduce((a, n) => a + n.value, 0);
      if (
        parts[0]!.measure.percent &&
        parts.length <= SHAPE.donut.parts[1] &&
        Math.abs(sum - 100) <= 100 * SHAPE.donut.tolerance &&
        parts.every((n) => n.value / sum >= SHAPE.donut.minShare)
      )
        set.add("donut");
    }
  }
  if (input.numbers.filter((n) => !n.check).length >= SHAPE.kpi_tiles.tiles[0])
    set.add("kpi_tiles");

  const type = input.type !== undefined ? input.type : reportTypeOf(input.sectionIds);
  const hinted = (type ? HINTS[type][input.section] : undefined) ?? [];
  if (datedEvents(input.sentences, hinted.includes("timeline"))) set.add("timeline");
  for (const b of HINT_ONLY) if (hinted.includes(b)) set.add(b);

  const blocks = ORDER.filter((b) => set.has(b));
  return { blocks, tables, hints: hinted.filter((b) => set.has(b)) };
}
