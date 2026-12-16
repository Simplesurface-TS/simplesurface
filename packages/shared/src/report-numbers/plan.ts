/**
 * What each parsed table can be drawn as (checklist row 10), before any
 * renderer's shape: a time series, a breakdown (one period's shares), a
 * breakdown over time, a ranking, or — when units are mixed within a group,
 * there are too few points, or the parts do not add up — a table. Pure.
 *
 * A table whose columns count different things (sales in units beside a
 * penetration per cent) is split by unit: each group that charts is a plan of
 * its own, and the table itself stays as the table slide.
 */

import { formatPlain, type Breakdown, type TableDerivations } from "./derive.js";
import { sameMeasure } from "./read.js";
import { isNumber, type ParsedTable, type TableColumn } from "./tables.js";

export type ChartIntent = "time_series" | "breakdown" | "breakdown_over_time" | "ranking" | "table";

export interface ChartPlan {
  intent: ChartIntent;
  /** The table's value columns it draws, in draw order (periods oldest first). */
  columns: number[];
  /** The table's rows it draws, in draw order (periods oldest first; parts largest first, Others last). */
  rows: number[];
  /**
   * Where the series are. "columns": each column is a series and rows are the x axis (a time_rows
   * table). "rows": each row is a series and columns are the x axis (periods of a time_cols table,
   * the parts of a breakdown over time).
   */
  seriesIn: "columns" | "rows";
  /** Plain words: why this drawing, or why it stays a table. */
  reason: string;
}

/** Columns need at least this many points; a breakdown or ranking this many parts (design SHAPE: two values are two bars). */
export const MIN_POINTS = 2;
/** A whole split over periods is stacked bars, which read as a split from three parts. */
const MIN_STACKED_PARTS = 3;

const numbersIn = (t: ParsedTable, col: number, rows = t.rows.map((r) => r.index)) =>
  rows.filter((r) => isNumber(t.rows[r]!.cells[col]));

/** Columns grouped by what they count (and rate vs level). */
function groups(cols: TableColumn[], t: ParsedTable): TableColumn[][] {
  const out: TableColumn[][] = [];
  for (const c of cols) {
    const first = t.rows.map((r) => r.cells[c.index]).find(isNumber);
    if (!first) continue;
    const g = out.find((g) => {
      const other = t.rows.map((r) => r.cells[g[0]!.index]).find(isNumber)!;
      return g[0]!.rate === c.rate && sameMeasure(other.measure, first.measure);
    });
    if (g) g.push(c);
    else out.push([c]);
  }
  return out;
}

function partsOrder(t: ParsedTable, b: Breakdown): number[] {
  const value = (r: number) => {
    const c = t.rows[r]!.cells[b.col];
    return isNumber(c) ? c.value : -Infinity;
  };
  const named = b.partRows.filter((r) => r !== b.othersRow).sort((x, y) => value(y) - value(x));
  return b.othersRow === null ? named : [...named, b.othersRow];
}

function whyNotWhole(t: ParsedTable, d: TableDerivations, b: Breakdown): string {
  const header = t.columns[b.col]!.header;
  if (b.missingRows.length)
    return `${header}: no figure for ${b.missingRows.map((r) => t.rows[r]!.label).join(", ")}`;
  const check = d.derived.find((x) => x.kind === "consistency" && x.inputs[0]?.col === b.col);
  if (check?.check) {
    const sign = typeof check.unit === "object" && check.unit.percent ? "%" : "";
    return `${header}: the parts add to ${formatPlain(check.value, 2)}${sign}, not ${formatPlain(check.check.stated, 2)}${sign}`;
  }
  return `${header}: the parts could not be checked against their total`;
}

/** The charts a table makes; a single "table" plan when none does. */
export function planCharts(t: ParsedTable, d: TableDerivations): ChartPlan[] {
  const valueCols = t.columns.filter((c) => c.role === "value");
  const plans: ChartPlan[] = [];
  const whyNot: string[] = [];

  if (t.shape === "time_rows") {
    for (const g of groups(valueCols, t)) {
      const ok = g.filter((c) => {
        const n = numbersIn(t, c.index);
        const bases = new Set(n.map((r) => t.rows[r]!.period?.basis));
        if (n.length < MIN_POINTS)
          whyNot.push(`${c.header}: ${n.length} figure(s), fewer than ${MIN_POINTS}`);
        else if (bases.size > 1) whyNot.push(`${c.header}: fiscal and calendar years mixed`);
        return n.length >= MIN_POINTS && bases.size === 1;
      });
      if (!ok.length) continue;
      const rows = t.rows
        .filter((r) => ok.some((c) => isNumber(r.cells[c.index])))
        .sort((a, b) => a.period!.year - b.period!.year)
        .map((r) => r.index);
      plans.push({
        intent: "time_series",
        columns: ok.map((c) => c.index),
        rows,
        seriesIn: "columns",
        reason: `${ok.map((c) => c.header).join(", ")} over ${rows.length} periods`,
      });
    }
  } else if (t.shape === "time_cols") {
    const periodCols = valueCols
      .filter((c) => c.period)
      .sort((a, b) => a.period!.year - b.period!.year);
    const g = groups(periodCols, t)[0] ?? [];
    const bds = g.map((c) => d.breakdowns.find((b) => b.col === c.index)!);
    if (g.length && bds.every((b) => b.complete)) {
      const bad = bds.filter((b) => b.missingRows.length || b.consistent !== true);
      if (bad.length) whyNot.push(...bad.map((b) => whyNotWhole(t, d, b)));
      else if (bds[0]!.partRows.length < MIN_STACKED_PARTS)
        whyNot.push(`fewer than ${MIN_STACKED_PARTS} parts`);
      else
        plans.push({
          intent: "breakdown_over_time",
          columns: g.map((c) => c.index),
          rows: partsOrder(t, bds[bds.length - 1]!),
          seriesIn: "rows",
          reason: `a whole split into ${bds[0]!.partRows.length} parts, in ${g.length} periods`,
        });
    } else if (g.length >= MIN_POINTS) {
      plans.push({
        intent: "time_series",
        columns: g.map((c) => c.index),
        rows: t.rows.filter((r) => g.some((c) => isNumber(r.cells[c.index]))).map((r) => r.index),
        seriesIn: "rows",
        reason: `each row over ${g.length} periods`,
      });
    } else if (g.length) {
      const latest = g[g.length - 1]!;
      const rows = numbersIn(t, latest.index);
      if (rows.length >= MIN_POINTS)
        plans.push({
          intent: "ranking",
          columns: [latest.index],
          rows: sortDesc(t, latest.index, rows),
          seriesIn: "columns",
          reason: `a list, not a whole: ranked on ${latest.header}`,
        });
      else whyNot.push(`${latest.header}: fewer than ${MIN_POINTS} figures`);
    }
  } else {
    for (const c of valueCols) {
      if (c.rate) continue;
      const b = d.breakdowns.find((x) => x.col === c.index)!;
      const rows = numbersIn(t, c.index, b.partRows);
      if (rows.length < MIN_POINTS) {
        whyNot.push(`${c.header}: ${rows.length} figure(s), fewer than ${MIN_POINTS}`);
        continue;
      }
      if (b.complete) {
        if (b.missingRows.length || b.consistent === false) whyNot.push(whyNotWhole(t, d, b));
        else
          plans.push({
            intent: "breakdown",
            columns: [c.index],
            rows: partsOrder(t, b),
            seriesIn: "columns",
            reason: `a whole split into ${b.partRows.length} parts`,
          });
      } else {
        plans.push({
          intent: "ranking",
          columns: [c.index],
          rows: sortDesc(t, c.index, rows),
          seriesIn: "columns",
          reason: `a list, not a whole: ranked on ${c.header}`,
        });
      }
      // One chart per entities table: its lead measure.
      break;
    }
  }
  if (plans.length) return plans;
  return [
    {
      intent: "table",
      columns: valueCols.map((c) => c.index),
      rows: t.rows.map((r) => r.index),
      seriesIn: "columns",
      reason: whyNot.length ? whyNot.join("; ") : "nothing to chart",
    },
  ];
}

function sortDesc(t: ParsedTable, col: number, rows: number[]): number[] {
  const v = (r: number) => {
    const c = t.rows[r]!.cells[col];
    return isNumber(c) ? c.value : -Infinity;
  };
  return [...rows].sort((a, b) => v(b) - v(a));
}
