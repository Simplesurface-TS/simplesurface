/**
 * Cells written into an existing worksheet's XML at the byte level: each cell goes into its row in column order (a
 * row that is not there is made, in row order), a cell already at that address is replaced, and the sheet's
 * <dimension> grows to hold them. Nothing else in the sheet changes. Used for the Inputs sheet's provenance column
 * (sources.ts), next to cells the script wrote.
 */
import { attr } from "./xlsx-package.js";
import { cellName, cellOf } from "./formula.js";

/** One cell: its address ("H4") and its whole `<c>` element. */
export type PutCell = { ref: string; xml: string };

const ROW = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const CELL_IN_ROW = /<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g;

/** The column number of a `<c>` element's r attribute ("C12" → 3), or 0 when it has none. */
const colOfCell = (cellXml: string): number => {
  const r = attr(/^<c\b([^>]*?)(?:\/>|>)/.exec(cellXml)?.[1] ?? "", "r");
  return r ? (cellOf(r)?.col ?? 0) : 0;
};

/** The row's cells with `put` placed in column order (same address replaced). */
function mergeRow(inner: string, put: PutCell[]): string {
  const cells = [...inner.matchAll(CELL_IN_ROW)].map((m) => m[0]);
  const byCol = new Map<number, string>();
  for (const c of cells) byCol.set(colOfCell(c), c);
  for (const p of put) byCol.set(cellOf(p.ref)!.col, p.xml);
  return [...byCol.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => c)
    .join("");
}

/** The sheet's XML with `cells` written in. A sheet with no <sheetData> is returned as it was. */
export function putCells(xml: string, cells: PutCell[]): string {
  if (!cells.length) return xml;
  const byRow = new Map<number, PutCell[]>();
  for (const c of cells) {
    const p = cellOf(c.ref);
    if (!p) continue;
    const list = byRow.get(p.row) ?? [];
    list.push(c);
    byRow.set(p.row, list);
  }
  const open = /<sheetData\b[^>]*\/>|<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml);
  if (!open) return xml;
  const body = open[1] ?? "";
  const rows: { r: number; xml: string }[] = [];
  const seen = new Set<number>();
  for (const m of body.matchAll(ROW)) {
    const r = Number(attr(m[1] ?? "", "r") ?? 0);
    const put = byRow.get(r);
    if (put) {
      seen.add(r);
      rows.push({ r, xml: `<row${m[1] ?? ""}>${mergeRow(m[2] ?? "", put)}</row>` });
    } else rows.push({ r, xml: m[0] });
  }
  for (const [r, put] of byRow)
    if (!seen.has(r)) rows.push({ r, xml: `<row r="${r}">${mergeRow("", put)}</row>` });
  rows.sort((a, b) => a.r - b.r);
  // A row's `spans` would no longer cover the new cells: dropped (it is only a hint) on the rows written to.
  const out = rows
    .map((x) =>
      byRow.has(x.r) ? x.xml.replace(/^<row\b([^>]*?)\sspans="[^"]*"/, "<row$1") : x.xml
    )
    .join("");
  let next = `${xml.slice(0, open.index)}<sheetData>${out}</sheetData>${xml.slice(open.index + open[0].length)}`;
  // The dimension grows to hold the new cells (Excel reads it as a hint; a stale one is harmless but wrong).
  next = next.replace(/<dimension\b[^>]*\bref="([^"]*)"[^>]*\/>/, (whole, ref: string) => {
    const [a, b] = ref.split(":");
    const lo = cellOf(a ?? "");
    const hi = cellOf(b ?? a ?? "");
    if (!lo || !hi) return whole;
    let maxCol = hi.col;
    let maxRow = hi.row;
    for (const c of cells) {
      const p = cellOf(c.ref);
      if (!p) continue;
      maxCol = Math.max(maxCol, p.col);
      maxRow = Math.max(maxRow, p.row);
    }
    return whole.replace(ref, `${cellName(lo.col, lo.row)}:${cellName(maxCol, maxRow)}`);
  });
  return next;
}
