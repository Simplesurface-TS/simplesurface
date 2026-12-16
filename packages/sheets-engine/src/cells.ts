/**
 * A workbook's cells as code reads them: every cell's formula (shared formulas expanded to each cell's own text), its
 * saved value (the engine's stamp, or the editor's own on a save from OnlyOffice or Excel), its number format and
 * whether it is bold; the workbook's defined names; and what it holds that the engine would drop if it re-wrote the
 * file (charts, data validation, notes, pivots, pictures). Read at the byte level, nothing evaluated: values are only
 * as true as the file's own, which is why every workbook Moe makes is stamped first (phase 0).
 */
import { CELL, attr, readParts, sheetsOf, text, type Parts } from "./xlsx-package.js";
import { cellOf, cellName, shiftFormula } from "./formula.js";
import type { CellValue, SheetValues } from "./types.js";

export type Cell = {
  /** The formula without its "=", or absent for a typed-in cell. */
  f?: string;
  /** The value: typed in, or the formula's saved result. Absent for an empty or unresolved cell. */
  v?: CellValue;
  /** The number format code ("0.0%", "#,##0"), when the cell has one other than General. */
  fmt?: string;
  bold?: boolean;
};

export type SheetCells = { name: string; cells: Map<string, Cell> };

export type WorkbookCells = {
  sheets: SheetCells[];
  names: { name: string; formula: string; sheet?: number }[];
  /** Parts the engine cannot write back: a re-write by the engine would lose them. */
  wouldLose: string[];
};

const BUILTIN_FORMATS: Record<number, string> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  14: "mm-dd-yy",
};

const ENT: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unxml = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return ENT[e] ?? m;
  });

/** The text of every <t> in a string item (rich text runs joined; phonetic runs left out). */
const itemText = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)]
    .map((m) => unxml(m[1] ?? ""))
    .join("");

function sharedStrings(parts: Parts): string[] {
  const xml = text(parts, "xl/sharedStrings.xml");
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((m) =>
    itemText(m[1] ?? "")
  );
}

/** Each cell style (s="n") as its number format and boldness. */
function styles(parts: Parts): { fmt?: string; bold?: boolean }[] {
  const xml = text(parts, "xl/styles.xml");
  if (!xml) return [];
  const fmts = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId"));
    const code = attr(m[0], "formatCode");
    if (code !== undefined) fmts.set(id, unxml(code));
  }
  const fontsXml = /<fonts\b[^>]*>([\s\S]*?)<\/fonts>/.exec(xml)?.[1] ?? "";
  const bold = [...fontsXml.matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map((m) =>
    /<b\b(?![^>]*val="(?:0|false)")[^>]*\/?>/.test(m[1] ?? "")
  );
  const xfsXml = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  return [...xfsXml.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    const fontId = Number(attr(m[0], "fontId") ?? 0);
    const fmt = id ? (fmts.get(id) ?? BUILTIN_FORMATS[id]) : undefined;
    return { ...(fmt ? { fmt } : {}), ...(bold[fontId] ? { bold: true } : {}) };
  });
}

/**
 * The parts a re-write by the engine would drop (study §4: charts, notes; pivots, pictures). A sheet's data validation
 * is kept through a re-write (validations.ts keepValidations), except a rule held in the sheet's extension list
 * (`x14:dataValidation`): that one is named with its sheet and cells, so a refusal names the real cells.
 */
function lossyParts(parts: Parts, sheetXml: string[], names: string[]): string[] {
  const out = new Set<string>();
  for (const name of parts.keys()) {
    if (/^xl\/charts\//.test(name)) out.add("chart");
    else if (/^xl\/pivot(Tables|Cache)\//.test(name)) out.add("pivot table");
    else if (/^xl\/(comments|threadedComments)/.test(name)) out.add("note");
    else if (/^xl\/media\//.test(name)) out.add("picture");
    else if (/^xl\/vbaProject/.test(name)) out.add("macro");
  }
  sheetXml.forEach((x, i) => {
    const cells = [...x.matchAll(/<x14:dataValidation\b[\s\S]*?<\/x14:dataValidation>/g)].flatMap(
      (m) => (/<xm:sqref>([^<]*)<\/xm:sqref>/.exec(m[0])?.[1] ?? "").split(/\s+/).filter(Boolean)
    );
    if (!cells.length) return;
    const sheet = names[i] ?? "";
    const at = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet}'`;
    out.add(`a dropdown on ${cells.map((c) => `${at}!${c}`).join(", ")}`);
  });
  return [...out];
}

/** Every cell of the workbook as saved (see the file's head). */
export function readCells(bytes: Uint8Array): WorkbookCells {
  const parts = readParts(bytes);
  const strings = sharedStrings(parts);
  const xfs = styles(parts);
  const sheets: SheetCells[] = [];
  const xmls: string[] = [];
  for (const s of sheetsOf(parts)) {
    const xml = text(parts, s.part) ?? "";
    xmls.push(xml);
    const cells = new Map<string, Cell>();
    const shared = new Map<string, { f: string; col: number; row: number }>();
    for (const m of xml.matchAll(CELL)) {
      const attrs = m[1] ?? "";
      const inner = m[2] ?? "";
      const ref = attr(attrs, "r");
      if (!ref) continue;
      const at = cellOf(ref);
      const cell: Cell = {};
      const style = xfs[Number(attr(attrs, "s") ?? 0)];
      if (style?.fmt) cell.fmt = style.fmt;
      if (style?.bold) cell.bold = true;
      const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
      if (fm) {
        const fa = fm[1] ?? "";
        const body = unxml(fm[2] ?? "");
        const si = attr(fa, "si");
        if (attr(fa, "t") === "shared" && si !== undefined) {
          if (body && at) shared.set(si, { f: body, ...at });
          const master = shared.get(si);
          if (master && at)
            cell.f = shiftFormula(master.f, at.row - master.row, at.col - master.col);
        } else if (body) cell.f = body;
      }
      const t = attr(attrs, "t");
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      if (t === "inlineStr")
        cell.v = itemText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
      else if (v !== undefined) {
        if (t === "s") cell.v = strings[Number(v)] ?? "";
        else if (t === "str") cell.v = unxml(v);
        else if (t === "b") cell.v = v === "1" || v === "true";
        else if (t === "e") cell.v = { error: unxml(v) };
        else if (v.trim() !== "") {
          const n = Number(v);
          if (Number.isFinite(n)) cell.v = n;
        }
      }
      if (cell.f !== undefined || cell.v !== undefined) cells.set(ref.replace(/\$/g, ""), cell);
    }
    sheets.push({ name: s.name, cells });
  }
  const wb = text(parts, "xl/workbook.xml") ?? "";
  const names = [...wb.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)].map((m) => {
    const scope = attr(m[1] ?? "", "localSheetId");
    return {
      name: unxml(attr(m[1] ?? "", "name") ?? ""),
      formula: unxml(m[2] ?? ""),
      ...(scope !== undefined ? { sheet: Number(scope) } : {}),
    };
  });
  return {
    sheets,
    names,
    wouldLose: lossyParts(
      parts,
      xmls,
      sheets.map((x) => x.name)
    ),
  };
}

/** A sheet by name, case aside. */
export function sheetNamed(book: WorkbookCells, name: string): SheetCells | undefined {
  const k = name.trim().toLowerCase();
  return book.sheets.find((s) => s.name.toLowerCase() === k);
}

/** The engine's computed values laid over the saved ones (the file as it will be handed over, before the stamp). */
export function withValues(book: WorkbookCells, values: SheetValues): WorkbookCells {
  return {
    ...book,
    sheets: book.sheets.map((s) => {
      const got = values[s.name];
      if (!got) return s;
      const cells = new Map(s.cells);
      for (const [ref, v] of Object.entries(got)) {
        const c = cells.get(ref);
        if (c) cells.set(ref, { ...c, v });
      }
      return { ...s, cells };
    }),
  };
}

/** The cells of a rectangle, row by row: "B2:D9" on one sheet. */
export function cellsIn(
  sheet: SheetCells,
  from: { col: number; row: number },
  to: { col: number; row: number }
): { ref: string; cell: Cell | undefined }[] {
  const out: { ref: string; cell: Cell | undefined }[] = [];
  for (let r = Math.min(from.row, to.row); r <= Math.max(from.row, to.row); r++)
    for (let c = Math.min(from.col, to.col); c <= Math.max(from.col, to.col); c++) {
      const ref = cellName(c, r);
      out.push({ ref, cell: sheet.cells.get(ref) });
    }
  return out;
}
