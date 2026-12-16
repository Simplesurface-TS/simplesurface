/**
 * How many pages a DOCX brief fills (PRD 3.5.19, 28 Nov: a brief asked for 2 pages ran to 3). Code, not a model: the
 * page is the Word writer's own (moe-next/writers/docx.ts and docx-parts.ts: A4, 1-inch margins, Calibri 11pt body at
 * 1.2 line spacing, 7pt after a paragraph; the title 26pt; headings 18/15/13/12pt with their space before and after;
 * tables 10pt), and each block of the markdown is laid out on it line by line. An estimate that leans long, so a brief
 * it passes does not run over in a common office app.
 *
 *   pagesAsked(text)   "a 2-page brief", "two pages", "one page" -> 2, 2, 1; null when no page count was given
 *   pagesOf(markdown)  the pages the markdown fills as a DOCX file
 *   lengthAsked(text)  the length asked, in words (a page ask at setting:docx.page_words a page) and pages
 */
import { defineNumber } from "../moe-content/store.js";
import { wordsAsked } from "./brief.js";

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  single: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/** The pages the analyst asked for ("a 2-page brief", "two pages", "on one page", "a single page"), else null. */
export function pagesAsked(text: string | null | undefined): number | null {
  const m =
    /\b(\d{1,2}|one|single|two|three|four|five|six|seven|eight|nine|ten)[\s-]*(?:A4\s+)?(?:pages?|pagers?)\b/i.exec(
      text ?? ""
    );
  if (!m) return null;
  const raw = m[1]!.toLowerCase();
  const n = /^\d+$/.test(raw) ? Number(raw) : (NUMBER_WORDS[raw] ?? 0);
  return n >= 1 && n <= 40 ? n : null;
}

/** The page's text area, in points (A4 16838 twips high, 1440 twips top and bottom). */
const PAGE_PT = (16838 - 2 * 1440) / 20;
/** The text width, in points (A4 11906 twips wide, 1440 twips each side). */
const WIDTH_PT = (11906 - 2 * 1440) / 20;
/** Calibri's line height over its size, and its average character width over its size (prose, spaces counted). */
const LINE = 1.22;
const CHAR = 0.47;

/** Lines a text takes at `size` points in `width` points, wrapped at words. */
function linesOf(text: string, size: number, width = WIDTH_PT): number {
  const perLine = Math.max(10, Math.floor(width / (size * CHAR)));
  let lines = 0;
  let at = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = word.length + (at ? 1 : 0);
    if (at && at + w > perLine) {
      lines++;
      at = word.length;
    } else at += w;
  }
  return lines + (at ? 1 : 0) || 1;
}

/** A block's text as printed: link addresses, markdown marks and comments out. */
const printed = (s: string): string =>
  s
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\]\([^)\s]*\)/g, "]")
    .replace(/\[(\d{1,3})\]/g, "$1")
    .replace(/[*_`>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** [size, line spacing over single, space before, space after] for the title and each heading level, in points. */
const HEADS: Record<number, [number, number, number, number]> = {
  0: [26, 1, 0, 12],
  1: [18, 1, 18, 6],
  2: [15, 1, 16, 5],
  3: [13, 1, 12, 4],
  4: [12, 1, 10, 3],
};

/** Points one table takes: each row as tall as its longest cell wrapped in its column, at 10pt. */
function tablePt(rows: string[]): number {
  const cells = rows
    .filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r))
    .map((r) =>
      r
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => printed(c))
    );
  const cols = Math.max(1, ...cells.map((c) => c.length));
  const colWidth = WIDTH_PT / cols - 11;
  return (
    cells.reduce(
      (pt, row) =>
        pt + Math.max(...row.map((c) => linesOf(c || "x", 10, colWidth))) * 10 * LINE * 1.05 + 5,
      0
    ) + 6
  );
}

/** Points a run of list items takes (each its own paragraph, indented, 3pt after). */
function listPt(items: string[]): number {
  return items.reduce(
    (pt, it) => pt + linesOf(printed(it), 11, WIDTH_PT - 18) * 11 * LINE * 1.2 + 3,
    7
  );
}

/**
 * The pages the brief's markdown fills as a DOCX file: its blocks laid out on the writer's page, each at its own size
 * and spacing, rounded up to whole pages. A first level-1 heading is the title; every other heading is a heading of
 * its level. Leans long (keep-with-next headings, uneven breaks): 4% over, before rounding.
 */
export function pagesOf(markdown: string): number {
  let pt = 0;
  let titled = false;
  const blocks = markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  for (const block of blocks) {
    const lines = block.split("\n");
    const head = /^(#{1,6})\s+(.*)$/.exec(lines[0]!);
    if (head && lines.length === 1) {
      const level = head[1]!.length;
      const key = level === 1 && !titled ? 0 : Math.min(4, level);
      if (level === 1) titled = true;
      const [size, spacing, before, after] = HEADS[key]!;
      pt += before + linesOf(printed(head[2]!), size) * size * LINE * spacing + after;
      continue;
    }
    if (lines.every((l) => l.trim().startsWith("|"))) {
      pt += tablePt(lines);
      continue;
    }
    if (lines.every((l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l) || /^\s{2,}\S/.test(l))) {
      pt += listPt(lines);
      continue;
    }
    pt += linesOf(printed(block), 11) * 11 * LINE * 1.2 + 7;
  }
  return Math.max(1, Math.ceil((pt * 1.04) / PAGE_PT));
}

/**
 * Words a page of the brief holds, for a length asked in pages (setting:docx.page_words): the model is asked for this
 * many words a page, and the page estimate above checks the file it writes.
 */
const pageWords = defineNumber("setting:docx.page_words", 400);

/** The length the analyst asked for, in words and (when they asked in pages) pages; null when they gave none. */
export function lengthAsked(
  text: string | null | undefined
): { words: number; pages: number | null } | null {
  const pages = pagesAsked(text);
  const words = wordsAsked(text) ?? (pages ? pages * pageWords() : null);
  return words ? { words, pages } : null;
}

/** The analyst asked for a brief or a summary ("a short brief", "summarise it"), with or without a length. */
export const asksBrief = (text: string | null | undefined): boolean =>
  /\b(?:brief|briefing note|summary|summari[sz]e|exec(?:utive)?\s+summary|one[\s-]pager)\b/i.test(
    text ?? ""
  );
