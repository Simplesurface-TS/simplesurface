/**
 * A table block as a chart (C4): which column names the points, which columns are the series, what kind of chart
 * reads best, and the sources the chart stands on. Pure, so Moe's chart (the API reads the saved table and builds the
 * chart block) and the chart's Regenerate button (the page re-reads the table as it is now) draw the same thing.
 *
 * The cells are read with the same reader simpledocs use (report-numbers/read.ts): "$3.5 billion", "29.76%" and
 * "11,49,307" are numbers; a range, "about 5" or a cell in the wrong unit stays text and is left out.
 */
import { readCell, readHeader, readPeriodLabel, sameMeasure } from "../report-numbers/read.js";
import { safeHostname } from "../safe-hostname.js";
import type {
  ChartKind,
  ChartSeries,
  CitationCellData,
  TableBlockData,
  TableColumn,
  TableRow,
} from "./canvas.js";

/** What a chart made from a table remembers, so Regenerate can draw it again from the table as it is now. */
export interface ChartFromTable {
  /** The table block it was drawn from. */
  blockId: string;
  /** The column that names the points, when it was not the table's first label column. */
  x?: string;
  /** The columns drawn as series, when it was not every number column. */
  y?: string[];
}

export interface TableChartOptions {
  /** The column that names the points (its id). */
  x?: string;
  /** The columns to draw as series (their ids). */
  y?: string[];
  /** Force a kind; without it the table decides: a line for periods, columns for anything else. */
  kind?: ChartKind;
}

export interface TableChart {
  kind: ChartKind;
  series: ChartSeries[];
  yAxisLabel?: string;
  /** The line under the chart: "Source: statista.com". Absent when the table cites nothing. */
  sourceCitation?: string;
  /** The distinct sources the points stand on, numbered in order. */
  sources: CitationCellData[];
}

export type TableChartResult =
  | {
      ok: true;
      chart: TableChart;
      /** What was left out and why ("Left out Growth: it counts something else"), for Moe to pass on. */
      note?: string;
    }
  | { ok: false; message: string };

type Role = "period" | "number" | "text";

/** Quarters and months some analysts write as the x axis ("Q1 FY24", "Jan 2024"): time, but not a year. */
const TIME_WORDS =
  /^(?:q[1-4]|h[12])[\s-]*(?:fy|cy)?\s*['’]?\d{2,4}$|^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s*['’-]?\s*\d{2,4}$/i;
const isTimeLabel = (s: string) => readPeriodLabel(s) !== null || TIME_WORDS.test(s.trim());

const cellText = (row: TableRow, col: TableColumn) => (row.cells[col.id] ?? "").trim();

/** How a column reads: its cells are periods, numbers, or words. */
function roleOf(col: TableColumn, rows: readonly TableRow[]): Role {
  const header = readHeader(col.name);
  const filled = rows
    .map((r) => cellText(r, col))
    .filter((t) => readCell(t, header).kind !== "empty");
  if (!filled.length) return "text";
  if (filled.every((t) => readPeriodLabel(t) !== null) && col.type !== "currency") return "period";
  const numbers = filled.filter((t) => readCell(t, header).kind === "number").length;
  return numbers * 5 >= filled.length * 4 ? "number" : "text";
}

const valueOf = (row: TableRow, col: TableColumn): number | null => {
  const read = readCell(cellText(row, col), readHeader(col.name));
  // 4.1 billion is 4.1e9, not 4099999999.9999995: the scale's multiplication leaves float noise.
  return read.kind === "number" ? Number(read.value.toPrecision(12)) : null;
};

const yearOf = (label: string) => readPeriodLabel(label)?.year ?? 0;
const sortByPeriod = <T>(items: T[], label: (t: T) => string): T[] =>
  items.every((i) => readPeriodLabel(label(i)) !== null)
    ? [...items].sort((a, b) => yearOf(label(a)) - yearOf(label(b)))
    : items;

/** The distinct sources of the rows drawn, numbered 1.. in order of first appearance. */
function sourcesOf(
  rows: readonly TableRow[],
  cols: readonly TableColumn[],
  sourceCols: readonly TableColumn[]
): CitationCellData[] {
  const out: CitationCellData[] = [];
  for (const row of rows)
    for (const col of [...cols, ...sourceCols]) {
      const c = row.citations?.[col.id];
      if (!c || out.some((o) => o.sourceId === c.sourceId || o.sourceUrl === c.sourceUrl)) continue;
      out.push({
        sourceId: c.sourceId,
        sourceUrl: c.sourceUrl,
        sourceTitle: c.sourceTitle,
        rank: Math.min(out.length + 1, 99),
      });
    }
  return out;
}

/** "Source: statista.com" / "Sources: statista.com, imf.org and 2 more". */
export function sourceLine(sources: readonly CitationCellData[]): string | undefined {
  if (!sources.length) return undefined;
  const hosts = [...new Set(sources.map((s) => safeHostname(s.sourceUrl)))];
  const shown = hosts.slice(0, 4).join(", ");
  const more = hosts.length > 4 ? ` and ${hosts.length - 4} more` : "";
  return `${hosts.length === 1 ? "Source" : "Sources"}: ${shown}${more}`;
}

const axisLabelOf = (col: TableColumn): string | undefined => {
  const { measure } = readHeader(col.name);
  if (measure.percent) return "%";
  return measure.currency ?? measure.unit ?? undefined;
};

/**
 * The table as a chart. The first label column (words or periods) names the points; every number column is a series.
 * A table whose column headings are periods (company | 2022 | 2023 | 2024) is a line per row. Periods give a line,
 * anything else columns. Columns that count something else than the first number column (a share beside a sales
 * figure) are left out, and the note says so.
 */
export function chartFromTable(
  table: Pick<TableBlockData, "columns" | "rows">,
  opts: TableChartOptions = {}
): TableChartResult {
  const rows = table.rows ?? [];
  const columns = (table.columns ?? []).filter((c) => c.type !== "citation" && c.type !== "url");
  const sourceCols = (table.columns ?? []).filter((c) => c.type === "citation");
  if (!rows.length) return { ok: false, message: "The table has no rows to chart." };
  const roles = new Map(columns.map((c) => [c.id, roleOf(c, rows)] as const));
  const byId = (id: string) => columns.find((c) => c.id === id);

  let xCol: TableColumn | undefined;
  if (opts.x) {
    xCol = byId(opts.x);
    if (!xCol)
      return {
        ok: false,
        message: `"${opts.x}" is not a column of the table (columns: ${columns.map((c) => c.id).join(", ")}).`,
      };
  } else {
    xCol = columns.find((c) => roles.get(c.id) !== "number");
  }

  // Column headings that are periods (company | 2022 | 2023 | 2024): one line per row.
  const periodHeads = columns.filter(
    (c) => c !== xCol && roles.get(c.id) === "number" && readPeriodLabel(c.name) !== null
  );
  if (!opts.y && opts.kind !== "pie" && xCol && periodHeads.length >= 2) {
    const heads = sortByPeriod(periodHeads, (c) => c.name);
    const series: ChartSeries[] = [];
    const used: TableRow[] = [];
    for (const row of rows) {
      const name = cellText(row, xCol);
      const values = heads.flatMap((h) => {
        const y = valueOf(row, h);
        return y === null ? [] : [{ x: h.name, y }];
      });
      if (!name || !values.length) continue;
      series.push({ name, values });
      used.push(row);
    }
    if (!series.length) return { ok: false, message: "None of the table's cells are numbers." };
    const sources = sourcesOf(used, [xCol, ...heads], sourceCols);
    const yAxisLabel = axisLabelOf(heads[0]!);
    return {
      ok: true,
      chart: {
        kind: opts.kind ?? "line",
        series,
        ...(yAxisLabel ? { yAxisLabel } : {}),
        ...(sourceLine(sources) ? { sourceCitation: sourceLine(sources) } : {}),
        sources,
      },
    };
  }

  if (!xCol)
    return {
      ok: false,
      message: "The table has no column of names or periods to put along the bottom.",
    };
  const x = xCol;

  let yCols: TableColumn[];
  let note: string | undefined;
  if (opts.y?.length) {
    const missing = opts.y.filter((id) => !byId(id));
    if (missing.length)
      return {
        ok: false,
        message: `${missing.map((m) => `"${m}"`).join(", ")} ${missing.length === 1 ? "is" : "are"} not a column of the table (columns: ${columns.map((c) => c.id).join(", ")}).`,
      };
    yCols = opts.y.map((id) => byId(id)!).filter((c) => c !== x);
  } else {
    const numeric = columns.filter((c) => c !== x && roles.get(c.id) === "number");
    const first = numeric[0];
    if (!first) return { ok: false, message: "None of the table's columns are numbers." };
    const sample = (c: TableColumn) => {
      const h = readHeader(c.name);
      return {
        rate: h.rate,
        measure: rows.map((r) => readCell(cellText(r, c), h)).find((r) => r.kind === "number"),
      };
    };
    const base = sample(first);
    yCols = numeric.filter((c) => {
      const s = sample(c);
      return (
        s.rate === base.rate &&
        (!base.measure ||
          !s.measure ||
          (base.measure.kind === "number" &&
            s.measure.kind === "number" &&
            sameMeasure(base.measure.measure, s.measure.measure)))
      );
    });
    const left = numeric.filter((c) => !yCols.includes(c));
    if (left.length)
      note = `Left out ${left.map((c) => `"${c.name}"`).join(", ")}: ${left.length === 1 ? "it counts" : "they count"} something other than "${first.name}".`;
  }
  if (!yCols.length) return { ok: false, message: "No column to draw: pick a column of numbers." };

  const keep = rows.filter((r) => cellText(r, x) !== "");
  const ordered = sortByPeriod(keep, (r) => cellText(r, x));
  const series: ChartSeries[] = [];
  const used = new Set<TableRow>();
  for (const col of yCols) {
    const values = ordered.flatMap((r) => {
      const y = valueOf(r, col);
      if (y === null) return [];
      used.add(r);
      return [{ x: cellText(r, x), y }];
    });
    if (values.length) series.push({ name: col.name, values });
  }
  if (!series.length)
    return { ok: false, message: "None of the table's cells in those columns are numbers." };

  const isTime = ordered.length > 0 && ordered.every((r) => isTimeLabel(cellText(r, x)));
  const kind: ChartKind = opts.kind ?? (isTime && ordered.length >= 3 ? "line" : "bar");
  const sources = sourcesOf(
    ordered.filter((r) => used.has(r)),
    [x, ...yCols],
    sourceCols
  );
  const yAxisLabel = yCols.length === 1 || sameLabel(yCols) ? axisLabelOf(yCols[0]!) : undefined;
  return {
    ok: true,
    chart: {
      kind,
      series,
      ...(yAxisLabel ? { yAxisLabel } : {}),
      ...(sourceLine(sources) ? { sourceCitation: sourceLine(sources) } : {}),
      sources,
    },
    ...(note ? { note } : {}),
  };
}

const sameLabel = (cols: readonly TableColumn[]) =>
  new Set(cols.map((c) => axisLabelOf(c) ?? "")).size === 1;
