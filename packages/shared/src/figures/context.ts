/**
 * The words around a figure: its sentence, the period written beside it, and its place in a table (row, column,
 * the table's caption). Generalised from the slide maker's reader (slide-maker/facts.ts), so one capture serves
 * every consumer. Tables go through report-numbers' parseTables; everything else is plain text. Pure.
 */
import { periodsIn, type Period } from "../report-numbers/read.js";
import {
  parseTables,
  type ParsedTable,
  type TableCell,
  type TableRow,
} from "../report-numbers/tables.js";

/** The longest sentence a record keeps. */
export const SENTENCE_CHARS = 240;
/** The longest table caption a record keeps. */
export const CAPTION_CHARS = 160;

const clean = (s: string) =>
  s
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The sentence around [start, end) in `text`: from the last full stop, line break or table bar before it to the next
 * one after it, at most `max` characters (centred on the figure when longer). Does not copy the text.
 */
export function sentenceAt(text: string, start: number, end: number, max = SENTENCE_CHARS): string {
  const lo = Math.max(0, start - 4 * max);
  const before = Math.max(
    start >= 2 ? text.lastIndexOf(". ", start - 2) + 1 : 0,
    start >= 1 ? text.lastIndexOf("\n", start - 1) + 1 : 0,
    start >= 1 ? text.lastIndexOf("|", start - 1) + 1 : 0,
    lo
  );
  const stop = /\.\s|\n|\|/g;
  stop.lastIndex = end;
  const hit = stop.exec(text);
  const after = Math.min(hit ? hit.index : text.length, end + 4 * max);
  let from = before;
  let to = after;
  if (to - from > max) {
    from = Math.max(from, start - Math.floor(max / 3));
    to = Math.min(to, from + max);
  }
  return text.slice(from, to).trim().replace(/\.$/, "");
}

/**
 * The period a figure is for, from the words right beside it: "₹42,000 Cr in FY25" (after, before the next figure),
 * "in 2025, sales were 12%" (before, within the clause). Null when neither side names one.
 */
export function periodNear(text: string, start: number, end: number): Period | null {
  // After it, with no clause mark and no other figure in between.
  const window = text.slice(end, end + 24);
  const after = periodsIn(window)[0];
  if (after && !/[,;|\n]|\.\s|\d/.test(window.slice(0, after.start))) return after.period;
  const before =
    text
      .slice(Math.max(0, start - 40), start)
      .split(/[;|\n]|\.\s/)
      .at(-1) ?? "";
  return periodsIn(before).at(-1)?.period ?? null;
}

/** The caption of a table: the line right above it, else a "Table N" line one blank line above; ≤ 160 chars. */
export function captionOf(text: string, tableStart: number): string | null {
  const lineAbove = (before: number): { text: string; start: number } | null => {
    if (before <= 0) return null;
    const end = before - 1; // the newline that ends the line above
    const start = text.lastIndexOf("\n", end - 1) + 1;
    return { text: text.slice(start, end), start };
  };
  const above = lineAbove(tableStart);
  if (!above) return null;
  const isTable = (l: string) => l.trimStart().startsWith("|");
  if (above.text.trim() && !isTable(above.text) && !/^\s*#{1,6}\s/.test(above.text)) {
    return clean(above.text).slice(0, CAPTION_CHARS) || null;
  }
  if (!above.text.trim()) {
    const two = lineAbove(above.start);
    if (two && /^\s*\**\s*Table\s+\d+/i.test(two.text))
      return clean(two.text).slice(0, CAPTION_CHARS) || null;
  }
  return null;
}

/** Where a position falls in a table: the table, its row, its cell, and the table's caption and heading. */
export type TablePlace = {
  table: ParsedTable;
  row: TableRow;
  cell: TableCell;
  /** The row label and the column header ("China", "2023"). */
  rowLabel: string;
  column: string;
  caption: string | null;
};

/**
 * The table cell at `pos` in `text`, or null when `pos` is not inside a table's value cell. `tables` are the text's
 * tables when the caller has parsed them already (parseTables is linear, but not free).
 */
export function tableCell(
  text: string,
  pos: number,
  tables: readonly ParsedTable[] = parseTables(text)
): TablePlace | null {
  const table = tables.find((t) => pos >= t.start && pos <= t.end);
  if (!table) return null;
  for (const row of table.rows)
    for (const cell of row.cells)
      if (cell.start >= 0 && pos >= cell.start && pos <= cell.end)
        return {
          table,
          row,
          cell,
          rowLabel: row.label,
          column: table.header[cell.col] ?? "",
          caption: captionOf(text, table.start),
        };
  return null;
}
