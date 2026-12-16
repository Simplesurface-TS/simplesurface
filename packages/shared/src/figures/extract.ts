/**
 * Figures out of a text, block by block: each paragraph or line run is read once (never a page-wide search per
 * figure), each markdown table through report-numbers' parseTables so a bare cell under a "(INR crore)" column
 * becomes one record in the column's unit. Pure and synchronous; the async variant yields to the event loop every
 * ~20k characters so a 200k-character page never holds the answer path up.
 */
import {
  CURRENCY_ISO,
  CURRENCY_MARKS,
  SCALE_FACTOR,
  readCell,
  readHeader,
  type Measure,
  type Scale,
} from "../report-numbers/read.js";
import { continentalAsEnglish, numberStyleOf } from "./continental.js";
import { parseTables, type NumberCell, type ParsedTable } from "../report-numbers/tables.js";
import { captionOf, periodNear, sentenceAt } from "./context.js";
import { currencyUnit, joinSpacedGroups, readFigures } from "./read.js";
import {
  EXTRACTOR_VERSION,
  MAX_FIGURES_PER_SOURCE,
  type Figure,
  type FigureHints,
  type FigureHow,
  type ReadFigure,
  type SourceFigures,
  type SourceHead,
  type SourceState,
} from "./types.js";

export type ExtractOptions = {
  sourceId: string;
  how: FigureHow;
  /** What the caller knows of the page (its title and publisher); the first heading and first line are added. */
  head?: SourceHead;
  /** Set for a shown passage ("S3.2"): ids are `S3.2#<offset>` and each record carries the passage. */
  passage?: string;
  /** The most figures to keep (1,500). */
  cap?: number;
  /**
   * Read a scale or currency in brackets in the words around a table (a row label "Hotel overnight stays (m)", "Spend
   * per tourist (€)") as its bare cells' unit, as a column header's brackets are (aroundBrackets). Off by default: the
   * session ledger and the figure check never set it, and a deck's kit sets it only when made with it
   * (slide-maker/facts.ts FactsInput.figureReader), so a deck made before redraws as it did.
   */
  brackets?: boolean;
};

export type Extracted = { figures: Figure[]; truncated: boolean; head: SourceHead };

/* ───────────────────────── measures ───────────────────────── */

const ISO_OF_UNIT: Record<string, string> = { "₹": "INR", $: "USD", "€": "EUR", "£": "GBP" };
/** The ISO code a figure's unit stands for ("₹" → "INR", "JPY" → "JPY"), else null (a per cent, a multiple …). */
export const isoOfUnit = (unit: string | null): string | null =>
  unit ? (ISO_OF_UNIT[unit] ?? (/^[A-Z]{3}$/.test(unit) ? unit : null)) : null;

const SCALE_NAME: [number, Scale][] = [
  [1e3, "thousand"],
  [1e5, "lakh"],
  [1e6, "million"],
  [1e7, "crore"],
  [1e9, "billion"],
  [1e12, "trillion"],
];

/** What a read figure counts, in the report reader's terms. */
export function measureOf(f: Pick<ReadFigure, "unit" | "scale">): Measure {
  const scale = SCALE_NAME.find(([n]) => n === f.scale)?.[1] ?? null;
  const currency = isoOfUnit(f.unit);
  return {
    unit: f.unit === "pp" || f.unit === "x" ? f.unit : null,
    currency,
    percent: f.unit === "%",
    scale,
  };
}

/* ───────────────────────── a cell's unit from the words around the table ───────────────────────── */

const HINT_SCALES: Record<string, Scale> = {
  thousand: "thousand",
  thousands: "thousand",
  million: "million",
  millions: "million",
  mn: "million",
  billion: "billion",
  billions: "billion",
  bn: "billion",
  trillion: "trillion",
  trillions: "trillion",
  tn: "trillion",
  crore: "crore",
  crores: "crore",
  lakh: "lakh",
  lakhs: "lakh",
};
const HINT = new RegExp(
  String.raw`(?:(?<![\p{L}\d])(${CURRENCY_MARKS})\s*)?\b(thousands?|millions?|billions?|trillions?|crores?|lakhs?|bn|mn|tn)\b`,
  "iu"
);

/** A per cent stated as a unit ("Share %", "per cent"), never one written onto a number ("(+10%/yr)", "4.8% CAGR"). */
const PERCENT_WORDS = /(?<![\d.])%|(?<![\d.]\s?)(?:\bper\s?cent\b|\bpercent\b|\bprozent\b)/i;

/**
 * A unit stated in words, not in brackets: "INR crore", "USD billions", "$ million", "share %". The report reader
 * takes a unit from a bracketed header only; a table whose header says "INR crore" or whose caption says "(USD
 * billions)" above it still gives its bare cells that unit. Null when the words state none.
 */
function unitWords(text: string | null | undefined): Measure | null {
  if (!text) return null;
  const m = statedScale(text);
  if (m) {
    const currency = m[1] ? (CURRENCY_ISO[m[1].toLowerCase()] ?? null) : null;
    return {
      unit: null,
      currency,
      percent: false,
      scale: HINT_SCALES[m[2]!.toLowerCase()] ?? null,
    };
  }
  if (PERCENT_WORDS.test(text)) return { unit: null, currency: null, percent: true, scale: null };
  return null;
}

/**
 * The first scale word the words state as a unit, never one that is a figure's own: in "Aira invests EUR 300 million"
 * the "million" is the figure's, and the bare cells of the table under it are full numbers (18 Nov deck B slide 8 read
 * a "500,000" target as 500,000 million heat pumps a year).
 */
function statedScale(text: string): RegExpExecArray | null {
  const all = new RegExp(HINT.source, "giu");
  for (let m = all.exec(text); m; m = all.exec(text))
    if (m[1] || !FIGURE_BEFORE.test(text.slice(0, m.index))) return m;
  return null;
}
/**
 * A numeral right before a scale word, with spaces only between: the word is that figure's own ("300 million"). A year
 * set off by a comma ("Sales 2024, USD billions") or a scale stated with its currency ("FY2025 INR crore") is a unit.
 */
const FIGURE_BEFORE = /[0-9] *$/;

/** A cell's text writes a scale of its own ("EUR 300 million", "$4.2bn"), read with no column around it. */
function ownScale(written: string): boolean {
  const own = readCell(written, readHeader(""));
  return own.kind === "number" && !!own.measure.scale;
}

/**
 * The scale and currency a bracket in the words around a table states, as a column header's brackets are read
 * (readHeader): "Hotel overnight stays (m)" is million, "Spend per tourist (€)" is EUR, "Spending (€ million)" EUR
 * million. Only a bracket that states nothing else: a physical unit, a per cent, a rate ("(€/night)") or a currency
 * written as a code ("(EUR m)", "(SEK m)", "(MSEK)", "(MEUR)", read by PR #1185's reader, not here) gives none. Null when
 * no bracket states one. Read only when ExtractOptions.brackets is set.
 */
function aroundBrackets(text: string | null | undefined): Measure | null {
  if (!text) return null;
  for (const m of text.matchAll(/\(([^()]*)\)/g)) {
    const inner = m[1]!;
    if (inner.includes("/") || /[A-Z]{3}/.test(inner)) continue;
    const read = readHeader(`(${inner})`).measure;
    if (read.unit || read.percent || !(read.scale || read.currency)) continue;
    return { unit: null, currency: read.currency, percent: false, scale: read.scale };
  }
  return null;
}

/**
 * A lead-in line above a table counts only for a scale or currency it states ("Sales, USD billions:"): a sentence that
 * merely mentions a per cent ("share reached 48%") is not a unit for the table's cells.
 */
function scaleOnly(text: string | null | undefined): string | null {
  return text && unitWords(text)?.scale ? text : null;
}

/** What a coverage cell counts: countries, markets, states, regions, cities … (never a measure such as "GW"). */
const PLACES_COUNTED =
  /^(?:countr(?:y|ies)|markets?|(?:member )?states?|regions?|nations?|economies|economy|cities|city|provinces?|territories|territory)$/i;

/**
 * A cell that counts places in one or two (a "13 countries" coverage cell): a whole number below 100 that names what
 * it counts itself, with no currency, per cent or scale. Not a figure to source, as "13 countries" in prose is not (18
 * Nov curation: the check left out "13 countries" and "21 countries" cells for want of a source). A bare "13" under a
 * "(TWh)" column is a figure: its column, not the cell, says what it counts.
 */
function isSmallCount(cell: NumberCell): boolean {
  const m = cell.measure;
  return (
    !!m.unit &&
    PLACES_COUNTED.test(m.unit) &&
    /\p{L}/u.test(cell.written) &&
    !m.currency &&
    !m.percent &&
    !m.scale &&
    cell.decimals === 0 &&
    Number.isInteger(cell.value) &&
    Math.abs(cell.value) < 100
  );
}

/**
 * A bare cell (its own text and its column give no unit) read in the unit its column header, else the caption above
 * the table, else its row label states. A cell with a unit of its own keeps it.
 */
function inStatedUnit(
  cell: NumberCell,
  header: string | null | undefined,
  around: (string | null | undefined)[],
  /** A cell of the table, in another column, writes a scale of its own ("EUR 300 million"). */
  scalesInCells: () => boolean,
  brackets = false
): NumberCell {
  const m = cell.measure;
  if (stating(m)) return cell;
  const hint = hintAround(header, around, scalesInCells, brackets);
  if (!hint) return cell;
  const scale = hint.scale ? SCALE_FACTOR[hint.scale] : 1;
  return { ...cell, value: cell.value * scale, measure: hint };
}

/** A measure that states something: a currency, a per cent, a scale or a unit. */
const stating = (m: Measure): boolean => !!(m.currency || m.percent || m.scale || m.unit);

/** The unit the words a table's cells sit under state in words: its column header, else the words around the table. */
function hintAround(
  header: string | null | undefined,
  around: (string | null | undefined)[],
  scalesInCells: () => boolean,
  /** Brackets in the words around the table state a unit too (ExtractOptions.brackets). */
  brackets = false
): Measure | null {
  for (const [i, w] of [header, ...around].entries()) {
    const hint = unitWords(w) ?? (brackets && i > 0 ? aroundBrackets(w) : null);
    // A scale from the words around the table (its caption, the line above it, its first column, its row) is the
    // table's only when its cells do not write their own: in a table that says "EUR 300 million" in a cell, a bare
    // "500,000" is a full number. The column's own header always states its column's unit.
    if (i > 0 && hint?.scale && scalesInCells()) continue;
    if (hint) return hint;
  }
  return null;
}

/**
 * The measure a table column gives its bare cells: its header's brackets ("(mn b/d)", "(USD bn)", "(%)", "(MSEK)"), else
 * the unit its header or the words around the table state (inStatedUnit's order). Null when nothing states one.
 */
function columnMeasure(
  col: { header: string; measure: Measure },
  around: (string | null | undefined)[],
  scalesInCells: () => boolean,
  brackets = false
): Measure | null {
  return stating(col.measure)
    ? col.measure
    : hintAround(col.header, around, scalesInCells, brackets);
}

/**
 * A figure the strict cell reader left as text ("~3.3", "around 4.4", "approx. 7.5") read in its column's measure, as a
 * bare cell beside it is (UAE deck, 26 Nov: "3.47" under "(mn b/d)" read 3.47 million and "around 4.4" read 4.4 plain
 * units, so a chart of the two drew October at 0.0000044). A bare number is in the column's unit: its value takes the
 * column's scale, currency or per cent. An approximation word never changes the value. A figure that writes a scale or
 * a unit of its own keeps it, never scaled again; with the column's scale it takes the column's physical unit ("b/d").
 * Null when the column states nothing, or the figure is not in it.
 */
export function inColumnMeasure<
  F extends Pick<ReadFigure, "value" | "scale" | "unit" | "tolerance" | "per">,
>(f: F, stated: Measure | null): { figure: F; measure: Measure } | null {
  if (!stated || f.per) return null;
  if (f.unit === null && f.scale === 1) {
    const k = stated.scale ? SCALE_FACTOR[stated.scale] : 1;
    const unit = stated.percent
      ? "%"
      : stated.currency
        ? (currencyUnit(stated.currency) ?? stated.currency)
        : null;
    return {
      figure: { ...f, value: f.value * k, scale: k, tolerance: f.tolerance * k, unit },
      measure: { ...stated },
    };
  }
  const own = measureOf(f);
  if (!stated.unit || own.unit || own.percent || own.scale !== stated.scale) return null;
  if (own.currency && stated.currency && own.currency !== stated.currency) return null;
  return { figure: f, measure: { ...own, unit: stated.unit } };
}

/**
 * A stored table-cell record read before a bare approximate cell took its column's measure (EXTRACTOR_VERSION < 5):
 * re-read in its column header's measure, its place and its words unchanged, so refs to it (the k-th span) still name
 * it. Only the column header is read (the record keeps no caption): a record no header states a measure for is kept.
 * No model call. The same record when nothing needs repairing.
 */
export function repairedCellRecord(f: Figure): Figure {
  if (!f.cell || f.how === "calculate" || f.unit !== null || f.scale !== 1) return f;
  if (f.measure && stating(f.measure)) return f;
  const col = { header: f.cell.column, measure: readHeader(f.cell.column).measure };
  const read = inColumnMeasure(
    f,
    columnMeasure(col, [], () => false)
  );
  if (!read) return f;
  return {
    ...read.figure,
    measure: read.measure,
    cell: { ...f.cell, unit: read.figure.unit ?? read.measure.unit },
  };
}

/* ───────────────────────── masks ───────────────────────── */

const URL_SPAN = /<?\b(?:https?:\/\/|www\.)[^\s<>()[\]]+>?/gi;
/**
 * A bare citation mark, "[3]" or "[1, 4]" (never a link's text), its numbers in group 1: the one pattern every reader
 * of citation marks in Moe's material uses (the figure check, the slide maker, the deck's material).
 */
export const CITE_MARKS = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g;

/** The numbers a text's citation marks name, once each, in the order they first appear ("[1, 2] … [2]" → [1, 2]). */
export function citeNumbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(CITE_MARKS))
    for (const n of m[1]!.split(",").map((x) => Number(x.trim())))
      if (!out.includes(n)) out.push(n);
  return out;
}
/** A place label at the start of a passage: "Page 12:", "Slide 4:", "Sheet Revenue, rows 1–40:". */
const PLACE_LABEL = /^(?:Page \d+:|Slide \d+:|Sheet [^:\n]{1,60}, rows? \d+[–-]\d+:)/;
const PAGE_LABEL = /^Page (\d+):/;

/** The text with URLs, citation marks and a place label blanked (same length), so none reads as a figure. */
function masked(text: string): string {
  const blank = (m: string) => " ".repeat(m.length);
  return text.replace(URL_SPAN, blank).replace(CITE_MARKS, blank).replace(PLACE_LABEL, blank);
}

/* ───────────────────────── blocks ───────────────────────── */

type Block = {
  kind: "prose" | "table";
  start: number;
  end: number;
  page?: number;
  heading?: string;
  /** A later piece of a long table: its header lines, put in front of the piece when it is read. */
  prefix?: string;
  /** The caption the table's first piece found. */
  caption?: string | null;
};

const isTableLine = (l: string) => l.trimStart().startsWith("|");

/** The prose line above a table, across blank lines (a lead-in such as "Sales, USD billions:"); not a heading or table. */
function leadAbove(text: string, tableStart: number): string | null {
  let end = tableStart - 1;
  while (end > 0) {
    const start = text.lastIndexOf("\n", end - 1) + 1;
    const line = text.slice(start, end);
    if (line.trim()) return isTableLine(line) || /^\s{0,3}#{1,6}\s/.test(line) ? null : line;
    end = start - 1;
  }
  return null;
}

/** The text's blocks in reading order, each with the page and heading in force where it starts. */
function* blocksOf(text: string): Generator<Block> {
  let page: number | undefined;
  let heading: string | undefined;
  let at = 0;
  let open = null as Block | null;
  const close = function* () {
    if (open) {
      const b = open;
      open = null;
      yield b;
    }
  };
  while (at <= text.length) {
    const nl = text.indexOf("\n", at);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(at, end);
    if (!line.trim()) {
      yield* close();
    } else {
      const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      const pg = PAGE_LABEL.exec(line);
      const table = isTableLine(line);
      if (pg) page = Number(pg[1]);
      const kind = table ? "table" : "prose";
      // A heading is a block of its own; a page label starts a new block; a table never mixes with prose.
      if (h || pg || (open && open.kind !== kind)) yield* close();
      if (!open)
        open = {
          kind,
          start: at,
          end,
          ...(page !== undefined ? { page } : {}),
          ...(heading ? { heading } : {}),
        };
      else open.end = end;
      if (h) {
        yield* close();
        heading = clean(h[1]!);
      }
    }
    if (nl < 0) break;
    at = nl + 1;
  }
  yield* close();
}

function clean(s: string): string {
  return s
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/* ───────────────────────── records ───────────────────────── */

function recordOf(
  f: ReadFigure,
  base: number,
  opts: ExtractOptions,
  ctx: {
    sentence: string;
    period: Figure["period"];
    hints: FigureHints;
    page?: number;
    cell?: Figure["cell"];
    measure?: Measure;
  }
): Figure {
  const at = base + f.start;
  const { start: _s, end: _e, ...rest } = f;
  void _s;
  void _e;
  return {
    ...rest,
    id: opts.passage ? `${opts.passage}#${at}` : `${opts.sourceId}@${at}`,
    sourceId: opts.sourceId,
    how: opts.how,
    at,
    end: base + f.end,
    ...(opts.passage ? { passage: opts.passage } : {}),
    measure: ctx.measure ?? measureOf(f),
    period: ctx.period,
    sentence: ctx.sentence,
    hints: ctx.hints,
    ...(ctx.cell ? { cell: ctx.cell } : {}),
    ...(ctx.page !== undefined ? { page: ctx.page } : {}),
  };
}

/** A cell's figure as the page wrote it: `written` was read from `view`, the same cell in the English view. */
function writtenIn(raw: string, view: string, written: string): string {
  const at = view.indexOf(written);
  return at < 0 ? written : raw.slice(at, at + written.length);
}

/** A table cell read as a figure: its value in the column's unit, "Row · Column" as its sentence. */
function cellFigure(
  cell: NumberCell,
  table: ParsedTable,
  tableNo: number,
  base: number,
  raw: string,
  opts: ExtractOptions,
  ctx: { caption: string | null; heading?: string; page?: number }
): Figure {
  const col = table.columns[cell.col]!;
  const row = table.rows[cell.row]!;
  const m = cell.measure;
  const unit = m.percent ? "%" : m.currency ? (currencyUnit(m.currency) ?? m.currency) : null;
  const scale = m.scale ? SCALE_FACTOR[m.scale] : 1;
  const at = base + cell.start + Math.max(0, raw.indexOf(cell.written));
  const id = opts.passage ? `${opts.passage}#${at}` : `${opts.sourceId}@${at}`;
  const hints: FigureHints = {
    ...(ctx.heading ? { heading: ctx.heading } : {}),
    ...(ctx.caption ? { caption: ctx.caption } : {}),
    ...(row.label ? { row: row.label } : {}),
    ...(col.header ? { column: col.header } : {}),
  };
  return {
    id,
    sourceId: opts.sourceId,
    how: opts.how,
    at,
    end: at + cell.written.length,
    ...(opts.passage ? { passage: opts.passage } : {}),
    value: cell.value,
    shown: cell.value / scale,
    scale,
    unit,
    qualifier: null,
    qualifierText: null,
    raw: cell.written,
    tolerance: 0.5 * 10 ** -cell.decimals * scale,
    measure: m,
    period: cell.period,
    sentence: `${row.label} · ${col.header}`.slice(0, 240),
    cell: { table: tableNo, row: row.label, column: col.header, unit: unit ?? m.unit },
    hints,
    ...(ctx.page !== undefined ? { page: ctx.page } : {}),
  };
}

/** The most a prose block is read in one piece: longer ones are cut at a line or sentence, so a slice never runs long. */
export const BLOCK_MAX = 8_000;

/** Where to cut a long run of text that has to stop near `from + max`: a line end, else a sentence end, else a space. */
function cutNear(text: string, from: number, to: number, max: number): number {
  const limit = Math.min(to, from + max);
  if (limit >= to) return to;
  const floor = from + Math.floor(max / 2);
  const nl = text.lastIndexOf("\n", limit - 1);
  if (nl >= floor) return nl + 1;
  const sentence = text.lastIndexOf(". ", limit - 2);
  if (sentence >= floor) return sentence + 2;
  const space = text.lastIndexOf(" ", limit - 1);
  return space > from ? space + 1 : limit;
}

/** The blocks of the text, a prose block longer than {@link BLOCK_MAX} cut into pieces of about that size. */
function* sizedBlocks(text: string): Generator<Block> {
  for (const b of blocksOf(text)) {
    if (b.end - b.start <= BLOCK_MAX) {
      yield b;
      continue;
    }
    if (b.kind === "prose") {
      for (let at = b.start; at < b.end; ) {
        const end = cutNear(text, at, b.end, BLOCK_MAX);
        yield { ...b, start: at, end };
        at = end;
      }
      continue;
    }
    // A long table is read in pieces of rows, each led by the table's header lines so its columns still mean something.
    let headEnd = text.indexOf("\n", b.start);
    if (headEnd < 0 || headEnd >= b.end) {
      yield b;
      continue;
    }
    const second = text.indexOf("\n", headEnd + 1);
    const ruleEnd = second < 0 || second > b.end ? b.end : second;
    if (/^\|?[\s:|-]+\|?$/.test(text.slice(headEnd + 1, ruleEnd).trim())) headEnd = ruleEnd;
    const prefix = `${text.slice(b.start, headEnd)}\n`;
    const first = cutNear(text, b.start, b.end, BLOCK_MAX);
    yield { ...b, end: first };
    for (let at = first; at < b.end; ) {
      const end = cutNear(text, at, b.end, BLOCK_MAX);
      yield { ...b, start: at, end, prefix };
      at = end;
    }
  }
}

/** The core, as a generator that yields after about `slice` characters, so the async variant can let go. */
function* run(given: string, opts: ExtractOptions, slice: number): Generator<void, Extracted> {
  // Digits grouped with plain spaces read as one number, in prose and in table cells alike (./spaced.ts); same length.
  const text = joinSpacedGroups(given);
  // A continental page writes "139.500", "46,5" and "1,2 Mio." (./continental.ts): its style is decided once for the
  // whole text, so a short block of it is read the same way as the rest. Tables are read from the English view (same
  // length); prose is read by readFigures, told the page's style, so a figure's raw text stays as written.
  const style = numberStyleOf(text);
  const continental = style !== null;
  const view = style ? continentalAsEnglish(text, style) : text;
  const cap = opts.cap ?? MAX_FIGURES_PER_SOURCE;
  const figures: Figure[] = [];
  const head: SourceHead = { ...(opts.head ?? {}) };
  let truncated = false;
  let tableNo = 0;
  let lastCaption: string | null = null;
  let lastLeadIn: string | null = null;
  let since = 0;
  const full = () => figures.length >= cap;
  for (const b of sizedBlocks(text)) {
    if (full()) {
      // The cap is reached: say whether anything was left unread.
      truncated = readFigures(masked(text.slice(b.start)), { limit: 1, style }).length > 0;
      break;
    }
    const chars = b.end - b.start;
    since += chars;
    const lead = b.prefix ?? "";
    const block = lead + text.slice(b.start, b.end);
    // Where cell offsets (in `block`) count from, in the text.
    const base = b.start - lead.length;
    if (b.kind === "table") {
      const caption: string | null = b.prefix ? lastCaption : captionOf(text, b.start);
      lastCaption = caption;
      const leadIn: string | null = b.prefix ? lastLeadIn : leadAbove(text, b.start);
      lastLeadIn = leadIn;
      // A bare citation mark in a cell ("92,500 [1]") is blanked first, so the cell still reads as a number.
      const read = continental ? lead + view.slice(b.start, b.end) : block;
      const tables = parseTables(read.replace(CITE_MARKS, (m) => " ".repeat(m.length)));
      for (const t of tables) {
        const no = b.prefix ? tableNo - 1 : tableNo++;
        // The columns whose cells write a scale of their own ("EUR 300 million"), never one their header gives them:
        // read once a table, only when the words around it state a scale at all.
        let scaled: Set<number> | null = null;
        const scaledCols = () =>
          (scaled ??= new Set(
            t.rows.flatMap((r) =>
              r.cells.filter((o) => o.kind === "number" && ownScale(o.written)).map((o) => o.col)
            )
          ));
        for (const row of t.rows)
          for (const c of row.cells) {
            if (full()) {
              truncated = true;
              break;
            }
            if (c.start < 0 || t.columns[c.col]!.role !== "value") continue;
            const around = [
              caption ?? scaleOnly(leadIn),
              c.col > 0 ? t.columns[0]?.header : null,
              c.col > 0 ? row.label : null,
            ];
            const scalesInCells = () => [...scaledCols()].some((k) => k !== c.col);
            if (c.kind === "number") {
              if (isSmallCount(c)) continue;
              const raw = block.slice(c.start, c.end);
              // Read from the English view of a German page: the record keeps the cell's figure as written.
              const cell = continental
                ? { ...c, written: writtenIn(raw, read.slice(c.start, c.end), c.written) }
                : c;
              figures.push(
                cellFigure(
                  inStatedUnit(
                    cell,
                    t.columns[c.col]!.header,
                    around,
                    scalesInCells,
                    !!opts.brackets
                  ),
                  t,
                  no,
                  base,
                  raw,
                  opts,
                  {
                    caption,
                    heading: b.heading,
                    page: b.page,
                  }
                )
              );
              continue;
            }
            if (c.kind === "empty") continue;
            // A cell the strict reader leaves as text ("about 5", "12*", a range) is still read as prose, with its
            // row and column kept, and in its column's measure as a bare cell beside it is ("~3.3" under "(mn b/d)").
            const raw = masked(block.slice(c.start, c.end));
            const col = t.columns[c.col]!;
            let stated: Measure | null | undefined;
            for (const read of readFigures(raw, { limit: cap - figures.length + 1, style })) {
              if (full()) {
                truncated = true;
                break;
              }
              const own = inColumnMeasure(
                read,
                (stated ??= columnMeasure(col, around, scalesInCells, !!opts.brackets))
              );
              const f = own?.figure ?? read;
              figures.push(
                recordOf(f, base + c.start, opts, {
                  ...(own ? { measure: own.measure } : {}),
                  sentence: `${row.label} · ${col.header}`.slice(0, 240),
                  period: c.period ?? periodNear(raw, f.start, f.end),
                  hints: {
                    ...(b.heading ? { heading: b.heading } : {}),
                    ...(caption ? { caption } : {}),
                    ...(row.label ? { row: row.label } : {}),
                    ...(col.header ? { column: col.header } : {}),
                  },
                  page: b.page,
                  cell: {
                    table: no,
                    row: row.label,
                    column: col.header,
                    unit: f.unit ?? own?.measure.unit ?? null,
                  },
                })
              );
            }
          }
      }
    } else {
      const hay = masked(block);
      if (!head.h1 && /^\s{0,3}#\s+/.test(block))
        head.h1 = clean(block.replace(/^\s{0,3}#\s+/, ""));
      if (!head.lead && block.trim().length >= 40 && !/^\s{0,3}#/.test(block))
        head.lead = clean(block.replace(PLACE_LABEL, "")).slice(0, 200);
      for (const f of readFigures(hay, { limit: cap - figures.length + 1, style })) {
        if (full()) {
          truncated = true;
          break;
        }
        figures.push(
          recordOf(f, b.start, opts, {
            sentence: sentenceAt(block, f.start, f.end),
            period: periodNear(hay, f.start, f.end),
            hints: b.heading ? { heading: b.heading } : {},
            page: b.page,
          })
        );
      }
    }
    if (since >= slice) {
      since = 0;
      yield;
    }
  }
  return { figures, truncated, head };
}

/** Figures of `text`, synchronously. Fine for a shown passage (≤ 1,400 chars); a whole page uses the async variant. */
export function extractFigures(text: string, opts: ExtractOptions): Extracted {
  const it = run(text, opts, Number.POSITIVE_INFINITY);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/** Lets the event loop run: setImmediate where there is one (Node), else a zero timeout. */
const tick = () =>
  new Promise<void>((resolve) => {
    const g = globalThis as { setImmediate?: (f: () => void) => unknown };
    if (g.setImmediate) g.setImmediate(resolve);
    else setTimeout(resolve, 0);
  });

/** Figures of a long text, yielding to the event loop (setImmediate) about every 20k characters. */
export async function extractFiguresAsync(
  text: string,
  opts: ExtractOptions,
  slice = 8_000
): Promise<Extracted> {
  const it = run(text, opts, slice);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    await tick();
  }
}

/** A source's whole record: its figures with the state and length of the text they were read from. */
export function sourceFiguresOf(
  text: string,
  opts: ExtractOptions & { state: SourceState }
): SourceFigures {
  const { figures, truncated, head } = extractFigures(text, opts);
  return {
    sourceId: opts.sourceId,
    state: opts.state,
    chars: text.length,
    extractor: EXTRACTOR_VERSION,
    head,
    figures,
    ...(truncated ? { truncated: true } : {}),
  };
}

/** Same, for a long text (async). */
export async function sourceFiguresOfAsync(
  text: string,
  opts: ExtractOptions & { state: SourceState }
): Promise<SourceFigures> {
  const { figures, truncated, head } = await extractFiguresAsync(text, opts);
  return {
    sourceId: opts.sourceId,
    state: opts.state,
    chars: text.length,
    extractor: EXTRACTOR_VERSION,
    head,
    figures,
    ...(truncated ? { truncated: true } : {}),
  };
}
