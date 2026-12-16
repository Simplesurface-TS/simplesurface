/**
 * The Sources sheet of a simplesheet, written by code (study §6): one row per input the model declared, with a LIVE
 * link to the input cell (`='Inputs'!B2`), so the row keeps pointing at the right cell through any insert, in our
 * engine, in OnlyOffice and in Excel; and the input's kind (a source, the analyst's own figure, Moe's assumption), its
 * source, where in it, and the exact words. The model declares (inputs.json); code writes the rows. The same sheet is
 * the export, and Moe reads it like any sheet.
 *
 * Written at the byte level into the original package, as the Ties sheet is. A Sources sheet the script wrote itself
 * is replaced: on a simplesheet the declared inputs are the record.
 *
 * The box's trace check reads this sheet: a row whose Kind holds the word "assumption" exempts the cells it names
 * (apps/file-box/box/xlsx_checks.py labelled_assumptions), so the kinds' words keep that word.
 *
 * Columns A-G are the ones Moe's set_source writes by letter (sheets/tool.ts); a web source's link is column H. Below
 * the inputs, the sources the chat read are listed with their links (phase 0's Sources sheet had them). On the Inputs
 * sheet, code adds one column after the last used one: on each input's row, whose the figure is and its source, as a
 * live formula over the input's Sources row, so a set_source later shows there too.
 */
import { parseCellRef, addSheet, formula, inline, quoteSheet, sheetXml } from "./ties.js";
import { readCells, sheetNamed } from "./cells.js";
import { cellName, cellOf } from "./formula.js";
import { putCells, type PutCell } from "./put-cells.js";
import { readParts, setText, sheetsOf, text, writeParts, type Parts } from "./xlsx-package.js";

export type InputBasis = "source" | "analyst" | "assumption";

/** One entry of the model's inputs.json, as far as code reads it. */
export type InputDecl = {
  /** The input cell: "'Inputs'!B2". */
  cell?: unknown;
  label?: unknown;
  /** "source": read in a source; "analyst": the analyst gave it in the chat; "assumption": Moe's own. */
  basis?: unknown;
  /** The source's title as the analyst knows it (a source), or nothing. */
  source?: unknown;
  /** Page, table or line in the source. */
  where?: unknown;
  /** The exact words holding the figure: from the source, or from the analyst's message. */
  quote?: unknown;
  /** The source's web link (code fills it from the material; the model may give it too). */
  url?: unknown;
  /** The scenario switch: the one input cell that picks the scenario. */
  switch?: unknown;
};

export type SourcesWords = {
  id: string;
  kind: string;
  input: string;
  value: string;
  source: string;
  where: string;
  quote: string;
  /** The kinds: a source, the analyst's own figure, Moe's assumption. */
  kind_source: string;
  kind_analyst: string;
  kind_assumption: string;
  /** The one line of a sheet with no declared inputs. */
  none: string;
  /** The web link's column header. */
  link: string;
  /** The title of the block listing the sources the chat read, below the inputs. */
  read: string;
  /** The header of the column code adds on the Inputs sheet: whose each figure is, and its source. */
  provenance: string;
  /** The scenario switch's kind: the analyst's to set, neither a source nor an assumption. Absent: Moe's assumption. */
  kind_switch?: string;
  /** "{{title}} (a file Moe made earlier: not a source)": such a file in the list of sources the chat read. */
  read_moe?: string;
};

/**
 * A source the chat read, listed below the inputs: its number in the chat, title and web link (or none), and whether it
 * is a file Moe made earlier (listed as such, never as a source).
 */
type ReadSource = { n: number; title: string; url: string | null; moeMade?: boolean };

/** A declared input as code reads it: its cell resolved on a sheet of the workbook. */
export type Declared = {
  sheet: string;
  cell: string;
  label: string;
  basis: InputBasis;
  source: string;
  where: string;
  quote: string;
  /** The source's web link, http or https only; empty otherwise. */
  url: string;
  switch: boolean;
};

export type SourcesProblem =
  | { kind: "bad_cell"; label: string; cell: string; sheets: string[] }
  | { kind: "bad_basis"; label: string; cell: string };

const str = (v: unknown) =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";

/** A web link (http or https), else empty: an address of ours (document://) never reaches a cell. */
export const webLink = (url: string): string =>
  /^https?:\/\/\S+$/i.test(url) ? url.slice(0, 2000) : "";

/** The declarations code can use, and what is wrong with the others. */
export function declaredInputs(
  entries: InputDecl[],
  sheetNames: string[]
): { inputs: Declared[]; problems: SourcesProblem[] } {
  const byName = new Map(sheetNames.map((n) => [n.toLowerCase(), n]));
  const inputs: Declared[] = [];
  const problems: SourcesProblem[] = [];
  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    const cell = str(e.cell);
    const label = str(e.label) || cell;
    const ref = cell ? parseCellRef(cell) : null;
    const sheet = ref ? byName.get(ref.sheet.toLowerCase()) : undefined;
    if (!ref || !sheet) {
      problems.push({ kind: "bad_cell", label, cell, sheets: sheetNames });
      continue;
    }
    const basis = str(e.basis).toLowerCase();
    if (basis !== "source" && basis !== "analyst" && basis !== "assumption") {
      problems.push({ kind: "bad_basis", label, cell });
      continue;
    }
    inputs.push({
      sheet,
      cell: ref.cell,
      label,
      basis,
      source: str(e.source),
      where: str(e.where),
      quote: str(e.quote).slice(0, 500),
      url: webLink(str(e.url)),
      switch: e.switch === true,
    });
  }
  return { inputs, problems };
}

/** Writes (or rewrites) the Sources sheet from the declared inputs, and the provenance column on the Inputs sheet. */
export function writeSources(
  bytes: Uint8Array,
  inputs: Declared[],
  words: SourcesWords,
  sheetName = "Sources",
  /** The sources the chat read, listed below the inputs with their links. */
  read: ReadSource[] = []
): { bytes: Uint8Array; rows: number } {
  const parts = readParts(bytes);
  const sheets = sheetsOf(parts);
  if (
    !sheets.length ||
    !text(parts, "xl/_rels/workbook.xml.rels") ||
    !text(parts, "[Content_Types].xml")
  )
    return { bytes, rows: 0 };
  const header = [
    words.id,
    words.kind,
    words.input,
    words.value,
    words.source,
    words.where,
    words.quote,
    words.link,
  ];
  const rows: string[] = [
    `<row r="1">${header.map((h, i) => inline(`${"ABCDEFGH"[i]}1`, h)).join("")}</row>`,
  ];
  /** Each input's row on the Sources sheet, for the Inputs sheet's column. */
  const rowOf = new Map<Declared, number>();
  let s = 0;
  let a = 0;
  let r = 1;
  for (const d of inputs) {
    r++;
    rowOf.set(d, r);
    const id = d.basis === "source" ? `S${++s}` : `A${++a}`;
    const kind =
      d.switch && words.kind_switch
        ? words.kind_switch
        : d.basis === "source"
          ? words.kind_source
          : d.basis === "analyst"
            ? words.kind_analyst
            : words.kind_assumption;
    const cells = [
      inline(`A${r}`, id),
      inline(`B${r}`, kind),
      inline(`C${r}`, d.label),
      formula(`D${r}`, `${quoteSheet(d.sheet)}!${d.cell}`),
    ];
    if (d.basis === "source" && d.source) cells.push(inline(`E${r}`, d.source));
    if (d.where) cells.push(inline(`F${r}`, d.where));
    if (d.quote) cells.push(inline(`G${r}`, d.quote));
    if (d.basis === "source" && d.url) cells.push(inline(`H${r}`, d.url));
    rows.push(`<row r="${r}">${cells.join("")}</row>`);
  }
  const count = r - 1;
  if (r === 1) rows.push(`<row r="${++r}">${inline(`A${r}`, words.none)}</row>`);
  // The sources the chat read, with their links, after one blank row. No live link in D, so Moe's tools never take a
  // row of it for an input.
  if (read.length) {
    r += 2;
    rows.push(`<row r="${r}">${inline(`A${r}`, words.read)}</row>`);
    for (const x of read) {
      r++;
      const title =
        x.moeMade && words.read_moe ? words.read_moe.replace(/\{\{title\}\}/g, x.title) : x.title;
      const cells = [inline(`A${r}`, `[${x.n}]`), inline(`C${r}`, title)];
      const url = webLink(x.url ?? "");
      if (url) cells.push(inline(`H${r}`, url));
      rows.push(`<row r="${r}">${cells.join("")}</row>`);
    }
  }
  const xml = sheetXml(rows, [6, 18, 40, 14, 40, 24, 60, 50]);
  const existing = sheets.find((x) => x.name.trim().toLowerCase() === sheetName.toLowerCase());
  if (existing) setText(parts, existing.part, xml);
  else addSheet(parts, sheets, sheetName, xml);
  writeProvenance(parts, inputs, rowOf, sheetName, words.provenance);
  return { bytes: writeParts(parts), rows: count };
}

/**
 * The provenance column on each sheet that holds declared inputs (the Inputs sheet): one column after the last used
 * one, its header on the sheet's header row (row 1, where the table's own header is; walk 18 Nov: it sat in G2, on the
 * switch's row), and on each input's row a live formula over the input's Sources row: its kind, then ": " and its
 * source when it has one ("Source: IEA Heat Pumps 2025", "Moe's assumption"). Inputs on one row (Low | Base | High) are
 * joined with " · ". The scenario switch has its own ("Your scenario switch").
 */
function writeProvenance(
  parts: Parts,
  inputs: Declared[],
  rowOf: Map<Declared, number>,
  sourcesName: string,
  header: string
): void {
  const bySheet = new Map<string, Declared[]>();
  for (const d of inputs) {
    if (d.sheet.trim().toLowerCase() === sourcesName.toLowerCase()) continue;
    bySheet.set(d.sheet, [...(bySheet.get(d.sheet) ?? []), d]);
  }
  if (!bySheet.size) return;
  const book = readCells(writeParts(parts));
  const refs = sheetsOf(parts);
  const src = quoteSheet(sourcesName);
  const piece = (n: number) => `${src}!$B$${n}&IF(${src}!$E$${n}="","",": "&${src}!$E$${n})`;
  for (const [name, list] of bySheet) {
    const ref = refs.find((x) => x.name === name);
    const sheet = sheetNamed(book, name);
    const xml = ref ? text(parts, ref.part) : null;
    if (!ref || !sheet || !xml) continue;
    let last = 0;
    for (const k of sheet.cells.keys()) last = Math.max(last, cellOf(k)?.col ?? 0);
    const col = last + 1;
    const byRow = new Map<number, number[]>();
    for (const d of list) {
      const p = cellOf(d.cell);
      const at = rowOf.get(d);
      if (p && at) byRow.set(p.row, [...(byRow.get(p.row) ?? []), at]);
    }
    if (!byRow.size) continue;
    const put: PutCell[] = [];
    // The header goes on row 1 unless an input sits there; then on the row above the first input, when free.
    const first = Math.min(...byRow.keys());
    const headRow = !byRow.has(1) ? 1 : first > 1 && !byRow.has(first - 1) ? first - 1 : 0;
    if (headRow) {
      const h = cellName(col, headRow);
      put.push({ ref: h, xml: inline(h, header) });
    }
    for (const [row, at] of byRow) {
      const c = cellName(col, row);
      put.push({ ref: c, xml: formula(c, [...new Set(at)].map(piece).join(`&" · "&`)) });
    }
    setText(parts, ref.part, putCells(xml, put));
  }
}

/**
 * The sources the chat read, as a sheet of their own, for a workbook whose build wrote none (a plain .xlsx, not a
 * simplesheet: there the Sources sheet is written from inputs.json). One row per source: its number in the chat, its
 * title, and its web link (http or https only). The bytes come back unchanged when the workbook already has a sheet of
 * that name, or there is nothing to list.
 */
export function writeSourceList(
  bytes: Uint8Array,
  read: ReadSource[],
  header: { id: string; source: string; link: string },
  sheetName = "Sources"
): { bytes: Uint8Array; rows: number } {
  const list = read.filter((x) => x.title.trim());
  if (!list.length) return { bytes, rows: 0 };
  const parts = readParts(bytes);
  const sheets = sheetsOf(parts);
  if (
    !sheets.length ||
    !text(parts, "xl/_rels/workbook.xml.rels") ||
    !text(parts, "[Content_Types].xml") ||
    sheets.some((s) => s.name.trim().toLowerCase() === sheetName.toLowerCase())
  )
    return { bytes, rows: 0 };
  const rows = [
    `<row r="1">${inline("A1", header.id)}${inline("B1", header.source)}${inline("C1", header.link)}</row>`,
  ];
  list.forEach((x, i) => {
    const r = i + 2;
    const url = webLink(x.url ?? "");
    rows.push(
      `<row r="${r}">${inline(`A${r}`, `[${x.n}]`)}${inline(`B${r}`, x.title.trim())}${url ? inline(`C${r}`, url) : ""}</row>`
    );
  });
  addSheet(parts, sheets, sheetName, sheetXml(rows, [6, 60, 60]));
  return { bytes: writeParts(parts), rows: list.length };
}
