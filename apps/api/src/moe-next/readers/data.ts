// Reads data files Moe is given: Excel (.xlsx), CSV, TSV and JSON. Every format becomes the same thing, a grid of
// rows, and the grid becomes passages that are markdown tables with the header row repeated, so a passage can be
// quoted on its own. Numbers stay exactly as stored. A formula is read by the result saved beside it. When a
// workbook lacks those results (openpyxl saves an empty one; a file that asks to be recalculated on open may hold a
// writer's placeholder 0), the sheets engine computes them (packages/sheets-engine, setting:sheets.engine_values) and
// they are read instead; where the engine can't run, such a formula reads as blank and the note says so, never as a
// made-up value. The .xlsx is read by hand (zip + sheet XML) rather than with a spreadsheet library, so a hostile file
// can only cost time and memory, both capped below.
import { strFromU8, Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate";
import { computeValues, stampValues } from "@simplesurface/sheets-engine";
import { defineTable, fill } from "../../moe-content/store.js";
import { engineValuesOn } from "../../sheets/switch.js";
import { toPassages } from "./passages.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS } from "./types.js";
import type { FileInput, FileReader, FileReading } from "./types.js";

/** Biggest file Moe will open at all. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** Most of one Excel sheet's XML read (about 50,000 rows). Past this the sheet is read in part. */
const MAX_SHEET_XML_BYTES = 8 * 1024 * 1024;
/** Biggest small part (workbook, shared strings, styles) that is unpacked. */
const MAX_PART_BYTES = 40 * 1024 * 1024;
/** Rows kept in memory per grid. At least 40 passages' worth even when every row is one character. */
const MAX_KEPT_ROWS = 20_000;

type GridRow = { n: number; cells: string[] };
type Grid = {
  /** Sheet name, or null for a file that is one table (CSV, TSV, JSON). */
  name: string | null;
  /** Row 0 is the header. `n` is the row's number in the file (JSON rows count from 1; its header is 0). */
  header: GridRow;
  rows: GridRow[];
  /** Number of the last row in the file, and whether the file goes on past what was read (so it is "more than"). */
  lastRow: number;
  lastRowIsLowerBound: boolean;
};
type Parsed = { ok: true; grids: Grid[]; extraNotes: string[] } | { ok: false; reason: string };

const fail = (reason: string): FileReading => ({ ok: false, reason });
const num = (n: number) => n.toLocaleString("en-US");

// ───────────────────────────── shared text helpers ─────────────────────────────

const cleanCell = (s: string) => s.replace(/[\r\n\t\v\f]+/g, " ").trim();

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false })
      .decode(bytes)
      .replace(/^\uFEFF/, "");
  } catch {
    // Excel on Windows saves CSV as Windows-1252, not UTF-8.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const isEmptyRow = (cells: string[]) => cells.every((c) => c === "");

/** Builds a grid from rows of cells, dropping blank rows and columns that are empty throughout. `rows` carry their
 *  file row numbers. The first non-blank row is the header. */
function makeGrid(
  name: string | null,
  all: GridRow[],
  lastRow: number,
  lastRowIsLowerBound: boolean
): Grid | null {
  const rows = all.filter((r) => !isEmptyRow(r.cells));
  if (!rows.length) return null;
  const width = Math.max(...rows.map((r) => r.cells.length));
  const keep: number[] = [];
  for (let c = 0; c < width; c++) if (rows.some((r) => (r.cells[c] ?? "") !== "")) keep.push(c);
  const shaped = rows.map((r) => ({ n: r.n, cells: keep.map((c) => r.cells[c] ?? "") }));
  return { name, header: shaped[0], rows: shaped.slice(1), lastRow, lastRowIsLowerBound };
}

// ───────────────────────────── CSV / TSV ─────────────────────────────

/** RFC 4180: quoted fields may hold the delimiter, quotes ("") and line breaks. Returns at most `keep` rows (each
 *  with its record number, blank lines counted) and the number of the last non-blank record. */
function parseDelimited(
  text: string,
  delim: string,
  keep: number
): { rows: GridRow[]; lastRow: number } {
  const rows: GridRow[] = [];
  let lastRow = 0;
  let record = 0;
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let atFieldStart = true;
  const endRecord = () => {
    cells.push(field);
    field = "";
    record++;
    if (!isEmptyRow(cells.map((c) => c.trim()))) {
      lastRow = record;
      if (rows.length < keep) rows.push({ n: record, cells: cells.map(cleanCell) });
    }
    cells = [];
    atFieldStart = true;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
    } else if (ch === delim) {
      cells.push(field);
      field = "";
      atFieldStart = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else {
      field += ch;
      atFieldStart = false;
    }
  }
  if (field !== "" || cells.length > 0) endRecord();
  return { rows, lastRow };
}

/** A .csv is usually comma-separated, but European exports use semicolons and some are tab-separated. */
function sniffDelimiter(text: string): string {
  const firstLine = text.slice(0, 4_000).split(/\r?\n/, 1)[0] ?? "";
  let inQ = false;
  const count: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in count) count[ch]++;
  }
  const [best, hits] = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  return hits > 0 ? best : ",";
}

function readDelimited(bytes: Uint8Array, kind: "csv" | "tsv"): Parsed {
  const text = decodeText(bytes);
  if (!text.trim()) return { ok: false, reason: "This file is empty." };
  const delim = kind === "tsv" ? "\t" : sniffDelimiter(text);
  const { rows, lastRow } = parseDelimited(text, delim, MAX_KEPT_ROWS);
  const grid = makeGrid(null, rows, lastRow, false);
  if (!grid) return { ok: false, reason: "This file has no data in it." };
  return { ok: true, grids: [grid], extraNotes: [] };
}

// ───────────────────────────── JSON ─────────────────────────────

/** A number as it was written in the file (0.10, 12345678901234567890), which JSON.parse alone would turn into a
 *  different string. Printed as a marker that is swapped for the digits after pretty-printing. */
class RawNumber {
  constructor(readonly source: string) {}
  toJSON() {
    return `\u0000${this.source}\u0000`;
  }
}
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof RawNumber);
const isScalar = (v: unknown) => v === null || typeof v !== "object" || v instanceof RawNumber;
const jsonCell = (v: unknown) =>
  v === null || v === undefined ? "" : v instanceof RawNumber ? v.source : String(v);

function readJson(bytes: Uint8Array): { parsed: Parsed } | { text: string } {
  const text = decodeText(bytes);
  if (!text.trim()) return { parsed: { ok: false, reason: "This file is empty." } };
  let value: unknown;
  try {
    // `context.source` (Node 21+) is the number as written; older runtimes fall back to the parsed number.
    value = JSON.parse(text, (_key, v: unknown, context?: { source?: string }) =>
      typeof v === "number" && context?.source ? new RawNumber(context.source) : v
    );
  } catch {
    return {
      parsed: { ok: false, reason: "This file isn't valid JSON, so Moe couldn't read it." },
    };
  }
  if (Array.isArray(value) && value.length === 0)
    return { parsed: { ok: false, reason: "This JSON file is empty." } };
  if (
    Array.isArray(value) &&
    value.every((item) => isPlainObject(item) && Object.values(item).every(isScalar))
  ) {
    const items = (value as Record<string, unknown>[]).slice(0, MAX_KEPT_ROWS);
    const columns = [...new Set(items.flatMap((item) => Object.keys(item)))];
    const rows = items.map(
      (item, i): GridRow => ({ n: i + 1, cells: columns.map((c) => cleanCell(jsonCell(item[c]))) })
    );
    const grid = makeGrid(
      null,
      [{ n: 0, cells: columns.map(cleanCell) }, ...rows],
      value.length,
      false
    );
    if (!grid) return { parsed: { ok: false, reason: "This JSON file has no data in it." } };
    return { parsed: { ok: true, grids: [grid], extraNotes: [] } };
  }
  return { text: JSON.stringify(value, null, 2).replace(/"\\u0000(.*?)\\u0000"/g, "$1") };
}

// ───────────────────────────── Excel (.xlsx) ─────────────────────────────

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
function unescapeXml(s: string): string {
  return s
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
      if (e[0] === "#") {
        const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      }
      return ENTITIES[e] ?? m;
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** All the text in a shared-string item or inline string, rich-text runs joined, phonetic hints dropped. */
function textOf(xml: string): string {
  const parts: string[] = [];
  for (const t of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g))
    parts.push(t[1]);
  return unescapeXml(parts.join(""));
}

const attr = (tag: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? undefined;

/** Column letters to a zero-based index: "A" → 0, "AB" → 27. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

/** Number formats Excel ships with that mean a date or time. The rest of the dates are custom formats. */
const BUILTIN_FORMATS: Record<number, string> = {
  14: "m/d/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
};
for (const id of [...range(27, 36), ...range(50, 58)]) BUILTIN_FORMATS[id] = "yyyy/m/d";
function range(a: number, b: number) {
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

type DateStyle = { date: "day" | "month" | null; time: boolean; seconds: boolean };

/** What a number format shows, or null when it is not a date or time format. */
function dateStyleOf(format: string): DateStyle | null {
  const f = format
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/[_*]./g, "")
    .replace(/\[(h+|m+|s+)\]/gi, "$1")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/am\/pm|a\/p/gi, "")
    .toLowerCase();
  const day = /d/.test(f);
  const time = /[hs]/.test(f);
  const month = /y/.test(f) || (!time && /m/.test(f));
  const date = day ? "day" : month ? "month" : null;
  if (!date && !time) return null;
  return { date, time, seconds: /s/.test(f) };
}

/** Which style numbers (the `s` on a cell) are dates, and how to show each. */
function dateStyles(stylesXml: string): Map<number, DateStyle> {
  const custom = new Map<number, string>();
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = attr(m[0], "numFmtId");
    const code = attr(m[0], "formatCode");
    if (id !== undefined && code !== undefined) custom.set(Number(id), unescapeXml(code));
  }
  const out = new Map<number, DateStyle>();
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  let i = 0;
  for (const m of xfs.matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    const format = custom.get(id) ?? BUILTIN_FORMATS[id];
    const style = format === undefined ? null : dateStyleOf(format);
    if (style) out.set(i, style);
    i++;
  }
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** An Excel serial date as text: 2024-03-31, 2024-03 (month and year only), 2024-03-31 14:30, or 14:30:15. */
function formatSerial(raw: string, style: DateStyle, date1904: boolean): string {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return raw;
  let day = Math.floor(serial);
  let secs = Math.round((serial - day) * 86_400);
  if (secs === 86_400) {
    day++;
    secs = 0;
  }
  const hms = (total: number) =>
    `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}${style.seconds ? `:${pad(total % 60)}` : ""}`;
  if (!style.date) return hms(Math.round(serial * 86_400)); // a time of day, or an elapsed time that may pass 24h
  // Excel counts 1900-02-29, a day that never existed, so serials before 61 sit one day later than the formula.
  const epoch = date1904
    ? Date.UTC(1904, 0, 1)
    : day < 61
      ? Date.UTC(1899, 11, 31)
      : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + day * 86_400_000);
  const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
  if (style.date === "month") return ymd;
  return `${ymd}-${pad(d.getUTCDate())}${style.time ? ` ${hms(secs)}` : ""}`;
}

type Workbook = {
  date1904: boolean;
  /** The file asks to be recalculated when opened (calcPr fullCalcOnLoad): its saved formula results may be stand-ins. */
  fullCalc: boolean;
  sheets: { name: string; path: string }[];
};

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ["xl"];
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function readWorkbook(workbookXml: string, relsXml: string): Workbook {
  const rels = new Map<string, { type: string; target: string }>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    if (id) rels.set(id, { type: attr(m[0], "Type") ?? "", target: attr(m[0], "Target") ?? "" });
  }
  const sheets: Workbook["sheets"] = [];
  for (const m of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const rid = /\sr:id="([^"]*)"/.exec(m[0])?.[1];
    const rel = rid ? rels.get(rid) : undefined;
    if (!rel || !/\/worksheet$/.test(rel.type)) continue; // chart sheets hold no cells
    sheets.push({
      name: unescapeXml(attr(m[0], "name") ?? `Sheet ${sheets.length + 1}`),
      path: resolveTarget(rel.target),
    });
  }
  return {
    date1904: /<workbookPr\b[^>]*date1904="(1|true)"/.test(workbookXml),
    fullCalc: /<calcPr\b[^>]*\sfullCalcOnLoad="(1|true)"/.test(workbookXml),
    sheets,
  };
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g))
    out.push(m[1] === undefined ? "" : textOf(m[1]));
  return out;
}

/** The first `maxBytes` of one part of a zip, and whether there was more. Streams so a huge sheet is never unpacked
 *  whole. */
function readPartPrefix(
  zip: Uint8Array,
  path: string,
  maxBytes: number
): { text: string; cut: boolean } | null {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  let found = false;
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  unzip.onfile = (file) => {
    if (file.name !== path) return;
    found = true;
    file.ondata = (err, chunk) => {
      if (err || cut) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size >= maxBytes) {
        cut = true;
        file.terminate();
      }
    };
    file.start();
  };
  unzip.push(zip, true);
  if (!found) return null;
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  let text = strFromU8(all.subarray(0, Math.min(size, maxBytes)));
  if (cut) text = text.slice(0, Math.max(text.lastIndexOf("</row>") + 6, 0));
  return { text, cut };
}

/** One sheet's XML. A sheet that fits is unpacked whole; a bigger one is read only as far as the cap. */
function readSheetPart(zip: Uint8Array, path: string): { text: string; cut: boolean } | null {
  const whole = unzipSync(zip, {
    filter: (f) => f.name === path && f.originalSize <= MAX_SHEET_XML_BYTES,
  })[path];
  if (whole) return { text: strFromU8(whole), cut: false };
  return readPartPrefix(zip, path, MAX_SHEET_XML_BYTES);
}

type SheetContext = {
  strings: string[];
  dates: Map<number, DateStyle>;
  date1904: boolean;
  /** Saved formula results are not read: the file asks to be recalculated and the engine could not compute it. */
  distrust: boolean;
};

/** The cells of one sheet, from the values Excel saved. Returns the rows (blank ones left out) with their row
 *  numbers, how many formulas there are, how many had no saved result, how many results were not trusted, and the
 *  number of the last non-blank row. */
function readSheetXml(xml: string, ctx: SheetContext) {
  const rows: GridRow[] = [];
  let lastRow = 0;
  let formulasWithoutResult = 0;
  let untrusted = 0;
  let formulas = 0;
  let stored = 0;
  let storedNonZero = 0;
  let rowIndex = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    rowIndex++;
    const n = Number(attr(rm[1], "r") ?? rowIndex);
    const body = rm[2];
    if (!body) continue;
    const cells: string[] = [];
    let next = 0;
    let any = false;
    for (const cm of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], "r");
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      if (col < 0 || col > 16_383) continue;
      const inner = cm[2] ?? "";
      const type = attr(cm[1], "t");
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const isFormula = /<f\b/.test(inner);
      if (isFormula) formulas++;
      let text = "";
      // A formula's saved result is read only when there is one: an empty <v></v> (openpyxl) is none, unless the
      // result is text ("str"), where empty is a result.
      const noResult =
        isFormula &&
        type !== "inlineStr" &&
        (v === undefined || (v.trim() === "" && type !== "str"));
      if (noResult) formulasWithoutResult++;
      else if (isFormula) {
        stored++;
        // xlsxwriter's stand-in is a bare 0; a text, logical or error result is a real one.
        if ((type !== undefined && type !== "n") || unescapeXml(v ?? "").trim() !== "0")
          storedNonZero++;
        if (ctx.distrust) untrusted++;
      }
      if (noResult || (isFormula && ctx.distrust)) {
        // no result to read
      } else if (type === "inlineStr")
        text = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
      else if (v !== undefined) {
        const raw = unescapeXml(v).trim();
        if (type === "s") text = ctx.strings[Number(raw)] ?? "";
        else if (type === "b") text = raw === "1" ? "TRUE" : "FALSE";
        else if (type === "str" || type === "e") text = raw;
        else {
          const style = ctx.dates.get(Number(attr(cm[1], "s") ?? 0));
          text = style ? formatSerial(raw, style, ctx.date1904) : raw;
        }
      }
      text = cleanCell(text);
      if (text !== "") {
        while (cells.length < col) cells.push("");
        cells[col] = text;
        any = true;
      }
    }
    if (!any) continue;
    lastRow = n;
    if (rows.length < MAX_KEPT_ROWS) rows.push({ n, cells });
  }
  return { rows, lastRow, formulasWithoutResult, untrusted, formulas, stored, storedNonZero };
}

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0];
const isOle = (b: Uint8Array) => OLE_MAGIC.every((x, i) => b[i] === x);
const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;

/** The notes on a workbook's formula results that Moe reads with it ({{n}} is the count). */
const xlsxNotes = defineTable("prompt:readers.XLSX_NOTES", {
  missing_one: "1 formula has no saved result in the file and shows as blank.",
  missing_many: "{{n}} formulas have no saved result in the file and show as blank.",
  untrusted_one:
    "1 formula's saved result can't be trusted (the file asks to be recalculated when it is opened and saves 0 for every formula) and shows as blank.",
  untrusted_many:
    "{{n}} formulas' saved results can't be trusted (the file asks to be recalculated when it is opened and saves 0 for every formula) and show as blank.",
});

/**
 * One read of a workbook, and what its formulas hold: how many, how many with no saved result, whether it asks to be
 * recalculated on open, and whether every result it does save is a bare 0 (xlsxwriter's stand-in for "not computed").
 */
type XlsxRead = {
  parsed: Parsed;
  formulas: number;
  missing: number;
  fullCalc: boolean;
  zerosOnly: boolean;
};

/** Reads the workbook's stored values. `distrust`: a recalculate-on-open file's formula results are not read. */
function readXlsx(file: FileInput, distrust = false): XlsxRead {
  const { bytes } = file;
  const none = { formulas: 0, missing: 0, fullCalc: false, zerosOnly: false };
  if (isOle(bytes)) {
    return {
      parsed: {
        ok: false,
        reason: /\.xls$/i.test(file.name)
          ? "This is an old .xls file. Save it as .xlsx or CSV and attach that instead."
          : "This XLSX file is password-protected, so Moe can't open it. Remove the password and attach it again.",
      },
      ...none,
    };
  }
  const broken: XlsxRead = {
    parsed: {
      ok: false,
      reason: "This file looks damaged, or isn't really an XLSX workbook, so Moe couldn't open it.",
    },
    ...none,
  };
  if (!isZip(bytes)) return broken;
  let small: Record<string, Uint8Array>;
  try {
    small = unzipSync(bytes, {
      filter: (f) =>
        (f.name === "xl/workbook.xml" ||
          f.name === "xl/_rels/workbook.xml.rels" ||
          f.name === "xl/sharedStrings.xml" ||
          f.name === "xl/styles.xml") &&
        f.originalSize <= MAX_PART_BYTES,
    });
  } catch {
    return broken;
  }
  if (!small["xl/workbook.xml"]) {
    return {
      parsed: {
        ok: false,
        reason: /\.xlsb$/i.test(file.name)
          ? "This is a binary workbook (.xlsb), which Moe can't read. Save it as .xlsx or CSV and attach that instead."
          : "This file doesn't look like an XLSX workbook, so Moe couldn't open it.",
      },
      ...none,
    };
  }
  const wb = readWorkbook(
    strFromU8(small["xl/workbook.xml"]),
    small["xl/_rels/workbook.xml.rels"] ? strFromU8(small["xl/_rels/workbook.xml.rels"]) : ""
  );
  const ctx: SheetContext = {
    strings: small["xl/sharedStrings.xml"]
      ? sharedStrings(strFromU8(small["xl/sharedStrings.xml"]))
      : [],
    dates: small["xl/styles.xml"] ? dateStyles(strFromU8(small["xl/styles.xml"])) : new Map(),
    date1904: wb.date1904,
    distrust: distrust && wb.fullCalc,
  };
  const grids: Grid[] = [];
  const extraNotes: string[] = [];
  let formulasWithoutResult = 0;
  let untrusted = 0;
  let formulas = 0;
  let stored = 0;
  let storedNonZero = 0;
  let sheetsNotOpened = 0;
  let sheetsLeftUnread = 0;
  for (const sheet of wb.sheets) {
    if (grids.length >= MAX_PASSAGES_PER_FILE) {
      sheetsLeftUnread++;
      continue;
    }
    let part: { text: string; cut: boolean } | null;
    try {
      part = readSheetPart(bytes, sheet.path);
    } catch {
      part = null;
    }
    if (!part) {
      sheetsNotOpened++;
      continue;
    }
    const read = readSheetXml(part.text, ctx);
    formulasWithoutResult += read.formulasWithoutResult;
    untrusted += read.untrusted;
    formulas += read.formulas;
    stored += read.stored;
    storedNonZero += read.storedNonZero;
    const grid = makeGrid(sheet.name, read.rows, read.lastRow, part.cut);
    if (grid) grids.push(grid);
  }
  const stats = {
    formulas,
    missing: formulasWithoutResult,
    fullCalc: wb.fullCalc,
    zerosOnly: stored > 0 && storedNonZero === 0,
  };
  if (!wb.sheets.length)
    return { parsed: { ok: false, reason: "This workbook has no sheets in it." }, ...stats };
  if (!grids.length)
    return { parsed: { ok: false, reason: "This workbook has no data in it." }, ...stats };
  if (sheetsNotOpened)
    extraNotes.push(
      `${sheetsNotOpened === 1 ? "1 sheet" : `${sheetsNotOpened} sheets`} could not be opened.`
    );
  if (sheetsLeftUnread)
    extraNotes.push(
      `${sheetsLeftUnread === 1 ? "1 more sheet" : `${sheetsLeftUnread} more sheets`} not read.`
    );
  const notes = xlsxNotes();
  if (formulasWithoutResult)
    extraNotes.push(
      formulasWithoutResult === 1
        ? notes.missing_one
        : fill(notes.missing_many, { n: num(formulasWithoutResult) })
    );
  if (untrusted)
    extraNotes.push(
      untrusted === 1 ? notes.untrusted_one : fill(notes.untrusted_many, { n: num(untrusted) })
    );
  return { parsed: { ok: true, grids, extraNotes }, ...stats };
}

/**
 * A workbook as Moe reads it, its formulas' results included. The first read takes the results the file stores. When
 * some are missing, or the file asks to be recalculated on open (its stored results may be a writer's stand-ins: 0
 * from xlsxwriter), the sheets engine computes every formula, its values are stamped into a copy of the file in
 * memory, and the copy is read. Where the engine can't run (no binary for this host, a file it can't open), missing
 * results read as blank, and so do the results of a recalculate-on-open file that saves 0 for every formula (that
 * file's results are stand-ins); a file with real saved results is read as saved. The note says how many, so Moe never
 * reads a made-up figure. With setting:sheets.engine_values at 0 the file is read as saved, as before phase 0.
 */
async function readXlsxWithValues(file: FileInput): Promise<Parsed> {
  const first = readXlsx(file);
  const { formulas, missing, fullCalc, zerosOnly } = first;
  if (!engineValuesOn() || (!missing && !(fullCalc && formulas))) return first.parsed;
  try {
    const computed = await computeValues(file.bytes);
    if (computed.ok)
      return readXlsx({ ...file, bytes: stampValues(file.bytes, computed.values).bytes }).parsed;
  } catch {
    // The stamp could not read the package: the file is read as it is, below.
  }
  return fullCalc && zerosOnly ? readXlsx(file, true).parsed : first.parsed;
}

// ───────────────────────────── grids to passages ─────────────────────────────

type Piece = { text: string; first: number; last: number };

const mdCell = (s: string) => s.replace(/\|/g, "\\|");
const mdRow = (cells: string[]) => `| ${cells.map(mdCell).join(" | ")} |`;

const rowsLabel = (grid: Grid, a: number, b: number) => {
  const where = a === b ? `row ${a}` : `rows ${a}–${b}`;
  return grid.name === null
    ? `${where[0].toUpperCase()}${where.slice(1)}`
    : `Sheet ${grid.name}, ${where}`;
};

/** Passages for one grid: as many rows as fit under PASSAGE_CHARS, header repeated in each. A row too long to sit
 *  in a table passage with the header is written out as "Column: value" pairs and split on its own. */
function gridPieces(grid: Grid, maxPieces: number): Piece[] {
  const out: Piece[] = [];
  const header = mdRow(grid.header.cells);
  const separator = mdRow(grid.header.cells.map(() => "---"));
  const firstOfSheet = grid.header.n > 0 ? grid.header.n : (grid.rows[0]?.n ?? 0);
  let batch: GridRow[] = [];
  let batchLen = 0;
  let isFirst = true;
  const overhead = (a: number, b: number) =>
    rowsLabel(grid, a, b).length + 2 + header.length + 1 + separator.length;
  const flush = () => {
    if (!batch.length) return;
    const a = isFirst ? firstOfSheet : batch[0].n;
    const b = batch[batch.length - 1].n;
    out.push({
      text: `${rowsLabel(grid, a, b)}:\n${header}\n${separator}\n${batch.map((r) => mdRow(r.cells)).join("\n")}`,
      first: a,
      last: b,
    });
    isFirst = false;
    batch = [];
    batchLen = 0;
  };
  // The header with no rows under it still has to be readable when the sheet is only a header.
  if (!grid.rows.length) {
    const label = grid.name === null ? "Row" : `Sheet ${grid.name}, row`;
    return toPassages(
      `${grid.header.cells.join("; ")}`,
      `${label} ${grid.header.n}`,
      maxPieces
    ).map((text) => ({
      text,
      first: grid.header.n,
      last: grid.header.n,
    }));
  }
  for (const row of grid.rows) {
    if (out.length >= maxPieces) break;
    const line = mdRow(row.cells);
    const room = PASSAGE_CHARS - overhead(firstOfSheet, row.n) - 12; // 12 leaves room for the label to gain digits
    if (line.length > room) {
      flush();
      const record = row.cells
        .map((c, i) => (c === "" ? "" : `${grid.header.cells[i] || `Column ${i + 1}`}: ${c}`))
        .filter(Boolean)
        .join("; ");
      const where = grid.name === null ? `Row ${row.n}` : `Sheet ${grid.name}, row ${row.n}`;
      for (const text of toPassages(record, where, maxPieces - out.length))
        out.push({ text, first: row.n, last: row.n });
      isFirst = false;
      continue;
    }
    if (batch.length && batchLen + line.length + 1 > room) flush();
    batch.push(row);
    batchLen += line.length + 1;
  }
  if (out.length < maxPieces) flush();
  return out.slice(0, maxPieces);
}

/** Gives each grid at least its first passage, then shares what is left out one passage at a time, so a small sheet
 *  is read whole and a large one gets what remains. */
function share(available: number[], budget: number): number[] {
  const take = available.map(() => 0);
  let left = budget;
  for (let progress = true; left > 0 && progress; ) {
    progress = false;
    for (let i = 0; i < available.length && left > 0; i++) {
      if (take[i] < available[i]) {
        take[i]++;
        left--;
        progress = true;
      }
    }
  }
  return take;
}

function toReading(parsed: Parsed): FileReading {
  if (!parsed.ok) return fail(parsed.reason);
  const { grids, extraNotes } = parsed;
  const all = grids.map((g) => gridPieces(g, MAX_PASSAGES_PER_FILE));
  const take = share(
    all.map((p) => p.length),
    MAX_PASSAGES_PER_FILE
  );
  const passages: string[] = [];
  const cutOff: string[] = [];
  grids.forEach((grid, i) => {
    const kept = all[i].slice(0, take[i]);
    for (const p of kept) passages.push(p.text);
    const lastRead = kept.length ? kept[kept.length - 1].last : 0;
    const moreInFile = grid.lastRowIsLowerBound || lastRead < grid.lastRow;
    if (moreInFile && kept.length) {
      const total = `${grid.lastRowIsLowerBound ? "more than " : ""}${num(grid.lastRow)}`;
      const from = kept[0].first;
      const where = grid.name === null ? "" : ` in sheet ${grid.name}`;
      cutOff.push(`rows ${num(from)}–${num(lastRead)} of ${total}${where}`);
    }
  });
  const notes: string[] = [];
  if (cutOff.length === 1) notes.push(`Read ${cutOff[0]}.`);
  else if (cutOff.length > 1) {
    const shown = cutOff.slice(0, 3).join("; ");
    notes.push(
      `Read ${shown}${cutOff.length > 3 ? `; and ${cutOff.length - 3} more sheets only in part` : ""}.`
    );
  }
  notes.push(...extraNotes);
  return { ok: true, passages, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

// ───────────────────────────── entry point ─────────────────────────────

type Format = "xlsx" | "csv" | "tsv" | "json";

function formatOf(file: FileInput): Format | null {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name.trim())?.[1]?.toLowerCase();
  if (
    ext === "xlsx" ||
    ext === "xlsm" ||
    ext === "xltx" ||
    ext === "xltm" ||
    ext === "xls" ||
    ext === "xlsb"
  )
    return "xlsx";
  if (ext === "csv") return "csv";
  if (ext === "tsv" || ext === "tab") return "tsv";
  if (ext === "json") return "json";
  const mime = file.mimeType.toLowerCase().split(";")[0].trim();
  if (mime.includes("spreadsheetml") || mime === "application/vnd.ms-excel") return "xlsx";
  if (mime === "text/csv") return "csv";
  if (mime === "text/tab-separated-values") return "tsv";
  if (mime === "application/json" || mime.endsWith("+json")) return "json";
  return null;
}

export const readData: FileReader = async (file) => {
  try {
    if (!file.bytes?.length) return fail("This file is empty.");
    if (file.bytes.length > MAX_FILE_BYTES)
      return fail(
        `This file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB, which is more than Moe can read.`
      );
    const format = formatOf(file);
    if (!format)
      return fail(
        "Moe doesn't recognise this as a spreadsheet or data file. It reads .xlsx, .csv, .tsv and .json."
      );
    if (format === "xlsx") return toReading(await readXlsxWithValues(file));
    if (format === "csv" || format === "tsv") return toReading(readDelimited(file.bytes, format));
    const json = readJson(file.bytes);
    if ("parsed" in json) return toReading(json.parsed);
    const passages = toPassages(json.text, undefined, MAX_PASSAGES_PER_FILE + 1);
    if (!passages.length) return fail("This JSON file has no data in it.");
    if (passages.length > MAX_PASSAGES_PER_FILE) {
      const kept = passages.slice(0, MAX_PASSAGES_PER_FILE);
      const read = kept.reduce((n, p) => n + p.length, 0);
      return {
        ok: true,
        passages: kept,
        note: `Read the first ${num(read)} of ${num(json.text.length)} characters of this JSON file.`,
      };
    }
    return { ok: true, passages };
  } catch {
    return fail("Moe couldn't read this file. It may be damaged.");
  }
};
