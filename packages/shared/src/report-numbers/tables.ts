/**
 * A written section's markdown tables as typed data: the header, a label
 * column, a source column, and every cell read as a number (with its
 * measure and period), an empty cell, or text. Pure.
 *
 * Citations are the loop's markdown links, "([JMK Research](https://…))". A
 * cell keeps its own and its row's (a "Source" column cites the whole row).
 * Pass the engine's numbers (`{ fieldId, start, end }`, spans in the same
 * markdown) to have each cell carry the ids of the numbers the grader read in
 * it, so a screen can show the grader's verdict beside anything built from it.
 */

import {
  readCell,
  readHeader,
  readPeriodLabel,
  type CellRead,
  type HeaderRead,
  type Period,
} from "./read.js";

export interface Cite {
  title: string;
  url: string;
}

/** An engine number: its field id and its span in the section's markdown. */
export interface EngineNumberSpan {
  fieldId: string;
  start: number;
  end: number;
}

export type TableCell = CellRead & {
  row: number;
  col: number;
  /** The cell as it reads, citations and bold marks taken out. */
  text: string;
  /** Its own citations, then its row's (from a source column). */
  cites: Cite[];
  /** The engine numbers inside the cell. */
  fieldIds: string[];
  /** The row's period, else the column's. */
  period: Period | null;
  /** The cell's span in the markdown (the text between its bars); -1 for a cell the row did not have. */
  start: number;
  end: number;
};

export type ColumnRole = "label" | "value" | "source";

export interface TableColumn extends HeaderRead {
  index: number;
  header: string;
  role: ColumnRole;
}

export interface TableRow {
  index: number;
  label: string;
  /** The label is a period and nothing else ("FY2022"). */
  period: Period | null;
  /** One per column, label and source columns included. */
  cells: TableCell[];
}

/**
 * time_rows: each row is a period ("FY2022" … "FY2026"), each value column a series over time.
 * time_cols: value columns are periods ("FY2025 share", "FY2026 share"), rows are entities.
 * entities:  rows are entities, columns are measures (one period at most, from the headers).
 */
export type TableShape = "time_rows" | "time_cols" | "entities";

export interface ParsedTable {
  /** 0-based position among the section's tables. */
  index: number;
  /** The nearest heading above the table ("OEM market shares"). */
  heading: string | null;
  header: string[];
  columns: TableColumn[];
  rows: TableRow[];
  shape: TableShape;
  /** The table's span in the markdown. */
  start: number;
  end: number;
}

const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;
/** "([A](u))" or "([A](u), [B](v))". */
const CITE_GROUP = /\(\s*\[[^\]]*\]\([^)\s]+\)(?:\s*[,;]\s*\[[^\]]*\]\([^)\s]+\))*\s*\)/g;

/** The cell's text with citations out: a bracketed group goes, a bare link keeps its words. */
function cellText(raw: string): { text: string; cites: Cite[] } {
  const cites = [...raw.matchAll(LINK)].map((m) => ({ title: m[1]!.trim(), url: m[2]! }));
  const text = raw
    .replace(CITE_GROUP, " ")
    .replace(LINK, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return { text, cites };
}

function splitCells(
  line: string,
  lineStart: number
): { raw: string; start: number; end: number }[] {
  const out: { raw: string; start: number; end: number }[] = [];
  let i = line.startsWith("|") ? 1 : 0;
  const trimmed = line.trimEnd();
  const stop = trimmed.endsWith("|") ? trimmed.length - 1 : trimmed.length;
  // Split on bars outside a link's square brackets (its title may hold one).
  let depth = 0;
  let from = i;
  for (; i <= stop; i++) {
    const ch = line[i];
    if (ch === "[") depth += 1;
    else if (ch === "]" && depth > 0) depth -= 1;
    if (i === stop || (ch === "|" && depth === 0)) {
      out.push({ raw: line.slice(from, i), start: lineStart + from, end: lineStart + i });
      from = i + 1;
    }
  }
  return out;
}

const isRule = (l: string) => /^\|?[\s:|-]+\|?$/.test(l.trim()) && l.includes("-");

function shapeOf(columns: TableColumn[], rows: TableRow[]): TableShape {
  const withValues = rows.filter((r) =>
    r.cells.some((c) => columns[c.col]?.role === "value" && c.kind === "number")
  );
  // Every row a period (even with most cells "Not given"), or every row that has a figure.
  if (rows.length >= 2 && rows.every((r) => r.period)) return "time_rows";
  if (withValues.length >= 2 && withValues.every((r) => r.period)) return "time_rows";
  const periods = columns.filter((c) => c.role === "value" && c.period).map((c) => c.period!);
  const distinct = new Set(periods.map((p) => p.label));
  if (distinct.size >= 2) return "time_cols";
  return "entities";
}

/** Every markdown table in the section, read. */
export function parseTables(
  markdown: string,
  numbers: readonly EngineNumberSpan[] = []
): ParsedTable[] {
  const lines: { start: number; text: string }[] = [];
  let at = 0;
  for (const text of markdown.split("\n")) {
    lines.push({ start: at, text });
    at += text.length + 1;
  }
  const tables: ParsedTable[] = [];
  let heading: string | null = null;
  for (let i = 0; i < lines.length; ) {
    const h = /^#{1,6}\s+(.*)$/.exec(lines[i]!.text);
    if (h) {
      heading = h[1]!.trim();
      i += 1;
      continue;
    }
    if (!lines[i]!.text.trimStart().startsWith("|")) {
      i += 1;
      continue;
    }
    const block: { start: number; text: string }[] = [];
    while (i < lines.length && lines[i]!.text.trimStart().startsWith("|")) block.push(lines[i++]!);
    const [head, ...body] = block.filter((l) => !isRule(l.text));
    if (!head || !body.length) continue;
    const idsIn = (s: number, e: number) =>
      numbers.filter((n) => n.start >= s && n.end <= e).map((n) => n.fieldId);

    const headCells = splitCells(head.text, head.start).map((c) => cellText(c.raw).text);
    const bodyCells = body.map((l) => splitCells(l.text, l.start));
    const width = headCells.length;
    const columns: TableColumn[] = headCells.map((header, index) => ({
      ...readHeader(header),
      index,
      header,
      role: index === 0 ? "label" : "value",
    }));
    // A source column: headed "Source(s)", or every filled cell is citations and nothing else.
    const citesOnly = (raw: string) =>
      !raw.trim() ||
      (/\[[^\]]*\]\([^)\s]+\)/.test(raw) && !raw.replace(LINK, "").replace(/[\s,;.()]/g, ""));
    for (const col of columns.slice(1)) {
      const raws = bodyCells.map((r) => r[col.index]?.raw ?? "");
      if (/^sources?$/i.test(col.header) || (raws.some((r) => r.trim()) && raws.every(citesOnly)))
        col.role = "source";
    }

    const rows: TableRow[] = bodyCells.map((cells, index) => {
      const read = Array.from({ length: width }, (_, ci) => {
        const c = cells[ci];
        return { c, ...cellText(c?.raw ?? "") };
      });
      const rowCites = columns
        .filter((c) => c.role === "source")
        .flatMap((c) => read[c.index]!.cites);
      const label = read[0]!.text;
      const period = readPeriodLabel(label);
      return {
        index,
        label,
        period,
        cells: read.map(({ c, text, cites }, ci) => {
          const col = columns[ci]!;
          const base = {
            row: index,
            col: ci,
            text,
            cites: col.role === "value" ? dedupe([...cites, ...rowCites]) : cites,
            fieldIds: c ? idsIn(c.start, c.end) : [],
            period: period ?? col.period,
            start: c ? c.start : -1,
            end: c ? c.end : -1,
          };
          if (col.role !== "value") return { ...base, kind: "text" as const, reason: col.role };
          return { ...base, ...readCell(text, col) };
        }),
      };
    });
    tables.push({
      index: tables.length,
      heading,
      header: headCells,
      columns,
      rows,
      shape: shapeOf(columns, rows),
      start: block[0]!.start,
      end: block[block.length - 1]!.start + block[block.length - 1]!.text.length,
    });
  }
  return tables;
}

function dedupe(cites: Cite[]): Cite[] {
  const seen = new Set<string>();
  return cites.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
}

/** Every value cell of the table, number or not. */
export function valueCells(t: ParsedTable): TableCell[] {
  return t.rows.flatMap((r) => r.cells.filter((c) => t.columns[c.col]!.role === "value"));
}

export type NumberCell = Extract<TableCell, { kind: "number" }>;

export const isNumber = (c: TableCell | undefined): c is NumberCell => c?.kind === "number";
