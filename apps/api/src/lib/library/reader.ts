/**
 * What a published Library item's public page shows that is worked out once, when it is published, from its frozen
 * snapshot (publication_items.reader):
 *
 *   - a deck: each shown slide's title (the page's outline, server-rendered for search engines and screen readers) and
 *     the figures on it; and for every figure, its value as the slide prints it, the sentence or table cell it was read
 *     from, its period, and the source(s) it stands for, named exactly as the slide's foot and Sources page name them
 *     (simpleslides/assemble.ts figureSourcesOf). That is "inspect a figure's source" without a single model call.
 *   - a workbook: each sheet's cells as text (its saved values, formatted by their number format), with each formula
 *     shown beside its value, cut to a size a page can carry.
 *
 * Pure: the caller reads the snapshot and its kit and stores what comes back.
 */
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import { shownDeck, type SimpleDeck } from "@simplesurface/shared";
import { cellOf, isDateFormat, readCells, type Cell } from "@simplesurface/sheets-engine";
import { readFacts } from "../../slide-maker/facts.js";
import { figureSourcesOf } from "../../simpleslides/assemble.js";
import type { SlideKit } from "../../simpleslides/deck.js";

type ReaderSource = {
  name: string;
  url?: string;
  host?: string;
  publisher?: string;
  year?: string;
};

type ReaderFigure = {
  /** As the slide prints it ("126.1 GW"). */
  value: string;
  /** What it is, in its source's words: the sentence, or the table row and column. */
  context: string;
  period: string | null;
  sources: ReaderSource[];
};

export type DeckReader = {
  kind: "deck";
  slides: { id: string; title: string; figs: string[] }[];
  figures: Record<string, ReaderFigure>;
};

type ReaderCell = { t: string; f?: string; b?: true };

export type WorkbookReader = {
  kind: "workbook";
  sheets: { name: string; rows: (ReaderCell | null)[][]; cut: boolean }[];
};

export type ItemReader = DeckReader | WorkbookReader | { kind: "none" };

const isEl = (n: ChildNode): n is Element => n.type === "tag";
const textOf = (n: ChildNode): string =>
  n.type === "text"
    ? (n as unknown as { data: string }).data
    : isEl(n)
      ? n.children.map(textOf).join("")
      : "";
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

function walk(nodes: ChildNode[], visit: (e: Element) => boolean | void): void {
  for (const n of nodes) {
    if (!isEl(n)) continue;
    // A visitor that answers true has read the element whole: its children are not visited.
    if (visit(n) === true) continue;
    walk(n.children, visit);
  }
}

/** A slide's title and its figures (ref → the value as printed), in page order. */
export function slideParts(html: string): { title: string; figs: [string, string][] } {
  const doc = parseDocument(html);
  let title = "";
  const figs: [string, string][] = [];
  walk(doc.children, (e) => {
    const cls = (e.attribs.class ?? "").split(/\s+/);
    if (!title && e.name === "h1") title = squash(textOf(e));
    else if (!title && cls.includes("ss-title")) title = squash(textOf(e));
    const ref = e.attribs["data-fig"];
    if (ref) {
      figs.push([ref, squash(textOf(e))]);
      return true;
    }
  });
  return { title, figs };
}

/**
 * A deck's reader: every shown slide's title and figures, and each figure's source. A deck with no kit (made before
 * decks kept their material) still gets its outline; its figures are listed with no source detail.
 */
export function deckReader(deck: Pick<SimpleDeck, "slides">, kit: SlideKit | null): DeckReader {
  const facts = kit ? readFacts(kit.input, kit.look) : null;
  const figures: Record<string, ReaderFigure> = {};
  const slides = shownDeck(deck).slides.map((s) => {
    const parts = slideParts(s.html);
    const refs: string[] = [];
    for (const [ref, value] of parts.figs) {
      if (!refs.includes(ref)) refs.push(ref);
      if (figures[ref]) continue;
      const fig = facts?.figures.get(ref);
      const sources = facts
        ? figureSourcesOf(ref, facts)
            .filter((x) => x.name)
            .map((x) => ({
              name: x.full ?? x.name,
              ...(x.url ? { url: x.url } : {}),
              ...(x.host ? { host: x.host } : {}),
              ...(x.publisher ? { publisher: x.publisher } : {}),
              ...(x.year ? { year: x.year } : {}),
            }))
        : [];
      figures[ref] = {
        value,
        context: fig?.context ? squash(fig.context) : "",
        period: fig?.period ?? null,
        sources,
      };
    }
    return { id: s.id, title: parts.title, figs: refs };
  });
  return { kind: "deck", slides, figures };
}

/** The most a workbook's page carries: rows and columns per sheet, and cells in all. */
const WORKBOOK_LIMITS = { rows: 300, cols: 30, cells: 25_000, sheets: 12 };

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

/** A cell's value as its number format shows it, near enough for reading: per cent, fixed decimals, thousands, dates. */
export function cellText(cell: Cell): string {
  const v = cell.v;
  if (v === undefined) return "";
  if (typeof v === "object") return v.error;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  const fmt = cell.fmt ?? "";
  if (fmt && isDateFormat(fmt)) {
    const d = new Date(EXCEL_EPOCH_MS + Math.round(v * 86_400_000));
    return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10);
  }
  // The format's first section (positive numbers), without quoted text, colours and conditions.
  const first = (fmt.split(";")[0] ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "");
  const decimals = /\.(0+)/.exec(first)?.[1]?.length ?? null;
  if (first.includes("%")) {
    return `${(v * 100).toLocaleString("en-US", {
      minimumFractionDigits: decimals ?? 0,
      maximumFractionDigits: decimals ?? 1,
    })}%`;
  }
  if (decimals !== null || first.includes(",")) {
    return v.toLocaleString("en-US", {
      useGrouping: first.includes(","),
      minimumFractionDigits: decimals ?? 0,
      maximumFractionDigits: decimals ?? 0,
    });
  }
  // General: as a spreadsheet shows it, at most 10 significant digits.
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(10)));
}

/** A workbook's reader: each sheet's used range from A1, cut to WORKBOOK_LIMITS. */
export function workbookReader(bytes: Uint8Array): WorkbookReader {
  const book = readCells(bytes);
  let budget = WORKBOOK_LIMITS.cells;
  const sheets: WorkbookReader["sheets"] = [];
  for (const sheet of book.sheets.slice(0, WORKBOOK_LIMITS.sheets)) {
    // cellOf is 1-based ("B12" → col 2, row 12): the grid is 0-based from A1.
    let maxRow = -1;
    let maxCol = -1;
    for (const [ref, c] of sheet.cells) {
      if (c.v === undefined && !c.f) continue;
      const at = cellOf(ref);
      if (!at) continue;
      maxRow = Math.max(maxRow, at.row - 1);
      maxCol = Math.max(maxCol, at.col - 1);
    }
    const nRows = Math.min(maxRow + 1, WORKBOOK_LIMITS.rows);
    const nCols = Math.min(maxCol + 1, WORKBOOK_LIMITS.cols);
    let cut = maxRow + 1 > nRows || maxCol + 1 > nCols;
    const rows: (ReaderCell | null)[][] = [];
    for (let r = 0; r < nRows; r++) {
      if (budget < nCols) {
        cut = true;
        break;
      }
      budget -= nCols;
      const row: (ReaderCell | null)[] = [];
      for (let c = 0; c < nCols; c++) row.push(null);
      rows.push(row);
    }
    for (const [ref, c] of sheet.cells) {
      const at = cellOf(ref);
      if (!at) continue;
      const r = at.row - 1;
      const col = at.col - 1;
      if (r >= rows.length || col >= nCols) continue;
      const t = cellText(c);
      if (!t && !c.f) continue;
      rows[r]![col] = { t, ...(c.f ? { f: c.f } : {}), ...(c.bold ? { b: true } : {}) };
    }
    sheets.push({ name: sheet.name, rows, cut });
  }
  return { kind: "workbook", sheets };
}
