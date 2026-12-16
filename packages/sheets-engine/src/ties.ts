/**
 * The Ties sheet, written by code (study §6 and §8.3): one row per stated total the model declared, with Ours a formula
 * pointing at the cell the model names as the one where it computed that total, Source the stated figure, and
 * Difference Ours - Source. The model declares; code writes the rows and the checks verify them. The sheet can't come
 * out empty when totals exist, and with none it says so in one line.
 *
 * Written at the byte level into the original package (a new worksheet part, or the parts of an empty Ties sheet the
 * script left), so nothing else in the workbook changes. Formula cells carry no value here: the engine computes them
 * and the stamp fills them in, like every other formula.
 */
import {
  attr,
  colLetters,
  escapeXml,
  readParts,
  setText,
  sheetsOf,
  text,
  writeParts,
  type Parts,
  type SheetRef,
} from "./xlsx-package.js";

/** One entry of the model's stated_totals.json, as far as the Ties sheet reads it. */
export type TieEntry = {
  what?: unknown;
  value?: unknown;
  unit?: unknown;
  period?: unknown;
  quote?: unknown;
  /** The cell where the model computed this total from its parts: "Model!D10", "'P&L'!$C$12". */
  cell?: unknown;
  /** Why this total can't be tied (only when its parts cannot be found in the source). */
  cant_tie?: unknown;
};

/** The sheet's words (a Bench table at the caller). `none` is the one line of a Ties sheet with nothing to tie. */
export type TiesWords = {
  what: string;
  ours: string;
  source: string;
  difference: string;
  unit: string;
  period: string;
  quote: string;
  none: string;
};

/** What a declared entry lacked, so no row could tie it; the caller words it for the model. */
export type TieProblem =
  | { kind: "no_cell"; what: string }
  | { kind: "bad_cell"; what: string; cell: string; sheets: string[] };

export type TiesResult = {
  bytes: Uint8Array;
  /** "added" a new sheet, "replaced" an empty one the script made, or "kept" the rows the script wrote itself. */
  action: "added" | "replaced" | "kept";
  rows: number;
  problems: TieProblem[];
};

/**
 * The prefix of a can't-tie row's Ours cell. Code's contract with the box's check (xlsx_checks.ties reads "can't tie"
 * to tell such a row from a tie), so it is not a Bench word.
 */
const CANT_TIE = "can't tie: ";

const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const SHEET_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const str = (v: unknown) =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";

/** "'P&L'!$C$12" → { sheet: "P&L", cell: "C12" }; null when it is not one cell on one sheet. */
export function parseCellRef(ref: string): { sheet: string; cell: string } | null {
  const m = /^\s*=?\s*(?:'((?:[^']|'')+)'|([^'!:]+))!\$?([A-Za-z]{1,3})\$?(\d{1,7})\s*$/.exec(ref);
  if (!m) return null;
  const sheet = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2].trim();
  const row = Number(m[4]);
  if (!sheet || row < 1 || row > 1_048_576) return null;
  return { sheet, cell: `${m[3].toUpperCase()}${row}` };
}

export const quoteSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;

export const inline = (ref: string, s: string) =>
  `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(s)}</t></is></c>`;
const number = (ref: string, n: number) => `<c r="${ref}"><v>${String(n)}</v></c>`;
export const formula = (ref: string, f: string) => `<c r="${ref}"><f>${escapeXml(f)}</f></c>`;

/** Whether a sheet's XML holds anything below its first row (a Ties sheet the script filled itself). */
function hasRowsBelowHeader(xml: string): boolean {
  for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(m[1], "r") ?? 0);
    if (r > 1 && m[2] && /<c\b[^>]*>[\s\S]*?<(v|f|is)\b/.test(m[2])) return true;
  }
  return false;
}

export function sheetXml(rows: string[], widths: number[]): string {
  const cols = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols>` +
    `<sheetData>${rows.join("")}</sheetData>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `</worksheet>`
  );
}

/** A new worksheet part, appended as the last tab (so no sheet index a defined name or print area holds moves). */
export function addSheet(parts: Parts, sheets: SheetRef[], name: string, xml: string): void {
  let n = 1;
  while (parts.has(`xl/worksheets/sheet${n}.xml`)) n++;
  const part = `xl/worksheets/sheet${n}.xml`;
  setText(parts, part, xml);
  const rels = text(parts, "xl/_rels/workbook.xml.rels")!;
  const ids = new Set([...rels.matchAll(/\sId="([^"]+)"/g)].map((m) => m[1]));
  let k = ids.size + 1;
  while (ids.has(`rId${k}`)) k++;
  const rid = `rId${k}`;
  setText(
    parts,
    "xl/_rels/workbook.xml.rels",
    rels.replace(
      /<\/Relationships>\s*$/,
      `<Relationship Id="${rid}" Type="${SHEET_REL}" Target="worksheets/sheet${n}.xml"/></Relationships>`
    )
  );
  const ct = text(parts, "[Content_Types].xml")!;
  setText(
    parts,
    "[Content_Types].xml",
    ct.replace(
      /<\/Types>\s*$/,
      `<Override PartName="/${part}" ContentType="${SHEET_TYPE}"/></Types>`
    )
  );
  const wb = text(parts, "xl/workbook.xml")!;
  // The element binds its own r: prefix (as openpyxl writes every <sheet>), so it is right whatever the root declares.
  const sheetId = Math.max(0, ...sheets.map((s) => s.sheetId)) + 1;
  const tag = `<sheet xmlns:r="${REL_NS}" name="${escapeXml(name)}" sheetId="${sheetId}" r:id="${rid}"/>`;
  setText(parts, "xl/workbook.xml", wb.replace(/<\/sheets>/, `${tag}</sheets>`));
}

/**
 * Writes the Ties sheet from the declared totals. `entries` null means the model declared nothing usable (no
 * stated_totals.json): nothing is written, and the box's check asks for the declaration. A Ties sheet the script
 * already filled is kept as it is (a Bench skill that still asks the model to write it); an empty one is replaced.
 */
export function writeTies(
  bytes: Uint8Array,
  entries: TieEntry[] | null,
  words: TiesWords,
  sheetName = "Ties"
): TiesResult {
  if (entries === null) return { bytes, action: "kept", rows: 0, problems: [] };
  const parts = readParts(bytes);
  const sheets = sheetsOf(parts);
  if (
    !sheets.length ||
    !text(parts, "xl/_rels/workbook.xml.rels") ||
    !text(parts, "[Content_Types].xml")
  )
    return { bytes, action: "kept", rows: 0, problems: [] };
  const existing = sheets.find((s) => s.name.trim().toLowerCase() === sheetName.toLowerCase());
  const existingXml = existing ? text(parts, existing.part) : null;
  if (existing && existingXml !== null && hasRowsBelowHeader(existingXml))
    return { bytes, action: "kept", rows: 0, problems: [] };

  const byName = new Map(sheets.map((s) => [s.name.toLowerCase(), s.name]));
  const header = [
    words.what,
    words.ours,
    words.source,
    words.difference,
    words.unit,
    words.period,
    words.quote,
  ];
  const rows: string[] = [
    `<row r="1">${header.map((h, i) => inline(`${colLetters(i + 1)}1`, h)).join("")}</row>`,
  ];
  const problems: TieProblem[] = [];
  let r = 1;
  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    const value = typeof e.value === "number" && Number.isFinite(e.value) ? e.value : null;
    if (value === null) continue; // the box's check refuses an entry with no figure, and says why
    const what = str(e.what) || String(value);
    const cant = str(e.cant_tie);
    const declared = str(e.cell);
    const ref = declared ? parseCellRef(declared) : null;
    const target = ref ? byName.get(ref.sheet.toLowerCase()) : undefined;
    r++;
    const cells: string[] = [inline(`A${r}`, what)];
    if (target && ref) {
      cells.push(formula(`B${r}`, `${quoteSheet(target)}!${ref.cell}`));
      cells.push(number(`C${r}`, value));
      cells.push(formula(`D${r}`, `B${r}-C${r}`));
    } else if (cant) {
      cells.push(inline(`B${r}`, `${CANT_TIE}${cant}`));
      cells.push(number(`C${r}`, value));
    } else {
      // No row can tie it yet: the figure stands in Source with Ours empty, and the model is told what is missing.
      cells.push(number(`C${r}`, value));
      problems.push(
        declared
          ? { kind: "bad_cell", what, cell: declared, sheets: sheets.map((s) => s.name) }
          : { kind: "no_cell", what }
      );
    }
    // Words only: a unit, period or quote with no letter in it ("2025", "3,93,276") would sit in the sheet as a number
    // stored as text, and the figure is in Source already.
    const extra = [str(e.unit), str(e.period), str(e.quote).slice(0, 500)];
    extra.forEach((x, i) => {
      if (/\p{L}/u.test(x)) cells.push(inline(`${colLetters(5 + i)}${r}`, x));
    });
    rows.push(`<row r="${r}">${cells.join("")}</row>`);
  }
  if (r === 1) rows.push(`<row r="2">${inline("A2", words.none)}</row>`);
  const xml = sheetXml(rows, [44, 16, 16, 14, 12, 14, 60]);
  if (existing) setText(parts, existing.part, xml);
  else addSheet(parts, sheets, sheetName, xml);
  return {
    bytes: writeParts(parts),
    action: existing ? "replaced" : "added",
    rows: r - 1,
    problems,
  };
}
