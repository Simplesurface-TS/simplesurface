/**
 * The delivery pass: the workbook made ready to send, by code, after the model's build and the checks. Only what code
 * can prove from the file itself, and nothing that changes a figure or a formula: every cell's formula and value read
 * back the same (the caller checks it, polishedSame), only styles, views, column widths, print setup and print titles
 * change.
 *
 *   - The header row (the first of the top five rows that holds only labels, two or more, with numbers below it):
 *     bold, a thin bottom border, right-aligned over a column of figures, frozen when nothing is frozen yet, and
 *     repeated on every printed page.
 *   - Number formats: a number left in "General" takes the one format its peers use (the line's on a sheet laid out by
 *     period, the column's otherwise); with no peers, thousands separators and negatives in brackets for whole amounts
 *     and amounts of 1,000 or more, two decimals between 1 and 1,000, a % format where the header or line says "%".
 *     A fraction below 1 with no "%" is left as it is (its scale cannot be proved), as is a whole number that reads as
 *     a year (1900 to 2100). A date in a format that reads two ways (03/04/2025) is shown as 03-Apr-2025.
 *   - Inputs and formulas: a typed-in number on an input sheet (Inputs, Assumptions, Drivers, Facts) or declared as an
 *     input is blue unless the build coloured it; a formula the build coloured blue (an input's colour) is black.
 *   - Totals: a row whose label starts "Total", "Subtotal" or "Grand total" and that holds a formula is bold, with a
 *     thin top border over its figures.
 *   - Column widths: fitted to what each column shows (labels to 50 characters, longer text wraps; never narrower
 *     than a width the build set).
 *   - Print: fit to one page wide, landscape when the columns are wider than a portrait page.
 *   - Opening: the first visible sheet is the active tab, every sheet opens at its top-left cell.
 *
 * Read and written at the byte level, like the stamp: charts, validations, notes and every part not named here go
 * back byte for byte.
 */
import { readCells, type Cell } from "./cells.js";
import { cellOf } from "./formula.js";
import {
  CELL,
  attr,
  escapeXml,
  readParts,
  setText,
  sheetsOf,
  text,
  writeParts,
} from "./xlsx-package.js";

export type PolishOptions = {
  /** Sheets whose typed-in numbers are inputs (blue). */
  inputSheets?: RegExp;
  /** Cells declared as inputs (inputs.json), blue wherever they sit. */
  inputs?: { sheet: string; cell: string }[];
  /** A row label that marks a totals row. */
  totals?: RegExp;
  /** A column header that marks identifiers (left in General). */
  ids?: RegExp;
  /**
   * Above this many cells the workbook is left as it is (`skipped`): the pass runs in the API's own process, and a
   * data dump of 60,000 rows by 12 columns takes it about ten seconds.
   */
  maxCells?: number;
};

export const MAX_CELLS = 200_000;

export type PolishedSheet = {
  name: string;
  /** The header row found, or null (no header styling, freezing or print titles). */
  header: number | null;
  frozen: boolean;
  landscape: boolean;
  /** Cells whose style changed. */
  styled: number;
};

export type Polished = {
  bytes: Uint8Array;
  sheets: PolishedSheet[];
  /** Why the workbook was left as it is (too many cells), when it was. */
  skipped?: string;
};

const INPUT_SHEETS = /^\s*(?:inputs?|assumptions?|drivers|facts)\s*$/i;
const TOTALS = /^\s*(?:grand\s+total|sub-?\s?total|total)\b/i;
/** A column of identifiers: its whole numbers are codes, never amounts (no thousands separators on an order number). */
const IDS =
  /^\s*(?:id|no\.?|number|#|code|order(?:\s+(?:id|no\.?|number))?|invoice(?:\s+(?:id|no\.?|number))?|ref(?:erence)?|zip|post(?:al)?\s*code)\s*$/i;

/** The formats code writes: negatives in brackets, a zero as a dash (the skill's rule 4). */
export const FORMATS = {
  whole: '#,##0_);(#,##0);"-"_)',
  decimals: '#,##0.00_);(#,##0.00);"-"_)',
  percent: "0.0%",
  date: "dd-mmm-yyyy",
} as const;

const BLUE = "FF0000FF";
const BLACK = "FF000000";

// ---------------------------------------------------------------------------------------------------------------
// styles.xml
// ---------------------------------------------------------------------------------------------------------------

/** Built-in number formats by id (ECMA-376 §18.8.30); every other id below 164 is a built-in this does not name. */
const BUILTIN: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  22: "m/d/yy h:mm",
};
const BUILTIN_DATE = (id: number) =>
  (id >= 14 && id <= 22) ||
  (id >= 27 && id <= 36) ||
  (id >= 45 && id <= 47) ||
  (id >= 50 && id <= 58);

const unxml = (s: string) =>
  s.replace(/&(quot|apos|lt|gt|amp);/g, (_, e: string) =>
    e === "quot" ? '"' : e === "apos" ? "'" : e === "lt" ? "<" : e === "gt" ? ">" : "&"
  );

/** A format code with its quoted text, escapes, colours and conditions taken out: what decides its kind. */
const bare = (code: string) =>
  code
    .split(";")[0]!
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/_./g, "");

/** A date or time format: day, month or year letters and no digit placeholders. */
export const isDateFormat = (code: string) => {
  const b = bare(code).replace(/General/gi, "");
  return /[dmy]/i.test(b) && !/[#?0]/.test(b);
};

/** A date format that reads two ways: day and month both as numbers, no time, not year-first. */
function ambiguousDate(code: string): boolean {
  const b = bare(code).toLowerCase();
  if (/[hs]/.test(b) || /mmm/.test(b)) return false;
  if (!/d/.test(b) || !/m/.test(b)) return false;
  return !/^y+[^a-z]*m+[^a-z]*d+$/.test(b.replace(/\s/g, ""));
}

function setAttr(tag: string, name: string, value: string): string {
  const re = new RegExp(`(\\s${name.replace(/:/g, "\\:")}=")[^"]*(")`);
  if (re.test(tag)) return tag.replace(re, `$1${escapeXml(value)}$2`);
  return tag.replace(/\s*(\/?>)$/, ` ${name}="${escapeXml(value)}"$1`);
}
const dropAttr = (tag: string, name: string) =>
  tag.replace(new RegExp(`\\s${name.replace(/:/g, "\\:")}="[^"]*"`), "");

/** The open tag of an element (`<xf ...>` or `<xf .../>`), and its inner XML (undefined when self-closing). */
function split(el: string): { open: string; inner: string | undefined; name: string } {
  const m = /^<([A-Za-z0-9:]+)\b[^>]*?(\/?)>/.exec(el)!;
  const name = m[1]!;
  if (m[2] === "/") return { open: m[0].replace(/\s*\/>$/, ">"), inner: undefined, name };
  return { open: m[0], inner: el.slice(m[0].length, el.length - `</${name}>`.length), name };
}
const join = (open: string, inner: string | undefined, name: string) =>
  inner === undefined || inner === "" ? open.replace(/>$/, "/>") : `${open}${inner}</${name}>`;

type Change = {
  bold?: true;
  color?: string;
  /** A format code, or a numFmtId to copy as it is. */
  fmt?: string | number;
  right?: true;
  wrap?: true;
  top?: true;
  bottom?: true;
};

const listOf = (
  xml: string,
  outer: string,
  item: string
): { items: string[]; at: [number, number] | null } => {
  const m = new RegExp(`<${outer}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${outer}>)`).exec(xml);
  if (!m) return { items: [], at: null };
  const items = [
    ...(m[1] ?? "").matchAll(new RegExp(`<${item}\\b[^>]*?(?:/>|>[\\s\\S]*?</${item}>)`, "g")),
  ].map((x) => x[0]);
  return { items, at: [m.index, m.index + m[0].length] };
};

/** The style sheet, edited by appending: a new font, border, format or cell style is added, none is changed. */
class Styles {
  private fonts: string[];
  private borders: string[];
  private xfs: string[];
  private fmts = new Map<number, string>();
  private added = { fonts: 0, borders: 0, xfs: 0, fmts: [] as { id: number; code: string }[] };
  private cache = new Map<string, number>();
  constructor(private xml: string) {
    this.fonts = listOf(xml, "fonts", "font").items;
    this.borders = listOf(xml, "borders", "border").items;
    this.xfs = listOf(xml, "cellXfs", "xf").items;
    for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
      const id = Number(attr(m[0], "numFmtId"));
      const code = attr(m[0], "formatCode");
      if (Number.isFinite(id) && code !== undefined) this.fmts.set(id, unxml(code));
    }
  }
  get usable(): boolean {
    return this.fonts.length > 0 && this.xfs.length > 0;
  }
  private xf(s: number): string {
    return this.xfs[s] ?? this.xfs[0]!;
  }
  fmtId(s: number): number {
    return Number(attr(this.xf(s), "numFmtId") ?? 0);
  }
  /** The format code of a cell style ("General" for none). */
  fmt(s: number): string {
    const id = this.fmtId(s);
    return this.fmts.get(id) ?? BUILTIN[id] ?? `builtin:${id}`;
  }
  isDate(s: number): boolean {
    const id = this.fmtId(s);
    if (this.fmts.has(id)) return isDateFormat(this.fmts.get(id)!);
    return BUILTIN_DATE(id);
  }
  isPercent(s: number): boolean {
    return /%/.test(bare(this.fmt(s)));
  }
  private font(s: number): string {
    return this.fonts[Number(attr(this.xf(s), "fontId") ?? 0)] ?? this.fonts[0]!;
  }
  bold(s: number): boolean {
    return /<b\b(?![^>]*val="(?:0|false)")[^>]*\/?>/.test(this.font(s));
  }
  /** The font's colour as ARGB, "theme:n", or null when it has none. */
  color(s: number): string | null {
    const c = /<color\b[^>]*>/.exec(this.font(s))?.[0];
    if (!c) return null;
    const rgb = attr(c, "rgb");
    // ARGB as Excel writes it (FF0000FF) or as openpyxl does (000000FF, alpha 00): the colour is the last six digits.
    if (rgb) return `FF${rgb.slice(-6)}`.toUpperCase();
    const theme = attr(c, "theme");
    return theme !== undefined ? `theme:${theme}` : null;
  }
  horizontal(s: number): string | null {
    const a = /<alignment\b[^>]*>/.exec(this.xf(s))?.[0];
    return a ? (attr(a, "horizontal") ?? null) : null;
  }
  wraps(s: number): boolean {
    const a = /<alignment\b[^>]*>/.exec(this.xf(s))?.[0];
    return !!a && /\swrapText="(1|true)"/.test(a);
  }
  private codeId(code: string): number {
    for (const [id, c] of Object.entries(BUILTIN)) if (c === code && id !== "0") return Number(id);
    for (const [id, c] of this.fmts) if (c === code) return id;
    const id = Math.max(163, ...this.fmts.keys()) + 1;
    this.fmts.set(id, code);
    this.added.fmts.push({ id, code });
    return id;
  }
  private edge(borderXml: string, side: "top" | "bottom"): string {
    const { open, inner = "", name } = split(borderXml);
    const own = new RegExp(`<${side}\\b[^>]*?(?:/>|>[\\s\\S]*?</${side}>)`).exec(inner);
    if (own && /\sstyle="/.test(own[0])) return borderXml; // the build drew its own line: kept
    const rest = own ? inner.replace(own[0], "") : inner;
    const line = `<${side} style="thin"><color auto="1"/></${side}>`;
    const after =
      side === "top"
        ? ["bottom", "diagonal", "vertical", "horizontal"]
        : ["diagonal", "vertical", "horizontal"];
    let at = rest.length;
    for (const a of after) {
      const i = rest.search(new RegExp(`<${a}\\b`));
      if (i >= 0 && i < at) at = i;
    }
    return join(open, rest.slice(0, at) + line + rest.slice(at), name);
  }
  private hasEdge(s: number, side: "top" | "bottom"): boolean {
    const b = this.borders[Number(attr(this.xf(s), "borderId") ?? 0)] ?? "";
    return new RegExp(`<${side}\\b[^>]*\\sstyle="`).test(b);
  }
  /** What of `ch` the style does not have yet: a second pass over a polished file changes nothing. */
  private needed(s: number, ch: Change): Change {
    const out: Change = {};
    if (ch.bold && !this.bold(s)) out.bold = true;
    if (ch.color && this.color(s) !== ch.color) out.color = ch.color;
    if (ch.fmt !== undefined) {
      const same = typeof ch.fmt === "number" ? this.fmtId(s) === ch.fmt : this.fmt(s) === ch.fmt;
      if (!same) out.fmt = ch.fmt;
    }
    if (ch.right && this.horizontal(s) !== "right") out.right = true;
    if (ch.wrap && !this.wraps(s)) out.wrap = true;
    if (ch.top && !this.hasEdge(s, "top")) out.top = true;
    if (ch.bottom && !this.hasEdge(s, "bottom")) out.bottom = true;
    return out;
  }
  /** The style index of `s` with `ch` applied (the same index when nothing changes). */
  derive(s: number, want: Change): number {
    const ch = this.needed(s, want);
    const key = `${s}|${JSON.stringify(ch)}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const xf = split(this.xf(s));
    let open = xf.open;
    let inner = xf.inner;
    let changed = false;
    if (ch.bold || ch.color) {
      const font = split(this.font(s));
      let fi = font.inner ?? "";
      if (ch.bold && !this.bold(s)) fi = `<b/>${fi.replace(/<b\b[^>]*\/>/, "")}`;
      if (ch.color)
        fi = `${fi.replace(/<color\b[^>]*\/>|<color\b[^>]*>[\s\S]*?<\/color>/, "")}<color rgb="${ch.color}"/>`;
      // A font the build wrote with no typeface or size (openpyxl's Font(color=...)) takes the workbook's default's,
      // so a recoloured cell reads like its neighbours in every app.
      for (const tag of ["sz", "name"]) {
        const own = new RegExp(`<${tag}\\b[^>]*/>`);
        const base = own.exec(this.fonts[0] ?? "")?.[0];
        if (base && !own.test(fi)) fi = `${base}${fi}`;
      }
      this.fonts.push(join(font.open, fi, "font"));
      this.added.fonts++;
      open = setAttr(setAttr(open, "fontId", String(this.fonts.length - 1)), "applyFont", "1");
      changed = true;
    }
    if (ch.fmt !== undefined) {
      const id = typeof ch.fmt === "number" ? ch.fmt : this.codeId(ch.fmt);
      open = setAttr(setAttr(open, "numFmtId", String(id)), "applyNumberFormat", "1");
      changed = true;
    }
    if (ch.top || ch.bottom) {
      let b = this.borders[Number(attr(open, "borderId") ?? 0)] ?? "<border/>";
      if (ch.top) b = this.edge(b, "top");
      if (ch.bottom) b = this.edge(b, "bottom");
      this.borders.push(b);
      this.added.borders++;
      open = setAttr(
        setAttr(open, "borderId", String(this.borders.length - 1)),
        "applyBorder",
        "1"
      );
      changed = true;
    }
    if (ch.right || ch.wrap) {
      const body = inner ?? "";
      const old = /<alignment\b[^>]*?\/>|<alignment\b[^>]*>[\s\S]*?<\/alignment>/.exec(body)?.[0];
      let a = old ? split(old).open : "<alignment>";
      if (ch.right) a = setAttr(a, "horizontal", "right");
      if (ch.wrap) a = setAttr(setAttr(a, "wrapText", "1"), "vertical", "top");
      const el = a.replace(/>$/, "/>");
      // CT_Xf: alignment comes first, before protection.
      inner = old ? body.replace(old, el) : el + body;
      open = setAttr(open, "applyAlignment", "1");
      changed = true;
    }
    if (!changed) {
      this.cache.set(key, s);
      return s;
    }
    this.xfs.push(join(open, inner, "xf"));
    this.added.xfs++;
    const idx = this.xfs.length - 1;
    this.cache.set(key, idx);
    return idx;
  }
  get dirty(): boolean {
    return this.added.xfs > 0;
  }
  toXml(): string {
    let xml = this.xml;
    const put = (outer: string, item: string, items: string[]) => {
      const at = listOf(xml, outer, item).at;
      if (!at) return;
      const old = xml.slice(at[0], at[1]);
      const open = setAttr(split(old).open, "count", String(items.length));
      xml = xml.slice(0, at[0]) + `${open}${items.join("")}</${outer}>` + xml.slice(at[1]);
    };
    if (this.added.fmts.length) {
      const extra = this.added.fmts.map(
        (f) => `<numFmt numFmtId="${f.id}" formatCode="${escapeXml(f.code)}"/>`
      );
      const all = listOf(xml, "numFmts", "numFmt");
      // CT_Stylesheet: numFmts is the first child.
      if (all.at) put("numFmts", "numFmt", [...all.items, ...extra]);
      else
        xml = xml.replace(
          /(<styleSheet\b[^>]*>)/,
          `$1<numFmts count="${extra.length}">${extra.join("")}</numFmts>`
        );
    }
    if (this.added.fonts) put("fonts", "font", this.fonts);
    if (this.added.borders) put("borders", "border", this.borders);
    put("cellXfs", "xf", this.xfs);
    return xml;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// A sheet read for layout
// ---------------------------------------------------------------------------------------------------------------

type Info = {
  ref: string;
  col: number;
  row: number;
  s: number;
  cell: Cell;
};

const isNum = (c: Cell) => typeof c.v === "number";
const isText = (c: Cell) => typeof c.v === "string" && c.v.trim() !== "";
const isYear = (v: number) => Number.isInteger(v) && v >= 1900 && v <= 2100;
/** A header that names a period: a year, FY24, Q3 2025, H1. */
const PERIOD =
  /^(?:(?:FY|CY|F)?\s?'?(?:19|20)?\d{2}[A-Z]?|(?:Q[1-4]|H[12])(?:\s?(?:FY)?'?(?:19|20)?\d{2})?|(?:19|20)\d{2}\s?[A-Z]{0,2})$/i;

/** The header row: the first of the top five rows with two or more cells, all labels, and a row of the table below. */
function headerRow(rows: Map<number, Info[]>): number | null {
  const below = [...rows]
    .filter(([, xs]) => xs.some((x) => x.cell.v !== undefined || x.cell.f))
    .map(([r]) => r);
  for (let r = 1; r <= 5; r++) {
    const xs = (rows.get(r) ?? []).filter((x) => x.cell.v !== undefined || x.cell.f);
    if (xs.length < 2) continue;
    if (
      !xs.every(
        (x) => !x.cell.f && (isText(x.cell) || (isNum(x.cell) && isYear(x.cell.v as number)))
      )
    )
      return null;
    if (!xs.some((x) => isText(x.cell))) continue;
    if (below.some((n) => n > r)) return r;
    return null;
  }
  return null;
}

/**
 * The format for numbers shown together (a line, a column), or null when it cannot be proved: "%" said in the header,
 * the line or the unit makes a rate; whole numbers are amounts (unless every one reads as a year); typed-in figures
 * with decimals keep two; computed ones of 1,000 or more show whole; a fraction below 1 with no "%" is left alone.
 */
function formatFor(xs: Info[], said: string): string | null {
  const vals = xs.map((x) => x.cell.v as number);
  // A rate only when every figure is a fraction (0.065): "Growth (%)" over 2, 7, 3 holds percentage points, and a %
  // format would show them as 200%, 700%, 300%.
  if (
    /%/.test(said) &&
    vals.every((v) => Math.abs(v) <= 1) &&
    vals.some((v) => !Number.isInteger(v))
  )
    return FORMATS.percent;
  if (vals.every((v) => Number.isInteger(v))) return vals.every(isYear) ? null : FORMATS.whole;
  if (vals.some((v) => !Number.isInteger(v) && Math.abs(v) < 1)) return null;
  const typed = xs.some((x) => !x.cell.f && !Number.isInteger(x.cell.v as number));
  const most = vals.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  return !typed && most >= 1000 ? FORMATS.whole : FORMATS.decimals;
}

/**
 * Whether a number shows as itself in a format another cell of its line uses: a % format only on a fraction, never a
 * scaled (#,##0,) or text format, and no more than half a percent lost to the format's decimals. A Value column of an
 * amount and a rate formatted 0.0% must not show the amount as 125000000.0%, nor a rate under #,##0 as 0.
 */
function showsAsItself(code: string, v: number): boolean {
  const first = bare(code);
  if (/@/.test(first) || isDateFormat(code)) return false;
  if (/[0#?],+(?![0#?])/.test(first)) return false;
  const pct = /%/.test(first);
  if (pct && Math.abs(v) > 1) return false;
  const dec = /\.([0#?]+)/.exec(first)?.[1]?.length ?? 0;
  const scaled = pct ? v * 100 : v;
  const shown = Math.round(scaled * 10 ** dec) / 10 ** dec;
  return scaled === 0 || Math.abs(shown - scaled) <= 0.005 * Math.abs(scaled);
}

/** One formatter per number of decimals: building one per cell (toLocaleString with options) costs seconds on a big sheet. */
const groupedBy = new Map<number, Intl.NumberFormat>();
function grouped(dec: number): Intl.NumberFormat {
  let f = groupedBy.get(dec);
  if (!f) {
    f = new Intl.NumberFormat("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
    groupedBy.set(dec, f);
  }
  return f;
}

/** Characters a cell shows, roughly (enough to fit a column). */
function shownLength(c: Cell, code: string, date: boolean): number {
  if (typeof c.v === "string") return c.v.length;
  if (typeof c.v === "boolean") return 5;
  if (c.v && typeof c.v === "object") return c.v.error.length;
  if (typeof c.v !== "number") return 0;
  const v = c.v;
  if (date) return 11;
  const first = bare(code);
  const dec = /\.(0+)/.exec(first)?.[1]?.length ?? 0;
  if (/%/.test(first)) return (Math.abs(v) * 100).toFixed(dec).length + 2;
  const quoted = [...(code.split(";")[0] ?? "").matchAll(/"([^"]*)"/g)].reduce(
    (n, m) => n + m[1]!.length,
    0
  );
  if (/#,##0|0,0/.test(first)) {
    const s = grouped(dec).format(Math.abs(v));
    return s.length + 2 + quoted;
  }
  if (code === "General")
    return Math.min(11, String(Number(v.toPrecision(10))).length + (v < 0 ? 1 : 0));
  return String(v).length + quoted;
}

// ---------------------------------------------------------------------------------------------------------------
// Worksheet XML edits
// ---------------------------------------------------------------------------------------------------------------

/** CT_Worksheet's children in schema order: a new element goes before the first later one present. */
const ORDER = [
  "sheetPr",
  "dimension",
  "sheetViews",
  "sheetFormatPr",
  "cols",
  "sheetData",
  "sheetCalcPr",
  "sheetProtection",
  "protectedRanges",
  "scenarios",
  "autoFilter",
  "sortState",
  "dataConsolidate",
  "customSheetViews",
  "mergeCells",
  "phoneticPr",
  "conditionalFormatting",
  "dataValidations",
  "hyperlinks",
  "printOptions",
  "pageMargins",
  "pageSetup",
  "headerFooter",
  "rowBreaks",
  "colBreaks",
  "customProperties",
  "cellWatches",
  "ignoredErrors",
  "smartTags",
  "drawing",
  "legacyDrawing",
  "legacyDrawingHF",
  "drawingHF",
  "picture",
  "oleObjects",
  "controls",
  "webPublishItems",
  "tableParts",
  "extLst",
];
const element = (name: string) => new RegExp(`<${name}\\b[^>]*?(?:/>|>[\\s\\S]*?</${name}>)`);

/** The sheet's XML with `name` replaced by `make(old)`, or inserted in schema order. */
function place(xml: string, name: string, make: (old: string | null) => string): string {
  const m = element(name).exec(xml);
  if (m) return xml.slice(0, m.index) + make(m[0]) + xml.slice(m.index + m[0].length);
  const later = ORDER.slice(ORDER.indexOf(name) + 1);
  let at = -1;
  for (const l of later) {
    const i = xml.search(new RegExp(`<${l}\\b`));
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) at = xml.lastIndexOf("</worksheet>");
  return xml.slice(0, at) + make(null) + xml.slice(at);
}

type ColDef = { min: number; max: number; tag: string };

function colsOf(xml: string): ColDef[] {
  const c = element("cols").exec(xml)?.[0] ?? "";
  return [...c.matchAll(/<col\b[^>]*\/?>/g)].map((m) => ({
    min: Number(attr(m[0], "min") ?? 0),
    max: Number(attr(m[0], "max") ?? 0),
    tag: m[0].replace(/\s*\/?>$/, "/>"),
  }));
}

function writeCols(xml: string, widths: Map<number, number>): string {
  const old = colsOf(xml);
  const used = Math.max(0, ...widths.keys());
  const out: string[] = [];
  for (let c = 1; c <= used; c++) {
    const def = old.find((d) => d.min <= c && c <= d.max);
    let tag = def
      ? setAttr(setAttr(def.tag, "min", String(c)), "max", String(c))
      : `<col min="${c}" max="${c}"/>`;
    const had =
      def && /\scustomWidth="(1|true)"/.test(def.tag) ? Number(attr(def.tag, "width") ?? 0) : 0;
    const want = widths.get(c);
    if (want !== undefined && want > had)
      tag = setAttr(setAttr(tag, "width", want.toFixed(2)), "customWidth", "1");
    else if (!def) continue;
    out.push(tag);
  }
  for (const d of old) {
    if (d.max <= used) continue;
    out.push(setAttr(d.tag, "min", String(Math.max(d.min, used + 1))));
  }
  return out.length ? place(xml, "cols", () => `<cols>${out.join("")}</cols>`) : xml;
}

/** The sheet's views: no saved scroll or selection (it opens at its top-left cell), the header frozen when asked. */
function writeViews(
  xml: string,
  freeze: number | null,
  selected: boolean
): { xml: string; frozen: boolean } {
  let frozen = false;
  const one = (view: string): string => {
    let { open, inner = "" } = split(view);
    open = dropAttr(dropAttr(open, "topLeftCell"), "tabSelected");
    if (selected) open = setAttr(open, "tabSelected", "1");
    inner = inner.replace(/<selection\b[^>]*?(?:\/>|>[\s\S]*?<\/selection>)/g, "");
    if (/<pane\b/.test(inner)) frozen = /state="frozen"/.test(inner);
    else if (freeze) {
      inner =
        `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/>` +
        inner;
      frozen = true;
    }
    return join(open, inner, "sheetView");
  };
  const out = place(xml, "sheetViews", (old) => {
    if (!old) return `<sheetViews>${one('<sheetView workbookViewId="0"/>')}</sheetViews>`;
    const { open, inner = "" } = split(old);
    const views = [...inner.matchAll(/<sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetView>)/g)];
    if (!views.length) return `<sheetViews>${one('<sheetView workbookViewId="0"/>')}</sheetViews>`;
    // Only the first view is the one a reader opens with; the others (custom windows) lose their scroll too.
    let i = 0;
    const next = inner.replace(/<sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetView>)/g, (v) =>
      i++ === 0
        ? one(v)
        : v.replace(/\stopLeftCell="[^"]*"/, "").replace(/<selection\b[^>]*\/>/g, "")
    );
    return join(open, next, "sheetViews");
  });
  return { xml: out, frozen };
}

function writePrint(xml: string, landscape: boolean): string {
  let out = place(xml, "sheetPr", (old) => {
    if (!old) return `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`;
    const { open, inner = "" } = split(old);
    const pr = /<pageSetUpPr\b[^>]*\/>/.exec(inner)?.[0];
    // CT_SheetPr: tabColor, outlinePr, pageSetUpPr: pageSetUpPr is last.
    const next = pr
      ? inner.replace(pr, setAttr(pr, "fitToPage", "1"))
      : `${inner}<pageSetUpPr fitToPage="1"/>`;
    return join(open, next, "sheetPr");
  });
  out = place(out, "pageSetup", (old) => {
    let tag = old ? old.replace(/\s*\/?>[\s\S]*$/, "/>") : "<pageSetup/>";
    if (landscape) tag = setAttr(tag, "orientation", "landscape");
    return setAttr(setAttr(tag, "fitToWidth", "1"), "fitToHeight", "0");
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------------------------------------------

const PORTRAIT_WIDTH = 95; // characters across a portrait A4 or Letter page at Excel's default font and margins

/** The workbook made ready to send (see the file's head). Throws on a package it cannot read. */
export function polishWorkbook(bytes: Uint8Array, opts: PolishOptions = {}): Polished {
  const parts = readParts(bytes);
  const book = readCells(bytes);
  const count = book.sheets.reduce((n, s) => n + s.cells.size, 0);
  const max = opts.maxCells ?? MAX_CELLS;
  if (count > max)
    return { bytes, sheets: [], skipped: `${count} cells, more than the pass takes (${max})` };
  const refs = sheetsOf(parts);
  const stylesXml = text(parts, "xl/styles.xml");
  const st = stylesXml ? new Styles(stylesXml) : null;
  const styling = !!st?.usable;
  const inputSheets = opts.inputSheets ?? INPUT_SHEETS;
  const totals = opts.totals ?? TOTALS;
  const ids = opts.ids ?? IDS;
  const declared = new Set(
    (opts.inputs ?? []).map((d) => `${d.sheet.toLowerCase()}!${d.cell.replace(/\$/g, "")}`)
  );
  const wb = text(parts, "xl/workbook.xml") ?? "";
  const allSheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: unxml(attr(m[0], "name") ?? ""),
    hidden: /\sstate="(?:hidden|veryHidden)"/.test(m[0]),
  }));
  const firstVisible = Math.max(
    0,
    allSheets.findIndex((s) => !s.hidden)
  );
  const printTitles: { index: number; name: string; row: number }[] = [];
  const report: PolishedSheet[] = [];

  for (const ref of refs) {
    let xml = text(parts, ref.part);
    const cells = book.sheets.find((s) => s.name === ref.name)?.cells;
    if (xml === null || !cells) continue;
    const index = allSheets.findIndex((s) => s.name === ref.name);
    // Every cell with its style index, by row.
    const rows = new Map<number, Info[]>();
    const styleOf = new Map<string, number>();
    for (const m of xml.matchAll(CELL)) {
      const r = attr(m[1] ?? "", "r");
      if (r) styleOf.set(r.replace(/\$/g, ""), Number(attr(m[1] ?? "", "s") ?? 0));
    }
    for (const [r, cell] of cells) {
      const at = cellOf(r);
      if (!at) continue;
      const info = { ref: r, ...at, s: styleOf.get(r) ?? 0, cell };
      const line = rows.get(at.row);
      if (line) line.push(info);
      else rows.set(at.row, [info]);
    }
    for (const xs of rows.values()) xs.sort((a, b) => a.col - b.col);
    const header = headerRow(rows);
    const headCells = header ? (rows.get(header) ?? []) : [];
    const byPeriod =
      headCells.filter(
        (x) =>
          x.col > 1 && (isNum(x.cell) || (isText(x.cell) && PERIOD.test(String(x.cell.v).trim())))
      ).length >= 2;
    const headText = new Map(
      headCells.filter((x) => isText(x.cell)).map((x) => [x.col, String(x.cell.v)])
    );
    const rowText = (row: number) =>
      (rows.get(row) ?? [])
        .filter((x) => isText(x.cell))
        .map((x) => String(x.cell.v))
        .join(" ");
    const labelOf = (row: number) =>
      (rows.get(row) ?? []).find((x) => isText(x.cell) && x.col <= 3)?.cell.v as string | undefined;
    const isInputCell = (x: Info) =>
      x.row !== header &&
      !x.cell.f &&
      isNum(x.cell) &&
      (inputSheets.test(ref.name) || declared.has(`${ref.name.toLowerCase()}!${x.ref}`));

    const change = new Map<string, Change>();
    const add = (x: Info, ch: Change) => change.set(x.ref, { ...change.get(x.ref), ...ch });
    const body = (x: Info) => !header || x.row > header;

    if (styling && st) {
      // Number formats: General numbers take their peers' format, or a default by what they hold.
      const groups = new Map<string, Info[]>();
      for (const xs of rows.values())
        for (const x of xs) {
          if (!body(x) || !isNum(x.cell) || st.isDate(x.s)) continue;
          const k = byPeriod ? `r${x.row}` : `c${x.col}`;
          const g = groups.get(k);
          if (g) g.push(x);
          else groups.set(k, [x]);
        }
      for (const [k, xs] of groups) {
        let general = xs.filter((x) => st.fmt(x.s) === "General");
        if (!general.length) continue;
        const peers = new Set(
          xs.filter((x) => st.fmt(x.s) !== "General").map((x) => st.fmtId(x.s))
        );
        if (peers.size > 1) continue;
        const n = Number(k.slice(1));
        if (!byPeriod && ids.test(headText.get(n) ?? "")) continue;
        const said = byPeriod ? (labelOf(n) ?? "") : (headText.get(n) ?? "");
        let mixed = false;
        if (peers.size === 1) {
          // The peers' format, on each number it shows as itself; any other is read by itself below (a column of
          // amounts and rates) or, along a line, stays as the build left it.
          const id = [...peers][0]!;
          const code = st.fmt(xs.find((x) => st.fmtId(x.s) === id)!.s);
          const rest: Info[] = [];
          for (const x of general)
            if (showsAsItself(code, x.cell.v as number)) add(x, { fmt: id });
            else rest.push(x);
          general = rest;
          mixed = true;
          if (!general.length || byPeriod) continue;
        }
        const fmt = mixed ? null : formatFor(general, said);
        if (fmt) for (const x of general) add(x, { fmt });
        // Values that disagree (an Inputs column of amounts and rates): each cell by itself, read with its row.
        else if (!byPeriod)
          for (const x of general) {
            const own = formatFor([x], `${said} ${rowText(x.row)}`);
            if (own) add(x, { fmt: own });
          }
      }
      for (const xs of rows.values())
        for (const x of xs) {
          // Dates that read two ways: shown with the month's name.
          if (isNum(x.cell) && st.isDate(x.s) && ambiguousDate(st.fmt(x.s)))
            add(x, { fmt: FORMATS.date });
          // Inputs blue, formulas black, unless the build chose another colour.
          const color = st.color(x.s);
          if (isInputCell(x) && (color === null || color === BLACK || color === "theme:1"))
            add(x, { color: BLUE });
          if (x.cell.f && color === BLUE) add(x, { color: BLACK });
          // Long text wraps (its column stops at 50).
          if (
            body(x) &&
            isText(x.cell) &&
            String(x.cell.v).length > 50 &&
            (rows.get(x.row)?.length ?? 0) > 1 &&
            !st.wraps(x.s)
          )
            add(x, { wrap: true });
        }
      // The header row.
      if (header) {
        const numericCols = new Set(
          [...rows.values()]
            .flat()
            .filter((x) => x.row > header && (isNum(x.cell) || x.cell.f))
            .map((x) => x.col)
        );
        for (const x of headCells) {
          const right = byPeriod ? x.col > 1 : numericCols.has(x.col);
          add(x, {
            bold: true,
            bottom: true,
            ...(right && st.horizontal(x.s) === null ? { right: true } : {}),
          });
        }
      }
      // Totals rows.
      for (const [r, xs] of rows) {
        if (r === header) continue;
        const label = labelOf(r);
        if (!label || !totals.test(label) || !xs.some((x) => x.cell.f)) continue;
        for (const x of xs)
          add(x, { bold: true, ...(isNum(x.cell) || x.cell.f ? { top: true } : {}) });
      }
    }

    // New styles on the cells.
    const newS = new Map<string, number>();
    if (st)
      for (const [r, ch] of change) {
        const s = styleOf.get(r) ?? 0;
        const n = st.derive(s, ch);
        if (n !== s) newS.set(r, n);
      }
    if (newS.size)
      xml = xml.replace(CELL, (whole, attrs: string) => {
        const r = attr(attrs, "r")?.replace(/\$/g, "");
        const n = r ? newS.get(r) : undefined;
        if (n === undefined) return whole;
        const open = /^<c\b[^>]*?\/?>/.exec(whole)![0];
        return setAttr(open, "s", String(n)) + whole.slice(open.length);
      });

    // Column widths: what each column shows. A title alone on its row overflows and is not counted.
    const widths = new Map<number, number>();
    for (const xs of rows.values()) {
      const alone = xs.length === 1;
      for (const x of xs) {
        if (alone && isText(x.cell)) continue;
        const s = newS.get(x.ref) ?? x.s;
        const date = st ? st.isDate(s) : false;
        let n = shownLength(x.cell, st ? st.fmt(s) : "General", date);
        if (isText(x.cell)) n = Math.min(n, 50);
        if (x.row === header) n *= 1.1;
        // Text runs to its cell's edge; a figure keeps a character's gap from the label left of it.
        const w = Math.max(8, n + (isText(x.cell) ? 2 : 3));
        widths.set(x.col, Math.max(widths.get(x.col) ?? 0, w));
      }
    }
    xml = writeCols(xml, widths);
    const wide = [...widths.values()].reduce((a, b) => a + b, 0) > PORTRAIT_WIDTH;
    const views = writeViews(xml, header, index === firstVisible);
    xml = writePrint(views.xml, wide);
    setText(parts, ref.part, xml);
    if (header && index >= 0) printTitles.push({ index, name: ref.name, row: header });
    report.push({
      name: ref.name,
      header,
      frozen: views.frozen,
      landscape: wide,
      styled: newS.size,
    });
  }

  if (st?.dirty) setText(parts, "xl/styles.xml", st.toXml());

  // The workbook: opens on the first visible sheet; each header row printed on every page.
  let w = wb;
  if (w) {
    if (/<workbookView\b/.test(w))
      w = w.replace(/<workbookView\b[^>]*?\/?>/, (t) =>
        setAttr(setAttr(t, "activeTab", String(firstVisible)), "firstSheet", "0")
      );
    else if (/<bookViews\b[^>]*\/>/.test(w))
      w = w.replace(
        /<bookViews\b[^>]*\/>/,
        `<bookViews><workbookView activeTab="${firstVisible}"/></bookViews>`
      );
    else
      w = w.replace(
        /<sheets\b/,
        `<bookViews><workbookView activeTab="${firstVisible}"/></bookViews><sheets`
      );
    const titles = printTitles.filter(
      (p) =>
        !new RegExp(
          `<definedName\\b[^>]*name="_xlnm\\.Print_Titles"[^>]*localSheetId="${p.index}"`
        ).test(w)
    );
    if (titles.length) {
      const defs = titles
        .map(
          (p) =>
            `<definedName name="_xlnm.Print_Titles" localSheetId="${p.index}">'${escapeXml(p.name.replace(/'/g, "''"))}'!$${p.row}:$${p.row}</definedName>`
        )
        .join("");
      if (/<definedNames\b[^>]*\/>/.test(w))
        w = w.replace(/<definedNames\b[^>]*\/>/, `<definedNames>${defs}</definedNames>`);
      else if (/<\/definedNames>/.test(w))
        w = w.replace(/<\/definedNames>/, `${defs}</definedNames>`);
      else {
        // CT_Workbook: sheets, functionGroups, externalReferences, then definedNames.
        const after =
          /<\/externalReferences>|<externalReferences\b[^>]*\/>|<functionGroups\b[^>]*?(?:\/>|>[\s\S]*?<\/functionGroups>)|<\/sheets>/;
        const m = [...w.matchAll(new RegExp(after.source, "g"))].pop();
        if (m)
          w =
            w.slice(0, m.index! + m[0].length) +
            `<definedNames>${defs}</definedNames>` +
            w.slice(m.index! + m[0].length);
      }
    }
    if (w !== wb) setText(parts, "xl/workbook.xml", w);
  }
  return { bytes: writeParts(parts), sheets: report };
}

/**
 * Whether two packages hold the same figures: every sheet, and in it every cell's formula and value, the same. The
 * delivery pass must leave them so; a pass that did not is not handed over.
 */
export function polishedSame(before: Uint8Array, after: Uint8Array): boolean {
  const a = readCells(before).sheets;
  const b = readCells(after).sheets;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.name !== b[i]!.name || a[i]!.cells.size !== b[i]!.cells.size) return false;
    for (const [ref, c] of a[i]!.cells) {
      const d = b[i]!.cells.get(ref);
      if (!d || d.f !== c.f || JSON.stringify(d.v) !== JSON.stringify(c.v)) return false;
    }
  }
  return true;
}
