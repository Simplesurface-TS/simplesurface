/**
 * Smart update — the rules the section writer must follow, enforced by code on what it returns.
 *
 *  - Citations given once for a whole list belong to every item of it (foldListCitations).
 *  - The document title is never repeated, and a section never starts with a level-1 heading.
 *  - Citations become Markdown links whose text is `[n]`, pointing at the incoming source's url; a number that is
 *    not an incoming source is dropped.
 *  - No invented figures: every figure in the new text must appear in the material, the section it replaces or the
 *    analyst's instructions. Figures are compared by value with their true scale and unit ("$16.1B", "16.1 billion",
 *    "16,100 million" and "16.1bn" are one value; parseNumericCell from @simplesurface/simpledoc). A sentence (or
 *    table row) whose figure is found nowhere is left out of the change, never silently: the change lists it in
 *    `leftOut` ("Left out: … (this figure isn't in the sources)") so the analyst sees it on the preview card. A change
 *    left with no text is dropped whole (engine.ts). Single-digit counts ("3 players") are not checked.
 *  - Figure conflicts survive only when the existing value is literally in the current section and the incoming
 *    one literally in the material.
 */

import {
  sameValue as sameRecord,
  extractFigures,
  readFigures,
  type Figure as FigureRecord,
} from "@simplesurface/shared/figures";
import { periodIn, samePeriod, type Period } from "@simplesurface/shared/report-numbers";
import { FLAG_RE } from "../filing/check-notes.js";
import { defineNumber, defineTable, fill } from "../../moe-content/store.js";
import { cut, removalOf, removedText, type LeftOut } from "../filing/leave-out.js";
import { figuresInUnits, readingsOf } from "../figures-ledger.js";

const FENCE = /^\s*(```|~~~)/;
/** The opening line of a simpledoc chart block (simpledoc serialize.ts writes it as a ```chart fence). */
const CHART_FENCE_OPEN = /^\s*(```|~~~)\s*chart\b/;
const TABLE_ROW = /^\s*\|/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}/;
const HEADING = /^\s{0,3}#{1,6}\s/;
const LIST_PREFIX = /^(\s*(?:[-*+]|\d+[.)])\s+|\s*>\s?)/;

/**
 * Sentences of one line of prose. Decimals ("16.1") never split: a break needs whitespace after the stop. Nor does a
 * reference's abbreviation before its number ("(printed p. 24; PDF p. 26)", "Note no. 5", "Fig. 3"): staging 12 Nov,
 * a sentence cut at "(PDF p." lost its citation to the next piece and was left out as citing nothing.
 */
const REFERENCE_STOP =
  /(?:^|[\s([;,])(?:p|pp|pg|no|nos|fig|figs|vol|ch|sec|para|art|ref|cf|approx|ca|c)\.$/i;
/**
 * A number's scale written as an abbreviation ("884,6 Mio. Euro", "1,2 Mrd. EUR") never ends a sentence: staging 11
 * Nov, thread 06440af9 round 7293e0ab left out 'Pfeiffer reports “884,6 Mio.' cut from the rest of its sentence.
 */
const SCALE_STOP = /\d\s?(?:Mio|Mrd|Bio|Tsd|Md)\.$/;
function sentences(text: string): string[] {
  // The breaks are kept (odd places), so a joined sentence keeps its own whitespace and is found in the text again.
  const parts = text.split(/(?<=[.!?])(\s+)(?=[A-Z0-9"“'‘([*_$€£₹¥])/);
  const out: string[] = [parts[0]!];
  for (let i = 1; i < parts.length; i += 2) {
    const gap = parts[i]!;
    const next = parts[i + 1]!;
    const last = out[out.length - 1]!;
    if ((REFERENCE_STOP.test(last) && /^\d/.test(next)) || SCALE_STOP.test(last))
      out[out.length - 1] = `${last}${gap}${next}`;
    else out.push(next);
  }
  return out;
}

/** What the walker tells about a table row: whether it is the table's header (its first row). */
export type UnitRow = { header: boolean };

const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/**
 * Walks prose lines (not code, not table separators) and drops the sentences `drop` rejects; a string from `drop`
 * replaces the sentence (counted as removed, not listed in `removedTexts`). Table rows are judged whole, with each
 * column's stated unit. Headings are kept as written.
 */
function filterSentences(
  markdown: string,
  drop: (sentence: string, kind: "prose" | "row", row?: UnitRow) => boolean | string
): { markdown: string; removed: number; removedTexts: string[] } {
  let rewritten = 0;
  const removedTexts: string[] = [];
  let fenced = false;
  const out: string[] = [];
  let inTable = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      out.push(line);
      continue;
    }
    // Anything but a table row (a blank line included) ends the table.
    if (!fenced && !TABLE_ROW.test(line)) inTable = false;
    if (fenced || !line.trim() || HEADING.test(line) || TABLE_SEP.test(line)) {
      out.push(line);
      continue;
    }
    if (TABLE_ROW.test(line)) {
      // The header row is a table's first.
      const header = !inTable;
      inTable = true;
      const verdict = drop(line, "row", { header });
      if (verdict === true) removedTexts.push(line.trim());
      else if (typeof verdict === "string") {
        rewritten++;
        if (verdict.trim()) out.push(verdict);
      } else out.push(line);
      continue;
    }
    const prefix = LIST_PREFIX.exec(line)?.[0] ?? "";
    const body = line.slice(prefix.length);
    const kept = sentences(body).flatMap((s) => {
      const verdict = drop(s, "prose");
      if (typeof verdict === "string") {
        rewritten++;
        return verdict.trim() ? [verdict] : [];
      }
      if (verdict) removedTexts.push(s.trim());
      return verdict ? [] : [s];
    });
    if (kept.length) out.push(prefix + kept.join(" "));
  }
  return {
    markdown: tidyBlankLines(out.join("\n")),
    removed: removedTexts.length + rewritten,
    removedTexts,
  };
}

const tidyBlankLines = (md: string): string => md.replace(/\n{3,}/g, "\n\n").trim();

/**
 * Rewrites prose sentences and table rows one at a time: `fn`'s string replaces the unit, undefined keeps it. The
 * text is returned untouched when nothing was rewritten.
 */
export function mapUnits(
  markdown: string,
  fn: (unit: string, kind: "prose" | "row", row?: UnitRow) => string | undefined
): string {
  let changed = false;
  const r = filterSentences(markdown, (s, kind, row) => {
    const next = fn(s, kind, row);
    if (next === undefined || next === s) return false;
    changed = true;
    return next;
  });
  return changed ? r.markdown : markdown;
}

/**
 * For each table of a text, in order, the citations that back a row citing nothing itself: those of the paragraph
 * directly above it (its caption, every sentence of it), of the table's own header and rows, and of a line of
 * citations only right after it. "Directly above" fails closed: only blank lines may stand between the caption and the
 * table. A heading, a list, a code block or another table in between (or a second paragraph) leaves the table nothing
 * from above, so a cited sentence two paragraphs up, under another heading or above another table never sources it. A
 * simpledoc chart block is the one exception: it draws a table and holds no words, so it stands between nothing.
 * The tables are the ones mapUnits walks: the k-th header row it passes is the k-th entry here.
 */
export function tableCitations(markdown: string, citesOf: (line: string) => number[]): number[][] {
  return tableSpans(markdown, citesOf).map((t) => t.cites);
}

/**
 * The tables of a text as tableCitations reads them, each with where it stands (`start` = its header row's first
 * character, `end` = its last row's end) and the citations that back it.
 */
export function tableSpans(
  markdown: string,
  citesOf: (line: string) => number[]
): { start: number; end: number; cites: number[] }[] {
  const out: { start: number; end: number; cites: number[] }[] = [];
  let fenced = false;
  // The paragraph directly above the next table: emptied by anything but prose or a blank line.
  let paragraph: number[] = [];
  let inParagraph = false;
  // A list goes on to the next blank line (an item's lazy continuation lines are part of it, never a caption).
  let inList = false;
  let table: { start: number; end: number; cites: number[] } | null = null;
  let afterTable: { cites: number[] } | null = null;
  let chart = false;
  let at = 0;
  for (const line of markdown.split("\n")) {
    const start = at;
    at += line.length + 1;
    const fence = FENCE.test(line);
    if (fence) {
      fenced = !fenced;
      if (fenced) chart = CHART_FENCE_OPEN.test(line);
    }
    if (fence || fenced) {
      // A simpledoc chart block draws a table of the part and holds no words: it stands between nothing. Any other code
      // block is not a caption, and stands between whatever is above it and a table under it. (A table runs on across a
      // fence, as mapUnits walks it, so the k-th table here stays its k-th.)
      if (chart) continue;
      paragraph = [];
      inParagraph = false;
      inList = false;
      afterTable = null;
      continue;
    }
    if (TABLE_ROW.test(line)) {
      if (!table) out.push((table = { start, end: start, cites: [...paragraph] }));
      table.end = start + line.length;
      table.cites.push(...citesOf(line));
      paragraph = [];
      inParagraph = false;
      inList = false;
      continue;
    }
    if (table) afterTable = table;
    table = null;
    if (!line.trim()) {
      inParagraph = false;
      inList = false;
      continue;
    }
    const heading = HEADING.test(line);
    if (heading || LIST_ITEM.test(line) || inList) {
      // Not a caption: a heading, or a list (its items and their continuation lines).
      paragraph = [];
      inParagraph = false;
      inList = !heading;
      afterTable = null;
      continue;
    }
    if (afterTable && citationsOnly(line)) {
      afterTable.cites.push(...citesOf(line));
      afterTable = null;
      continue;
    }
    afterTable = null;
    if (!inParagraph) paragraph = [];
    inParagraph = true;
    paragraph.push(...citesOf(line));
  }
  return out.map((t) => ({ ...t, cites: [...new Set(t.cites)] }));
}

/* ───────────────────────── citations under a list ───────────────────────── */

/** A line that is only citations ("[33], [34], [35]", "Sources: [1], [2]."), else null; the markers as written. */
function citationsOnly(line: string): string | null {
  const marks = line.match(CITE_ANY);
  if (!marks) return null;
  const rest = withoutMarkup(line).replace(/\bsources?\b|[\s,;.:()*_]/gi, "");
  return rest ? null : marks.join(", ");
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
const citesSomething = (line: string): boolean => new RegExp(CITE_ANY.source).test(line);

/**
 * Citations given once for a whole list belong to every item of it (#97): a list item, or a paragraph right after
 * the list, that is only citations ("[3], [5], [6]") is taken out and its citations put at the end of each item
 * above it that cites nothing itself (every item, when all of them already cite something). Never a lone line of
 * citations, never an item marked as having no source when its list gave one.
 */
export function foldListCitations(markdown: string): { markdown: string; folded: number } {
  const lines = markdown.split("\n");
  let folded = 0;
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i]!)) fenced = !fenced;
    if (fenced) continue;
    const item = LIST_ITEM.test(lines[i]!);
    const cites = citationsOnly(item ? lines[i]!.replace(LIST_PREFIX, "") : lines[i]!);
    if (!cites) continue;
    // The list just above: its items, back to the first line that is not one (one blank line allowed before a
    // paragraph of citations, none inside the list).
    let end = i - 1;
    if (!item && end >= 0 && !lines[end]!.trim()) end--;
    let start = end + 1;
    while (start - 1 >= 0 && LIST_ITEM.test(lines[start - 1]!)) start--;
    if (start > end) continue;
    const items = Array.from({ length: end - start + 1 }, (_, k) => start + k);
    const bare = items.filter((k) => !citesSomething(lines[k]!));
    // Before the item's closing full stop: the citation backs its sentence.
    for (const k of bare.length ? bare : items) {
      const stop = /([.!?]["”’)]*)?\s*$/.exec(lines[k]!)!;
      lines[k] = `${lines[k]!.slice(0, stop.index).trimEnd()} ${cites}${stop[1] ?? ""}`;
    }
    lines.splice(i, 1);
    i--;
    folded++;
  }
  return folded ? { markdown: tidyBlankLines(lines.join("\n")), folded } : { markdown, folded };
}

/* ───────────────────────── headings ───────────────────────── */

const norm = (s: string): string =>
  s
    .replace(/[*_`~#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * Removes a repeated document title anywhere, and the leading heading when the section keeps its own
 * (replace/append) — those headings are never the writer's to change. Level-1 headings become level 2:
 * a document has one title.
 */
export function fixHeadings(
  markdown: string,
  opts: { docTitle: string | null; dropLeadingHeading: boolean }
): string {
  const lines = markdown.split("\n");
  const title = opts.docTitle ? norm(opts.docTitle) : null;
  let fenced = false;
  let seenContent = false;
  const out: string[] = [];
  for (const line of lines) {
    if (FENCE.test(line)) fenced = !fenced;
    const head = !fenced && /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (head) {
      const text = norm(head[2]!);
      if (title && text === title) continue;
      if (!seenContent && opts.dropLeadingHeading) {
        seenContent = true;
        continue;
      }
      seenContent = true;
      out.push(head[1] === "#" ? `## ${head[2]}` : line);
      continue;
    }
    if (line.trim()) seenContent = true;
    out.push(line);
  }
  return tidyBlankLines(out.join("\n"));
}

/** The first heading's text, or null. */
export function leadingHeading(markdown: string): string | null {
  const first = markdown
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean);
  const m = first ? /^#{1,6}\s+(.+?)\s*#*$/.exec(first) : null;
  return m ? m[1]! : null;
}

/* ───────────────────────── citations ───────────────────────── */

/**
 * `[[n]](url)`, `[\[n\]](url)`, `[n](url)` (a link whose text is only the number, as writers sometimes cite),
 * `\[n\]`, `[n]`, `[n, m]`, and moe-report's `\[[1](u), [2](u)\]`.
 */
const CITE_ANY =
  /\[\\?\[(\d{1,4})\\?\]\]\([^)\s]*\)|\[(\d{1,4})\]\([^)\s]*\)|\\?\[((?:\[\d{1,4}\]\([^)\s]*\)|\d{1,4})(?:\s*,\s*(?:\[\d{1,4}\]\([^)\s]*\)|\d{1,4}))*)\\?\](?!\()/g;

/** A url as a link target: spaces, parentheses and angle brackets would end it early. */
const linkTarget = (url: string): string =>
  url
    .trim()
    .replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

/**
 * Rewrites every citation as `[[n]](url)` links for the incoming sources and drops numbers that are not one.
 * Returns the local numbers the text now cites.
 */
export function linkCitations(
  markdown: string,
  urlOf: ReadonlyMap<number, string>
): { markdown: string; cited: number[] } {
  const cited = new Set<number>();
  const out = markdown.replace(
    CITE_ANY,
    (_whole: string, linked: string | undefined, plain: string | undefined, group?: string) => {
      const single = linked ?? plain;
      const nums = single
        ? [Number(single)]
        : [...(group ?? "").matchAll(/\[(\d{1,4})\]\([^)]*\)|(\d{1,4})/g)].map((m) =>
            Number(m[1] ?? m[2])
          );
      const known = [...new Set(nums)].filter((n) => urlOf.has(n)).sort((a, b) => a - b);
      // "[2024]" in prose is a year, not a citation: a group of unknown numbers with a 4-digit one stays as written.
      if (!known.length && nums.some((n) => n >= 1000)) return _whole;
      known.forEach((n) => cited.add(n));
      // A source with no url (a title-only entry of an older document) stays a plain [n].
      return known
        .map((n) => (urlOf.get(n) ? `[[${n}]](${linkTarget(urlOf.get(n)!)})` : `[${n}]`))
        .join(", ");
    }
  );
  return { markdown: tidyAfterMarkers(out), cited: [...cited].sort((a, b) => a - b) };
}

/**
 * The punctuation a removed citation leaves behind, put right: "chain [7]." → "chain .", → "chain."; "chain, [7]."
 * → "chain,." → "chain."; double spaces become one. A stop glued to a word (".docx", "3.5") is never touched.
 */
export function tidyAfterMarkers(text: string): string {
  return text
    .replace(/[ \t]+([.,;:!?])(?=[\s)\]"”’]|$)/gm, "$1")
    .replace(/([,;:])(?=[.!?,;:](?:[\s)\]"”’]|$))/gm, "")
    .replace(/(\S)[ \t]{2,}(?=\S)/g, "$1 ");
}

/* ───────────────────────── numbers ───────────────────────── */

/** Text with citation markers, link targets and urls removed, so their digits are never read as figures. */
export function withoutMarkup(text: string): string {
  return text
    .replace(CITE_ANY, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<?\b(?:https?:\/\/|www\.)[^\s<>()[\]]+>?/gi, " ");
}

/** A sentence as plain words, to find it in another text whatever its citations and markup. */
const plainSentence = (text: string): string =>
  withoutMarkup(text)
    .replace(/[[\]*_`~>|\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A figure's true value: number × scale, with its unit ("$", "%", …) when written, else null. */
export type Figure = { value: number; unit: string | null; raw: string };

/**
 * Figures in a text, read by the shared reader (Indian and Western grouping, signs, pp), markup left out. A thin
 * adapter: the callers want a value, a unit and the figure as written.
 */
export function figuresIn(text: string): Figure[] {
  const plain = withoutMarkup(text);
  return readFigures(plain).map((f) => ({
    value: Number(f.value.toPrecision(12)),
    unit: f.unit,
    raw: plain.slice(f.start, f.end).trim(),
  }));
}

/** Numbers in a text, as digits without grouping ("16.10" → "16.1", "4,200" → "4200"). */
export function numbersIn(text: string): string[] {
  return figuresIn(text).map((f) => String(f.value));
}

const sameValue = (a: number, b: number): boolean =>
  a === b || Math.abs(a - b) <= Math.abs(b) * 1e-9;

/** Same value and the same unit (none on both sides counts as the same). */
export const sameFigureValue = (a: Figure, b: Figure): boolean =>
  sameValue(a.value, b.value) && a.unit === b.unit;

/** A year as a table writes it: "2030", "2030E", "2030F", "2030P", "FY2030", "FY2030E" (never a figure to source). */
const YEAR_LABEL = /^(?:FY\s?)?(?:19|20)\d{2}[EFPA]?$/i;

/** A figure worth a source: money, a share, a scaled or decimal number, or a large count (never a year). */
export const sourceable = (f: Figure): boolean =>
  !(f.unit === null && YEAR_LABEL.test(f.raw.trim())) &&
  (f.unit !== null ||
    /[.,]\d|[a-z]$/i.test(f.raw) ||
    (f.value >= 100 && !(f.value >= 1900 && f.value <= 2100 && /^\d{4}$/.test(f.raw))));

/**
 * Walks the sentences and table rows of a text with their figures as records: a table cell is read in its column's
 * unit, else its caption's or row label's (the shared table reader), and its digits as written (readingsOf).
 */
function judgeFigures(
  markdown: string,
  drop: (
    sentence: string,
    kind: "prose" | "row",
    row: UnitRow | undefined,
    figures: FigureRecord[],
    /** Where the unit starts in `markdown`: a figure's `at` less this is its place in the unit. */
    base: number
  ) => boolean | string
) {
  const records = figuresInUnits(markdown);
  let cursor = 0;
  return filterSentences(markdown, (s, kind, row) => {
    // Units come in order; one that cannot be found is read on its own.
    const found = markdown.indexOf(s, cursor);
    if (found >= 0) cursor = found + s.length;
    const inUnit =
      found >= 0
        ? records.filter((f) => f.at >= found && f.end <= found + s.length)
        : figuresInUnits(s);
    return drop(s, kind, row, inUnit, Math.max(found, 0));
  });
}

/**
 * Leaves out each sentence or table row with a figure that is in none of `allowedTexts`, and returns what was
 * left out so the analyst sees it. Figures are records of the text they are written in; a figure is backed when a record
 * of the allowed texts has its value within the claim's rounding (the shared `sameValue`), a table cell also by its digits as written.
 */
export function dropUnsupportedNumbers(
  markdown: string,
  allowedTexts: string[],
  /** Text the document already has (the section being changed): a sentence or row written there is always kept. */
  keepTexts: string[] = [],
  /**
   * `smallest`: leave out the figure's clause, or its table cell, when the sentence or row still reads without it
   * (filing, leave-out.ts); else the whole sentence or row goes.
   */
  opts: { smallest?: boolean } = {}
): { markdown: string; removed: number; removedTexts: string[]; left: LeftOut[] } {
  const allowed = allowedTexts.flatMap((t) => figuresInUnits(t).flatMap(readingsOf));
  const existing = keepTexts.map(plainSentence).join("\n");
  const left: LeftOut[] = [];
  const out = judgeFigures(markdown, (s, kind, _row, figures, base) => {
    const plain = plainSentence(s);
    if (plain.length >= 12 && existing.includes(plain)) return false;
    const bad = figures.filter(
      (f) => !readingsOf(f).some((r) => allowed.some((a) => sameRecord(r, a)))
    );
    if (!bad.length) return false;
    if (opts.smallest) {
      const removal = removalOf(
        s,
        kind,
        bad.map((f) => ({ start: f.at - base, end: f.end - base }))
      );
      const part: LeftOut = { level: removal.level, text: removedText(s, removal) };
      for (let i = 0; i < removal.count; i++) left.push(part);
      if (removal.level === "clause" || removal.level === "cell") return cut(s, removal.ranges);
    } else left.push({ level: kind === "row" ? "row" : "sentence", text: s.trim() });
    return true;
  });
  return { ...out, left };
}

/**
 * The sentences and table rows of `markdown` that state one of `values` (figures as written, e.g. "$44.9B"), exactly
 * as they appear — to tag them with the conflict they depend on.
 */
export function unitsStating(markdown: string, values: Figure[]): string[] {
  const hits: string[] = [];
  judgeFigures(markdown, (s, _kind, _row, figures) => {
    const hit = figures.some((fig) =>
      readingsOf(fig).some((f) =>
        values.some((v) => sameValue(v.value, f.value) && (v.unit === f.unit || !v.unit || !f.unit))
      )
    );
    if (hit) hits.push(s.trim());
    return false;
  });
  return hits;
}

/** Removes these sentences / table rows (as `unitsStating` returned them). */
export function removeUnits(
  markdown: string,
  units: readonly string[]
): { markdown: string; removed: number } {
  const set = new Set(units);
  const r = filterSentences(markdown, (s) => set.has(s.trim()));
  return { markdown: r.markdown, removed: r.removed };
}

/** The shortest unit, in plain words, that counts as a repeat: "Yes." or "2024" said twice is no repeat. */
const REPEAT_MIN_CHARS = 12;

/**
 * Text added to a part, without what the part already says: each sentence (of a paragraph or a list item) and table
 * row whose words `existing` already has as one of its own sentences or rows, citations and markup aside, is left
 * out, and returned in `repeated` so the filed line can say so. A list item or a table whose every unit was a repeat
 * goes with them; a table's header stays while it heads a row of its own. Nothing else is touched: a unit that only
 * says much the same thing in other words is the writer's to leave out (prompts.ts), never code's to judge.
 * Staging 13 Nov, thread eef4f119 (filing.write, seq 4): asked to add an answer to "Key numbers", the writer wrote
 * the part's three bullets back word for word before its two new ones, and all five went in after the three.
 */
export function dropRepeatedUnits(
  markdown: string,
  existing: string
): { markdown: string; repeated: string[] } {
  const have = new Set<string>();
  filterSentences(existing, (s, kind) => {
    if (kind === "row") return false;
    const k = plainSentence(s);
    if (k.length >= REPEAT_MIN_CHARS) have.add(k);
    return false;
  });
  // A table row is a repeat only of a row of one of the part's tables, word for word: never of prose (T12, 18 Nov
  // E1/E3: the 2025 row of a filed table was counted "already there" and the analyst found it nowhere). The part
  // keeps that row, so nothing it had is lost.
  const haveRows = new Set<string>();
  for (const t of tablesOf(existing.split("\n")))
    for (const r of t.rows) {
      const k = plainSentence(r);
      if (k.length >= REPEAT_MIN_CHARS) haveRows.add(k);
    }
  if (!have.size && !haveRows.size) return { markdown, repeated: [] };
  const repeated: string[] = [];
  const r = filterSentences(markdown, (s, kind, row) => {
    if (row?.header) return false;
    const k = plainSentence(s);
    if (k.length < REPEAT_MIN_CHARS || !(kind === "row" ? haveRows : have).has(k)) return false;
    repeated.push(s.trim());
    return true;
  });
  return repeated.length
    ? { markdown: withoutHeaderOnlyTables(r.markdown), repeated }
    : { markdown, repeated };
}

/**
 * T12 (data loss): every table row of the answer the analyst saw goes into the simpledoc. A filing's text is the
 * writer's, then code's checks; a row of an answer's table that is missing from the same table in the text (matched
 * by its header, else by the rows they share) is put back as the answer wrote it, after the row that preceded it there,
 * unless the part already has it in a table with that header. A table the text does not carry at all is not this
 * change's (the planner sent it elsewhere, or the part has it already) and is left alone.
 */
export function restoreAnswerRows(
  answer: string,
  written: string,
  /** The part's text as it stands (an append): rows it already has are never written twice. */
  existing = ""
): { markdown: string; restored: string[] } {
  const restored: string[] = [];
  const answerTables = tablesOf(answer.split("\n"));
  if (!answerTables.length) return { markdown: written, restored };
  const lines = written.split("\n");
  const have = new Map<string, Set<string>>();
  // Every row of the part's tables by its label and its figures: the same row under another header (a column added)
  // is the part's already.
  const partRows = new Set<string>();
  for (const t of tablesOf(existing.split("\n"))) {
    const set = have.get(headerKey(t.header)) ?? new Set<string>();
    for (const r of t.rows) {
      set.add(rowKey(r));
      partRows.add(rowFigures(r));
    }
    have.set(headerKey(t.header), set);
  }
  const inserts: { at: number; rows: string[] }[] = [];
  const used = new Set<number>();
  for (const t of answerTables) {
    const body = t.rows.filter((r) => !TABLE_SEP.test(r) && rowKey(r));
    if (!body.length) continue;
    const keys = body.map(rowKey);
    const tablesNow = tablesOf(lines);
    // The same table in the text: its header, else the table sharing most of its row labels (a writer may add a source
    // column or rename one).
    let match = tablesNow.find(
      (w) => !used.has(w.start) && headerKey(w.header) === headerKey(t.header)
    );
    if (!match) {
      // At least half the rows of the smaller of the two share their labels.
      let best = 0;
      for (const w of tablesNow) {
        if (used.has(w.start)) continue;
        const shared = w.rows.filter((r) => keys.includes(rowKey(r))).length;
        if (shared >= 1 && shared * 2 >= Math.min(keys.length, w.rows.length) && shared > best)
          [best, match] = [shared, w];
      }
    }
    if (!match) continue;
    used.add(match.start);
    const now = match.rows.map(rowKey);
    const already = have.get(headerKey(t.header)) ?? have.get(headerKey(match.header));
    body.forEach((row, k) => {
      const key = keys[k]!;
      if (now.includes(key) || already?.has(key) || partRows.has(rowFigures(row))) return;
      // A row whose cells cannot be lined up with the text's columns still goes in, as the answer wrote it.
      const aligned = alignRow(row, t.header, match.header) ?? row.trim();
      // After the nearest earlier row of the answer's table that the text has, else under the rule.
      let at = match.start + 2;
      for (let j = k - 1; j >= 0; j--) {
        const idx = match.rows.findIndex((r) => rowKey(r) === keys[j]);
        if (idx >= 0) {
          at = match.start + 2 + idx + 1;
          break;
        }
      }
      const slot = inserts.find((x) => x.at === at);
      if (slot) slot.rows.push(aligned);
      else inserts.push({ at, rows: [aligned] });
      restored.push(row.trim());
    });
  }
  for (const ins of inserts.sort((a, b) => b.at - a.at)) lines.splice(ins.at, 0, ...ins.rows);
  return { markdown: restored.length ? lines.join("\n") : written, restored };
}

/** A row as its label and its figures' values ("2024|58176"): the same row whatever its other cells say. */
const rowFigures = (row: string): string =>
  [
    rowKey(row),
    ...figuresIn(row)
      .map((f) => `${f.value}${f.unit ?? ""}`)
      .sort(),
  ].join("|");

/**
 * An answer's row in the columns of the text's table: as written when the headers agree, else each cell under the
 * column of the same name (a column the answer lacks stays empty). Null when a cell with words has no column to go in.
 */
function alignRow(row: string, fromHeader: string, toHeader: string): string | null {
  if (headerKey(fromHeader) === headerKey(toHeader)) return row.trim();
  const from = cellsOf(fromHeader).map(normCell);
  const to = cellsOf(toHeader).map(normCell);
  const cells = cellsOf(row);
  const out = to.map(() => "");
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]!;
    if (!cell) continue;
    // The row's label always heads it; any other cell goes under its own column's name.
    const j = i === 0 ? 0 : to.indexOf(from[i] ?? "");
    if (j < 0) return null;
    out[j] = cell;
  }
  return `| ${out.join(" | ")} |`;
}

/**
 * T12: a line of citations only, written straight under a table ("[2], [3]"), is read by Markdown as one more row of
 * the table (GFM: a table runs on to the first blank line), so the simpledoc showed a junk row of citations under the
 * filed table. A blank line keeps it a line of its own, as the writer wrote it; what it cites still backs the table
 * (tableSpans reads a line of citations after a table across a blank line). Nothing else is touched.
 */
export function separateTableCitations(markdown: string): string {
  const lines = markdown.split("\n");
  let fenced = false;
  let changed = false;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) fenced = !fenced;
    if (
      !fenced &&
      i > 0 &&
      TABLE_ROW.test(lines[i - 1]!) &&
      !TABLE_ROW.test(line) &&
      line.trim() &&
      citationsOnly(line) !== null
    ) {
      out.push("");
      changed = true;
    }
    out.push(line);
  }
  return changed ? out.join("\n") : markdown;
}

/** A table left with its header and no row (every row was a repeat) says nothing: it goes, header and rule too. */
function withoutHeaderOnlyTables(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    if (!TABLE_ROW.test(lines[i]!)) {
      out.push(lines[i++]!);
      continue;
    }
    const start = i;
    while (i < lines.length && TABLE_ROW.test(lines[i]!)) i++;
    const table = lines.slice(start, i);
    if (table.some((l, k) => k > 0 && !TABLE_SEP.test(l))) out.push(...table);
  }
  return tidyBlankLines(out.join("\n"));
}

/* ───────────────────────── units ───────────────────────── */

const SCALE_WORDS: [RegExp, string][] = [
  [/\b(?:trillion|tn)\b/i, "trillion"],
  [/\b(?:billion|bn)\b|(?<=\d)\s?b\b/i, "billion"],
  [/\b(?:million|mn)\b|(?<=\d)\s?m\b/i, "million"],
  [/\b(?:thousand)\b|(?<=\d)\s?k\b/i, "thousand"],
  [/\bcrore\b/i, "crore"],
  [/\blakh\b/i, "lakh"],
];

/**
 * A reader comparing figures at a glance is misled when one section mixes scales ("$2.75 billion", "$900 million") or
 * currencies. Returns what is mixed ("scales: billion, million"), or null when the money figures agree. A warning for
 * the log; nothing is changed or left out.
 */
export function mixedUnits(markdown: string): string | null {
  const scales = new Set<string>();
  const currencies = new Set<string>();
  for (const f of figuresIn(markdown)) {
    if (f.unit === null || f.unit === "%") continue;
    currencies.add(f.unit);
    const scale = SCALE_WORDS.find(([re]) => re.test(f.raw));
    if (scale) scales.add(scale[1]);
  }
  const mixed = [
    scales.size > 1 ? `scales: ${[...scales].join(", ")}` : "",
    currencies.size > 1 ? `currencies: ${[...currencies].join(", ")}` : "",
  ].filter(Boolean);
  return mixed.length ? mixed.join("; ") : null;
}

// --- content/quickwins: the preview card's left-out lines (copy:guards.LEFT_OUT; the 220-character cut stays code)
// and the card headline's length (setting:guards.headline_chars). ---
const LEFT_OUT = defineTable("copy:guards.LEFT_OUT", {
  figure: "Left out: {{text}} (this figure isn't in the sources)",
  row: "Left out: {{text}} (the rewrite dropped this row)",
});

/** The line the preview card shows for a sentence that was left out. */
export function leftOutLine(sentence: string): string {
  const plain = sentence
    .replace(/\[\\?\[(\d{1,4})\\?\]\]\([^)]*\)/g, "[$1]")
    .replace(/\s+/g, " ")
    .trim();
  const short = plain.length > 220 ? `${plain.slice(0, 219).trimEnd()}…` : plain;
  return fill(LEFT_OUT().figure, { text: short });
}

/* ───────────────────────── conflicts ───────────────────────── */

/**
 * A figure pair the writer reports. `same`: the writer's call that both measure the same thing for the same period
 * and scope (a conflict) — false means a different measure (an addition). `what`: what the incoming figure measures
 * and who gives it ("Gartner's narrower measure, cloud inference only"), for the label of an addition.
 */
export type RawConflict = { existing: string; incoming: string; same?: boolean; what?: string };
export type KeptConflict = {
  existing: { value: string; cite: number | null };
  incoming: { value: string; cite: number | null };
};

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The first citation number right after `value` in `text` (same sentence), else null. */
function citeAfter(text: string, value: string): number | null {
  const at = text.indexOf(value);
  if (at < 0) return null;
  const rest = text.slice(at + value.length);
  const end = rest.search(/(?<=[.!?])\s|\n/);
  const sentence = end >= 0 ? rest.slice(0, end + 1) : rest;
  const m = /\[\\?\[?(\d{1,4})/.exec(sentence);
  return m ? Number(m[1]) : null;
}

const YEAR = /\b(?:19|20)\d{2}\b/g;

/**
 * The year a figure is for: written in the value itself ("$29.8B in 2025"), else the first year after it in its
 * sentence, else the last one before it. Citations and links are not read. Null when the sentence names no year.
 */
export function yearOf(value: string, text: string): string | null {
  const own = withoutMarkup(value).match(YEAR);
  if (own) return own[0]!;
  const at = text.indexOf(value);
  if (at < 0) return null;
  const before = text.slice(0, at);
  const after = text.slice(at + value.length);
  const lastStop = [...before.matchAll(/[.!?]\s|\n/g)].pop();
  const from = lastStop ? lastStop.index + lastStop[0].length : 0;
  const stop = after.search(/[.!?](?=\s)|\n/);
  const pre = withoutMarkup(before.slice(from)).match(YEAR);
  const post = withoutMarkup(stop >= 0 ? after.slice(0, stop) : after).match(YEAR);
  return post?.[0] ?? pre?.[pre.length - 1] ?? null;
}

/**
 * The period of the figure `value` as written at its place in `text`: the period its record carries (the report
 * reader's, from its sentence, row or column), else one written in the value itself. Null when none is named.
 */
function periodOfValue(value: string, text: string): Period | null {
  const at = text.indexOf(value);
  if (at < 0) return null;
  const record = extractFigures(text, { sourceId: "pair", how: "read" }).figures.find(
    (f) => f.at < at + value.length && f.end > at
  );
  return record?.period ?? periodIn(value);
}

/** A pair whose values are literally where the writer says: the existing in the section, the incoming in the material. */
function literalPair(
  c: RawConflict,
  section: string,
  material: string
): { existing: string; incoming: string } | null {
  const existing = squash(String(c?.existing ?? ""));
  const incoming = squash(String(c?.incoming ?? ""));
  if (!existing || !incoming || existing === incoming) return null;
  if (!/\d/.test(existing) || !/\d/.test(incoming)) return null;
  if (!section.includes(existing) || !material.includes(incoming)) return null;
  return { existing, incoming };
}

/**
 * True when a pair is one measure with two values: the writer did not call it a different measure, both figures
 * carry the same unit, and both are for the same year. A narrower scope or another year is an addition, never a
 * conflict.
 */
function sameMeasure(
  c: RawConflict,
  pair: { existing: string; incoming: string },
  section: string,
  material: string
): boolean {
  if (c.same === false) return false;
  const a = figuresIn(pair.existing)[0];
  const b = figuresIn(pair.incoming)[0];
  if (!a || !b || a.unit !== b.unit) return false;
  const pa = periodOfValue(pair.existing, section);
  const pb = periodOfValue(pair.incoming, material);
  return !!pa && !!pb && samePeriod(pa, pb);
}

/**
 * Keeps the writer's figure conflicts only when they are real: the existing value literally in the current
 * section, the incoming one literally in the material, the two different, and the same measure (sameMeasure).
 * First one wins (one per change).
 */
export function keepConflicts(
  raw: RawConflict[],
  sectionText: string,
  materialText: string
): KeptConflict | null {
  const section = squash(sectionText);
  const material = squash(materialText);
  for (const c of raw) {
    const pair = literalPair(c, section, material);
    if (!pair || !sameMeasure(c, pair, section, material)) continue;
    return {
      existing: { value: pair.existing, cite: citeAfter(section, pair.existing) },
      incoming: { value: pair.incoming, cite: citeAfter(material, pair.incoming) },
    };
  }
  return null;
}

/** The first real pair that measures something different (an addition), with what it measures. */
export function differentMeasure(
  raw: RawConflict[],
  sectionText: string,
  materialText: string
): { incoming: string; what: string | null } | null {
  const section = squash(sectionText);
  const material = squash(materialText);
  for (const c of raw) {
    const pair = literalPair(c, section, material);
    if (!pair || sameMeasure(c, pair, section, material)) continue;
    const what = squash(String(c.what ?? "")).replace(/[.;:,]+$/, "");
    return { incoming: pair.incoming, what: what ? what.slice(0, 120) : null };
  }
  return null;
}

/** Plain words of a block, to compare a rewrite with the section it came from. */
const blockKey = (block: string): string => plainSentence(block);

/**
 * When a rewrite keeps every block (paragraph, table, list) of the current section and only adds new ones, the
 * new blocks — in order — else null. Lets a rewrite that only adds a different measure become an append.
 */
export function addedBlocks(current: string, rewritten: string): string | null {
  const split = (md: string) =>
    md
      .split(/\n\s*\n/)
      .map((b) => b.trim())
      .filter(Boolean);
  const have = split(current).map(blockKey);
  const next = split(rewritten);
  const keys = next.map(blockKey);
  if (!have.every((k) => keys.includes(k))) return null;
  const added = next.filter((_, i) => !have.includes(keys[i]!));
  return added.length ? added.join("\n\n") : null;
}

/** True when `markdown` still states `value`'s figure (prose or a table cell in its column's unit). */
export function statesFigure(markdown: string, value: string): boolean {
  const f = figuresIn(value)[0];
  return !!f && unitsStating(markdown, [f]).length > 0;
}

/* ───────────────────────── table rows ───────────────────────── */

type TableSpan = { start: number; end: number; header: string; rows: string[] };

const normCell = (c: string): string =>
  c
    .replace(/\[\?\[?\d{1,4}\?\]?\]?(\([^)]*\))?/g, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const headerKey = (row: string): string => cellsOf(row).map(normCell).join("|");
const rowKey = (row: string): string => normCell(cellsOf(row)[0] ?? "");

/** The GFM tables of a Markdown text (outside code fences): line span, header row, body rows. */
function tablesOf(lines: string[]): TableSpan[] {
  const out: TableSpan[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i]!)) fenced = !fenced;
    if (fenced || !TABLE_ROW.test(lines[i]!) || !TABLE_SEP.test(lines[i + 1] ?? "")) continue;
    let end = i + 2;
    while (end < lines.length && TABLE_ROW.test(lines[end]!)) end++;
    out.push({ start: i, end, header: lines[i]!, rows: lines.slice(i + 2, end) });
    i = end - 1;
  }
  return out;
}

/**
 * Puts back the table rows a rewrite dropped. Tables are matched by their header row, rows by their first cell
 * ("2027"); a dropped row goes back after the row that preceded it in the original, else at the top of the
 * table. A row whose table the rewrite dropped altogether cannot be placed and is returned in `lost`, so the
 * preview lists it — a row is never lost silently.
 */
export function restoreDroppedRows(
  before: string,
  after: string
): { markdown: string; restored: number; lost: string[] } {
  const lines = after.split("\n");
  const tablesAfter = tablesOf(lines);
  const lost: string[] = [];
  let restored = 0;
  // Insertions per line index of `after`, applied from the bottom up so indexes stay valid.
  const inserts: { at: number; rows: string[] }[] = [];
  for (const t of tablesOf(before.split("\n"))) {
    const match = tablesAfter.find((a) => headerKey(a.header) === headerKey(t.header));
    if (!match) {
      const keysAnywhere = new Set(tablesAfter.flatMap((a) => a.rows.map(rowKey)));
      lost.push(...t.rows.filter((r) => !keysAnywhere.has(rowKey(r))).map((r) => r.trim()));
      continue;
    }
    const have = new Set(match.rows.map(rowKey));
    t.rows.forEach((row, k) => {
      const key = rowKey(row);
      if (!key || have.has(key)) return;
      // After the nearest earlier original row that is still in the rewrite.
      let at = match.start + 2;
      for (let j = k - 1; j >= 0; j--) {
        const idx = match.rows.findIndex((r) => rowKey(r) === rowKey(t.rows[j]!));
        if (idx >= 0) {
          at = match.start + 2 + idx + 1;
          break;
        }
      }
      const slot = inserts.find((x) => x.at === at);
      if (slot) slot.rows.push(row);
      else inserts.push({ at, rows: [row] });
      have.add(key);
      restored++;
    });
  }
  for (const ins of inserts.sort((a, b) => b.at - a.at)) lines.splice(ins.at, 0, ...ins.rows);
  return { markdown: lines.join("\n"), restored, lost };
}

/** The line the preview card shows for a table row a rewrite dropped and code could not put back. */
export function lostRowLine(row: string): string {
  const plain = row.replace(/\s+/g, " ").trim();
  return fill(LEFT_OUT().row, {
    text: plain.length > 220 ? `${plain.slice(0, 219)}…` : plain,
  });
}

/* ───────────────────────── headlines ───────────────────────── */

/** A headline is one line on a card: longer first sentences are cut at a word. */
const HEADLINE_CHARS = 160;
const headlineChars = defineNumber("setting:guards.headline_chars", HEADLINE_CHARS);

/**
 * A filed part's card headline: the first sentence of its first paragraph or list item, as plain words (no
 * citations, links or markup, no trailing full stop). Null when the text has no prose (a table only, or nothing).
 */
export function headlineOf(markdown: string): string | null {
  const max = headlineChars();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced || !line.trim() || HEADING.test(line) || TABLE_ROW.test(line)) continue;
    const plain = withoutMarkup(line.replace(LIST_PREFIX, ""))
      // The figure check's notes ("(no source)", "(to check: …)") are for the page, not the card.
      .replace(FLAG_RE, "")
      .replace(/\[([^\]]*)\]/g, "$1")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .replace(/\s+([.,;:!?])/g, "$1")
      .trim();
    const first = (sentences(plain)[0] ?? "").replace(/[.:;]+$/, "").trim();
    if (!first) continue;
    if (first.length <= max) return first;
    const cut = first.slice(0, max);
    return `${cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : max).trimEnd()}…`;
  }
  return null;
}
