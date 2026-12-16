/**
 * simple.docs charts — insert a chart block for a table.
 *
 * "Chart" in the slash menu uses the table the cursor is in or right after; with none there it uses the document's
 * only table, or asks which one. The new chart block goes straight after its table.
 */
import type { Editor } from "@tiptap/react";
import {
  chartSpecFromTable,
  isChartError,
  newId,
  parseNumericCell,
  type ChartKind,
} from "@simplesurface/simpledoc";
import { listTables, type DocTable } from "./chart-tables";

/** What "Chart" should do right now. */
export type ChartInsertPlan =
  | { action: "insert"; table: DocTable }
  | { action: "pick"; tables: DocTable[]; initial: number }
  | { action: "none" };

/** The table the cursor is in, has selected, or sits right after (the next block, e.g. an empty paragraph). */
export function tableAtSelection(
  editor: Editor,
  tables = listTables(editor.state.doc)
): DocTable | null {
  const { selection, doc } = editor.state;
  const $from = selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "table") {
      const pos = $from.before(d);
      return tables.find((t) => t.pos === pos) ?? null;
    }
  }
  const selected = (selection as { node?: { type: { name: string } } }).node;
  if (selected?.type.name === "table") {
    return tables.find((t) => t.pos === selection.from) ?? null;
  }
  const blockPos = $from.depth > 0 ? $from.before($from.depth) : selection.from;
  const before = doc.resolve(blockPos).nodeBefore;
  if (before?.type.name === "table") {
    const pos = blockPos - before.nodeSize;
    return tables.find((t) => t.pos === pos) ?? null;
  }
  return null;
}

export function planChartInsert(editor: Editor): ChartInsertPlan {
  const tables = listTables(editor.state.doc);
  if (tables.length === 0) return { action: "none" };
  const near = tableAtSelection(editor, tables);
  if (near) return { action: "insert", table: near };
  if (tables.length === 1) return { action: "insert", table: tables[0]! };
  return { action: "pick", tables, initial: nearestTableIndex(editor, tables) };
}

/**
 * The table to preselect in the picker: the one just above the cursor, else the one just below (the cursor is
 * before every table).
 */
export function nearestTableIndex(editor: Editor, tables: readonly DocTable[]): number {
  const at = editor.state.selection.from;
  let above = -1;
  for (let i = 0; i < tables.length; i++) {
    if (tables[i]!.end <= at) above = i;
  }
  if (above >= 0) return above;
  const below = tables.findIndex((t) => t.pos >= at);
  return below >= 0 ? below : 0;
}

/** What a column is measured in: the symbol its cells carry ("$", "%"), else the "(...)" in its header, else nothing. */
function columnUnitKey(header: string, cells: readonly string[]): string {
  const tally = new Map<string, number>();
  for (const text of cells) {
    const u = parseNumericCell(text)?.unit;
    if (u) tally.set(u, (tally.get(u) ?? 0) + 1);
  }
  let best = "";
  let n = 0;
  for (const [u, c] of tally) {
    if (c > n) {
      best = u;
      n = c;
    }
  }
  if (best) return best;
  const hint = /\(([^()]{1,24})\)\s*$/.exec(header)?.[1]?.trim().toLowerCase();
  return hint ?? "";
}

/**
 * The columns a new chart plots. Every mostly-numeric column, except one measured in a different unit from most of
 * the others ("Frontier price index (2024 = 100)" beside USD prices): it would flatten or distort the rest, so it is
 * left out and the analyst can add it back in Edit. With no clear majority (two columns, two units) nothing is left out.
 */
export function defaultValueCols(table: DocTable, valueCols: readonly number[]): number[] {
  if (valueCols.length < 3) return [...valueCols];
  const rows: string[][] = [];
  table.node.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(cell.textContent));
    rows.push(cells);
  });
  const header = rows[0] ?? [];
  const body = rows.slice(1);
  const keyOf = new Map<number, string>();
  for (const c of valueCols) {
    keyOf.set(
      c,
      columnUnitKey(
        header[c] ?? "",
        body.map((r) => r[c] ?? "")
      )
    );
  }
  const groups = new Map<string, number>();
  for (const k of keyOf.values()) groups.set(k, (groups.get(k) ?? 0) + 1);
  const sorted = [...groups.entries()].sort((a, b) => b[1] - a[1]);
  const top = sorted[0]!;
  if (top[1] < 2 || (sorted[1] && sorted[1][1] === top[1])) return [...valueCols];
  return valueCols.filter((c) => keyOf.get(c) === top[0]);
}

const TIME_LABEL =
  /^(?:(?:19|20)\d{2}[EFAPefap]?|FY\s?\d{2,4}[EFAPefap]?|Q[1-4](?:\s*['’]?\d{2,4})?|H[12](?:\s*['’]?\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*['’]?\d{2,4})?)$/i;

/** Years, quarters and months read as a line; everything else as bars; one series of shares that sum to 100 as a pie. */
export function suggestKind(
  categories: readonly string[],
  values: readonly (number | null)[][],
  unit: string | null
): ChartKind {
  if (categories.length >= 3 && categories.every((c) => TIME_LABEL.test(c.trim()))) return "line";
  if (unit === "%" && values.length === 1 && categories.length >= 2 && categories.length <= 8) {
    const col = values[0]!;
    const sum = col.reduce<number>((a, v) => a + (v ?? 0), 0);
    if (col.every((v) => v !== null && v > 0) && sum >= 99 && sum <= 101) return "pie";
  }
  return "bar";
}

export type InsertChartResult = { ok: true; cid: string } | { ok: false; message: string };

/** Insert a chart block for `table`, right after it, and select it. */
export function insertChartForTable(editor: Editor, table: DocTable): InsertChartResult {
  const first = chartSpecFromTable(table.node.toJSON(), {}, table.caption);
  // Plot only the columns that share a unit, when one stands apart; read the data again for just those.
  let spec = first;
  if (!isChartError(first)) {
    const cols = defaultValueCols(table, first.valueCols);
    if (cols.length !== first.valueCols.length) {
      spec = chartSpecFromTable(table.node.toJSON(), { valueCols: cols }, table.caption);
    }
  }
  if (isChartError(spec)) {
    return {
      ok: false,
      message:
        spec.code === "no-numbers" || spec.code === "empty"
          ? "This table has no numbers to chart yet."
          : spec.error,
    };
  }
  const chartType = editor.schema.nodes.chart;
  if (!chartType) return { ok: false, message: "Charts are not available in this simpledoc." };

  const tr = editor.state.tr;
  let tableId = table.tid;
  if (!tableId) {
    tableId = newId();
    tr.setNodeMarkup(table.pos, undefined, { ...table.node.attrs, tid: tableId });
  }
  const cid = newId();
  const chart = chartType.create({
    cid,
    tableId,
    kind: suggestKind(
      spec.categories,
      spec.series.map((s) => s.values),
      spec.unit
    ),
    title: spec.title,
    labelCol: spec.labelCol,
    valueCols: spec.valueCols,
  });
  tr.insert(table.end, chart);
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.setNodeSelection(table.end);
  editor.view.focus();
  return { ok: true, cid };
}
