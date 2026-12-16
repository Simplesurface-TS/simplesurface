/**
 * The facts a slide set is made from, read once by code before any model call.
 *
 * Facts are what the analyst can trace: the sources the chat answer cites (read in full), the analyst's uploads, or
 * the report when there is one. The chat answer itself is the storyline, never a figure source: a figure on a slide
 * must be a figure written in a fact.
 *
 * Each fact is split into paragraphs and tables ("S2.p4", "S2.t1") and every figure written in it gets a ref
 * ("S2:n7"), so a figure is traced by construction: the model can only place a figure by its ref, and a ref is a
 * figure code found in a passage. Code shows it exactly as the passage wrote it.
 *
 * Figures in the chat answer that no fact writes are "untraced": they never reach a slide, and the chat's handover
 * line names them.
 */
import {
  numberBook,
  parseWritten,
  publisherOf,
  type DesignPalette,
  type EngineNumberIn,
  type NumberBook,
  type WrittenBlock,
  type WrittenNumber,
} from "@simplesurface/shared/design";
import type { DeclaredFact, FactVerdict } from "./claims.js";
import {
  CITE_MARKS,
  EXTRACTOR_VERSION,
  citeNumbersIn,
  extractFigures,
  readFigures,
  repairedCellRecord,
  sameValue as sameFigure,
  type Figure,
  type SourceFigures,
} from "@simplesurface/shared/figures";
import { parseTables, type ParsedTable } from "@simplesurface/shared/report-numbers";
import type { Briefing } from "../document-agents/types.js";
import { stripCheckNotes } from "../moe-next/filing/check-notes.js";
import { leaveOutUnsourced } from "../document-agents/unsourced.js";
import { tableSpans } from "../moe-next/update/guards.js";
import { arithmeticFrom } from "../moe-next/filing/derived.js";

/** One fact source: a cited web page, an upload, or a part of the report. */
export type FactSource = {
  /** "S2" (a cited source), "F1" (an upload), "R3" (a part of the report). */
  id: string;
  title: string;
  url?: string;
  /** The text read in full, as markdown (tables as pipe tables). */
  text: string;
  /**
   * Who a slide names as its source when the text cites none of `FactsInput.citations`. Empty for Moe's own material (an
   * answer, a simpledoc part): an uncited figure there names no source.
   */
  publisher?: string;
  /**
   * The source's figure ledger, when the session already read this very text (a stored page): its records are the
   * facts' figures and nothing is read again. Used only when it describes this text (same length).
   */
  figures?: SourceFigures | null;
  /**
   * A primary source (an analyst's file, Phase 1 S3): it is its own source. Its figures name it (its publisher), never
   * a mark in its own text ("[3]", a footnote, is not this deck's citation), and its tables are sourced as they stand.
   */
  primary?: true;
};

export type FactsInput = {
  /** The slides' title: the report's title, or the question. */
  title: string;
  /** The simpledoc the material was read from, by its title (Facts.docTitle). */
  docTitle?: string;
  /** The analyst's question, when the slides come from a chat answer. */
  question?: string;
  /** The chat answer (markdown): the storyline the slides follow. Not a figure source. */
  answer?: string;
  sources: FactSource[];
  /** How many figures the report marked as having no source ("(no source)", "(to check: …)"): they are left out of the
   *  facts, so they are never on a slide. */
  checkNotes?: number;
  /**
   * The report's own Sources ([1] IEA …): what its parts' citation marks point at. `date`: when the cited page says it
   * was published ("2025-03-12", or "2025" when only the year is sure), when known and not a crawl date (deck-material.ts
   * citationDate). Absent on a kit made before it: such a deck draws as it always did.
   */
  citations?: { n: number; title: string; url?: string; date?: string }[];
  /**
   * The figure reader the kit was made with. 2: a bare table cell takes the scale or currency a bracket in its row's
   * label or the table's caption states ("Hotel overnight stays (m) | 363.6" is 363.6 million; extract.ts
   * ExtractOptions.brackets). Absent (a kit made before 27 Nov): read as before, so an old deck redraws byte for byte.
   */
  figureReader?: 2;
  /**
   * fact-library (10 Dec, Nottingham): a percentage-point figure whose marks are only near it, and that is the
   * difference of two figures above it with marks of their own, cites what they cite (carryCites). Set on a kit made
   * from now on; absent on one made before, which draws as it did.
   */
  workedCites?: true;
};

/** Text without the figure check's notes, and how many it had (moe-next/filing/check-notes.ts). */
function noNotes(text: string, count: { n: number }): string {
  const out = stripCheckNotes(text);
  count.n += out.notes;
  return out.markdown;
}

/**
 * A slide label Moe puts before a part's title ("Slide 2 — ", "slide 2: ", "Slide 2. "): the word, a number, then a
 * separator. Without the number and separator it is part of the title ("Slides that sell").
 */
const SLIDE_LABEL = /^\s*slide\s*\d+(?:\.\d+)*\s*[—–:·.)-]\s*/i;

/**
 * A part's title without its label: no slide label ("Slide 2 — "), no numbering ("1. ", "2 · "). What a part is matched
 * by (deck-material.ts partKey) and what a chart drawn from its table is titled (table-chart.ts).
 */
export const partTitle = (s: string): string =>
  s.replace(SLIDE_LABEL, "").replace(/^\s*\d+(?:\.\d+)*\s*[·.:)-]?\s*/, "");

/** A paragraph or table of a fact, as a prompt shows it: every figure marked with its ref. */
export type FactItem = {
  /** "S2.p4", "S2.t1" */
  id: string;
  sourceId: string;
  heading: string | null;
  /** "S2.p4: The market reached USD 4.2 billion [S2:n7] in 2025 …" */
  text: string;
  /** The figure refs in it. */
  refs: string[];
  /** Plain words (for matching against the answer). */
  plain: string;
};

export type FactFigure = {
  key: string;
  sourceId: string;
  itemId: string;
  written: string;
  value: number;
  /** The record's unit ("%", "$", "₹", "pp", "x", an ISO code, or null) and scale (1 when none). */
  unit: string | null;
  scale: number;
  sentence: string;
  /** The period the source gives it ("2024", "FY25"), or null. */
  period: string | null;
  /**
   * For a figure the source gives no period: the years its paragraph's lead sentence and the nearest sentence before it
   * state ("The UK installed a record number of heat pumps in 2025. … 125,000 …"). One year is its period (above);
   * with two, a declared period naming either is accepted.
   */
  leadYears: string[];
  /**
   * The citation marks ([1], [2]) its sentence, or else its paragraph or table, carries (citesNear). Always empty for a
   * primary source: it names itself.
   */
  cites: number[];
  /** What it is, in the source's words: its sentence, or its table row and column ("China · 2023"). */
  context: string;
};

export type Facts = {
  /** The kit's figure reader (FactsInput.figureReader): what the answer is read with when it is checked against them. */
  figureReader?: 2;
  /** Facts the model declared for figures and code verified against the source, by ref: they hold for the whole set. */
  declared: Map<string, DeclaredFact>;
  /** Every verdict on a declared fact, for the job's trace (deduplicated). */
  factLog: Map<string, FactVerdict>;
  title: string;
  /**
   * The simpledoc the material was read from, by its title, when it is not the slides' own (a deck's facts carry the
   * deck's title in `title`): what a figure no citation names is traced to (simpleslides/assemble.ts documentSource).
   */
  docTitle?: string;
  question: string | null;
  answer: string | null;
  sources: FactSource[];
  items: FactItem[];
  book: NumberBook;
  figures: Map<string, FactFigure>;
  /** Source id → its publisher, for the slide's source line. */
  publisher: Map<string, string>;
  /** Citation mark → who it names (the report's Sources). */
  citations: Map<number, string>;
  /**
   * Citation mark → its page's host ("ehpa.org"), when its URL is known: what a simpleslides source line names when the
   * citation's title is only a file slug (simpleslides/assemble.ts sourceName). Display only.
   */
  citationHosts?: Map<number, string>;
  /** Citation mark → its URL, when known: what tells two sources apart when the cover counts them. Display only. */
  citationUrls?: Map<number, string>;
  /** Citation mark → its published date ("2025-03-12" or "2025"), when its citation carries one. Display only. */
  citationDates?: Map<number, string>;
  /** The look the slides are checked and drawn in (theme.ts lookOf); absent: classic. Set by readFacts from the plan's. */
  look?: string;
  /**
   * Lab template-reader only: the template's palette (SlidePlan.labPalette), laid onto the look's theme for every check
   * and drawing (theme.ts paletteOf). Absent on every normal deck.
   */
  labPalette?: DesignPalette;
};

/** One figure as the facts show it: its span in the text, as written, and the record it is. */
export type FigureSpan = { start: number; end: number; written: string; record: Figure };

/**
 * The figures of a text as spans, from its records (the shared reader; tables read in their column's unit). A range
 * stays one figure ("10–15%", its value the low end), a table cell under a "%" header carries the %, so the slide
 * shows the figure with its unit. `records` are the text's own, or read here.
 */
export function figureSpans(
  text: string,
  records?: readonly Figure[],
  /** The kit's figure reader (FactsInput.figureReader). */
  reader?: 2
): FigureSpan[] {
  const list = [
    ...(records ??
      extractFigures(text, {
        sourceId: "f",
        how: "read",
        ...(reader === 2 ? { brackets: true } : {}),
      }).figures),
  ]
    .filter((f) => f.how !== "calculate")
    .sort((a, z) => a.at - z.at);
  const out: FigureSpan[] = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i]!;
    if (out.length && out[out.length - 1]!.start === f.at) continue;
    let end = f.end;
    const next = list[i + 1];
    if (f.range && next?.range && next.at > f.at && next.at - f.end <= 8) {
      end = next.end;
      i++;
    }
    let written = text.slice(f.at, end).trim();
    if (!written) continue;
    if (f.unit === "%" && !/%|per ?cent/i.test(written)) written = `${written}%`;
    out.push({ start: f.at, end, written, record: f });
  }
  return out;
}

/**
 * Words after a sentence's opening marks that lead into its claim: a verb-like word ("NHS England [4] reports …"), never
 * a conjunction or a preposition, which carry on the clause the marks close ("… after the merger [9] in 2023; …").
 */
const OPENER_VERB =
  /^ +(?!(?:and|but|or|nor|so|which|while|whereas|that|yet|then|though|although|as|because|since|when|where|in|on|at|with|without|after|before|from|for|to|by|of|during|until|over|under|into|through|across|per|via|amid|among|against|between|within|despite|whilst|including|following|alongside|once|than|plus|like|unlike|compared(?=\s+(?:with|to)\b)|versus|vs|towards?|around|about|beyond|above|below|throughout|upon|except|besides?|instead|rather|together)\b)[a-z]/;

/**
 * The citation marks behind a figure: in its sentence (in a table, its cell), the first marks after it, else the
 * sentence's (fix-walk-1205: "EUR 41 billion [2], and … 170,000 jobs [3]" cites [2] for the first figure and [3] for
 * the second, never both on each; marks side by side, "[2][3]", or joined by a short conjunction, "IEA [1] and BNEF
 * [2]", are one group; a sentence-opening attribution, "According to [4], …", stays with every figure of the
 * sentence, with the marks after it); in a table, else its row's (G1, 18 Nov:
 * the cells of its row that hold citation marks and no figure, a "Source" column's, as the shared table reader sources a
 * value cell, report-numbers/tables.ts); else its table's header and rows, else a "Source: … [2]" line right under it,
 * else what the material gate counts for it (guards.ts tableSpans: the paragraph directly above it, a line of
 * citations right after it); outside a table, its paragraph's. A table that a heading, a list, another table or a second
 * paragraph separates from a cited sentence is not cited by that sentence, here as at the gate. Empty when the text
 * cites nothing near it, and empty only then: the row narrows what a figure cites, never empties it. `tables` and `rows`
 * are the text's tables, each read once per text. `sure`: the marks are the figure's own (the first marks after it, or
 * its table row's); a sentence's, a table's or a paragraph's marks are only near it (carryCites may name better ones).
 */
function citesNear(
  text: string,
  start: number,
  end: number,
  tables: () => ReturnType<typeof tableSpans>,
  rows: () => readonly ParsedTable[],
  /** Where the text's other figures start: a mark after one of them is not this figure's alone. */
  starts: readonly number[]
): { cites: number[]; sure: boolean } {
  // Its sentence, never past a table cell's border (G1): the next cell's mark is its own figure's, or its row's (rowCites).
  // A mark cites what comes before it, so the first marks after the figure are its own ("890 GW [3]"), when only plain
  // words stand between (" in 2020 "). With another figure or a clause break between, which claim the mark closes is
  // not certain ("890 GW, while BNEF [2]"), and the figure keeps every mark of its sentence.
  const at = sentenceAt(text, start, end);
  const after = marksAfter(text.slice(end, at.to));
  const between = text.slice(end, end + after.gap);
  if (
    after.numbers.length &&
    !/[,;:()—–]|\s-\s/.test(between) &&
    !starts.some((s) => s > start && s < end + after.gap)
  ) {
    // A sentence that opens on its source ("According to [4], …", "Per IEA [1], …": marks before any figure, closed by
    // a clause break) says where all of it comes from: every figure of it keeps those marks too.
    const head = text.slice(at.from, start);
    const open = marksAfter(head);
    const opens =
      open.numbers.length &&
      /^\s*[,:—–]/.test(head.slice(open.end)) &&
      !starts.some((s) => s >= at.from && s < at.from + open.end);
    return {
      cites: opens ? [...new Set([...open.numbers, ...after.numbers])] : after.numbers,
      sure: true,
    };
  }
  const sentence = citeNumbersIn(text.slice(at.from, at.to));
  // A sentence that opens on its source says where its figures come from: its own. Its marks stand before any of its
  // figures and lead into its claim, after a comma or colon ("According to the board paper [4], the fall was …") or
  // straight into a verb ("NHS England [4] reports …"). Any other mark (an operand's "62.1% [3]", one closing a clause:
  // "after the merger [9]; that is …", "[9] and …", "[9] — a …", "[9] in 2023 …") is only near it. Only carryCites reads `sure`, and
  // only on a kit made with workedCites, so an older deck draws as before.
  if (sentence.length) {
    const head = text.slice(at.from, start);
    const open = marksAfter(head);
    const lead = head.slice(open.end);
    const opens =
      open.numbers.length > 0 &&
      !starts.some((s) => s >= at.from && s < at.from + open.end) &&
      (/^\s*[,:]/.test(lead) || OPENER_VERB.test(lead));
    return { cites: sentence, sure: opens };
  }
  const table = tables().find((t) => t.start <= start && end <= t.end);
  if (table) {
    // A figure in a table is its row's (17 Nov r3: "0.7" under a [1] row named [1] and [2], every mark in the table).
    const row = rowCites(text, start, end, rows());
    if (row.length) return { cites: row, sure: true };
    // The table's own header and rows, then a "Source: Statista [2]" line right under it, then what else the gate
    // counts for it (the paragraph directly above it, a line of citations right after it).
    const own = citeNumbersIn(text.slice(table.start, table.end));
    if (own.length) return { cites: own, sure: false };
    const next = text.slice(table.end).replace(/^\n+/, "").split("\n\n")[0] ?? "";
    if (/^\s*Sources?:/i.test(next)) return { cites: citeNumbersIn(next), sure: false };
    return { cites: table.cites, sure: false };
  }
  const from = text.lastIndexOf("\n\n", start) + 1;
  const to = text.indexOf("\n\n", end);
  return { cites: citeNumbersIn(text.slice(from, to < 0 ? text.length : to)), sure: false };
}

/**
 * The citation marks of the row a table figure sits in, as the shared table reader (report-numbers/tables.ts) reads the
 * table: the marks in the row's cells that hold no figure of their own (a "Source" column, a cell of marks only).
 * Another value cell's own mark is that figure's, never this one's. Empty when the figure is in no table row, or its
 * row names no source.
 */
function rowCites(
  text: string,
  start: number,
  end: number,
  tables: readonly ParsedTable[]
): number[] {
  const t = tables.find((x) => x.start <= start && end <= x.end);
  const row = t?.rows.find((r) => r.cells.some((c) => c.start <= start && end <= c.end));
  if (!t || !row) return [];
  const out: number[] = [];
  for (const c of row.cells) {
    if (c.start < 0 || (c.start <= start && end <= c.end)) continue;
    const raw = text.slice(c.start, c.end);
    const marks = citeNumbersIn(raw);
    if (!marks.length) continue;
    const source = t.columns[c.col]?.role === "source";
    if (source || !/\d/.test(raw.replace(CITE_MARKS, " ")))
      for (const n of marks) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * The first citation marks in `text` (what follows a figure in its sentence): their numbers, one mark or marks side by
 * side with only spaces, commas or semicolons between them ("[2][3]", "[2], [3]"), or joined by a short conjunction
 * with no figure between ("[1] and [2]", "IEA [1] and BNEF [2]": two sources for one claim), where the first starts
 * (`gap`) and where the last ends (`end`). No numbers when it has none.
 */
function marksAfter(text: string): { numbers: number[]; gap: number; end: number } {
  const numbers: number[] = [];
  let gap = 0;
  let last = -1;
  for (const m of text.matchAll(CITE_MARKS)) {
    if (last < 0) gap = m.index;
    else if (!JOINED.test(text.slice(last, m.index))) break;
    for (const n of m[1]!.split(",").map((x) => Number(x.trim())))
      if (!numbers.includes(n)) numbers.push(n);
    last = m.index + m[0].length;
  }
  return { numbers, gap, end: Math.max(last, 0) };
}

/**
 * What may stand between two marks of one group: spaces, commas or semicolons, or a conjunction and at most three
 * words of a source's name, with no digit (so no figure) and no clause break among them.
 */
const JOINED = /^[\s,;]*(?:(?:and|or|&)\s+(?:[^\s\d[\],;:.()—–]+\s+){0,3})?$/;

/** The sentence around [start, end) in `text`, as its bounds. */
function sentenceAt(text: string, start: number, end: number): { from: number; to: number } {
  // A window around the figure, not the whole text before it (sources read in full run to 200,000 characters).
  const base = Math.max(0, start - 1500);
  const before = text.slice(base, start);
  const from =
    base +
    Math.max(
      before.lastIndexOf(". ") + 1,
      before.lastIndexOf("\n") + 1,
      before.lastIndexOf("|") + 1
    );
  const after = text.slice(end, end + 1500);
  const stops = [after.search(/\.\s|\n|\|/), after.length].filter((n) => n >= 0);
  return { from, to: end + Math.min(...stops) };
}

function plainWords(s: string): string {
  return s
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[*_`#|>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const YEAR = /\b(?:19|20)\d{2}\b/g;
/** The years a sentence states (a link's address is not the sentence's words). */
const yearsIn = (text: string): string[] => [
  ...new Set(
    text
      .replace(/\]\([^)\s]*\)?/g, "]")
      .replace(/https?:\/\/\S*/g, " ")
      .match(YEAR) ?? []
  ),
];

/**
 * Figure → the years its paragraph's lead sentence, and the nearest sentence before its own that states one, give
 * ("The UK installed a record number of heat pumps in 2025. The government puts sales at 125,000 units": 2025). Only
 * paragraphs; a sentence's own years are the ledger's to read.
 */
function leadYearsOf(blocks: readonly WrittenBlock[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const b of blocks) {
    if (b.kind !== "paragraph") continue;
    const years = b.sentences.map((s) => yearsIn(s.text));
    b.sentences.forEach((s, i) => {
      if (!i || !s.numbers.length) return;
      let near: string[] = [];
      for (let j = i - 1; j >= 0 && !near.length; j--) near = years[j]!;
      const found = [...new Set([...years[0]!, ...near])];
      if (found.length) for (const x of s.numbers) out.set(x.number.fieldId, found);
    });
  }
  return out;
}

/** A heading line, as the written reader (parseWritten) reads one. */
const HEADING_LINE = /^#{1,6}\s/;
/** The id a heading's figure carries (`<source>.h<k>`, the k-th heading): no item has it. */
const HEADING_ID = /\.h\d+$/;

/**
 * Where a figure of Moe's own words (an answer, a part of one, a simpledoc part) stands on a heading: the heading's id,
 * which no item has, else null. A heading names its part, and Moe's research answer heads each part with the slide's
 * own title: read as material, the title's figures were stated by the title itself (every figure it repeats stated
 * twice, and one only the heading holds vouching for itself; thread a246d2e8, 14 Nov). So a heading's figure is no
 * item's: every scope read from the items (a row's own material, a slide's `from`, the figures in reach) leaves it out,
 * here, once, for the card, Start and the build alike. It stays a figure of the facts, under its own ref, so a deck
 * built before still prints it. Only Moe's own material (its empty `publisher`): a file's or a page's heading is that
 * source's own word, left as it was.
 */
function headingLines(src: FactSource): (at: number) => string | null {
  if (src.primary || src.publisher !== "") return () => null;
  const starts: number[] = [];
  let at = 0;
  for (const line of src.text.split("\n")) {
    if (HEADING_LINE.test(line)) starts.push(at);
    at += line.length + 1;
  }
  return (pos) => {
    if (!starts.length) return null;
    const lineStart = src.text.lastIndexOf("\n", pos - 1) + 1;
    const k = starts.indexOf(lineStart);
    return k < 0 ? null : `${src.id}.h${k + 1}`;
  };
}

/** A figure that stands on a heading of Moe's own words (headingLines): never what states a figure. */
export const inHeading = (f: FactFigure): boolean => HEADING_ID.test(f.itemId);

/** A source's figures as spans, in ref order: the session's own ledger when it read this very text, else read here. */
const spansOf = (src: FactSource, reader?: 2): FigureSpan[] =>
  figureSpans(src.text, storedRecords(src.figures, src.text), reader);

/**
 * A stored ledger's records when it describes this very text (same length), else undefined (the text is read again). A
 * ledger read before EXTRACTOR_VERSION 5 has its bare approximate table cells ("~3.3", "around 4.4" under "(mn b/d)")
 * re-read in their column's measure (repairedCellRecord): each record keeps its place, so a deck's refs (the k-th span)
 * still name the same figure, and an existing deck's charts are right on its next open or export. No model call.
 */
function storedRecords(
  ledger: SourceFigures | null | undefined,
  text: string
): readonly Figure[] | undefined {
  if (!ledger || ledger.chars !== text.length) return undefined;
  return ledger.extractor >= EXTRACTOR_VERSION
    ? ledger.figures
    : ledger.figures.map(repairedCellRecord);
}

/**
 * A source as readFacts reads it: its text without the figure check's notes, and its figures as spans in ref order
 * (the k-th span is `<id>:n<k>`). What a copy's kit is cut from (simpleslides/share-kit.ts).
 */
export function sourceSpans(
  raw: FactSource,
  /** The kit's figure reader (FactsInput.figureReader). */
  reader?: 2
): { text: string; spans: FigureSpan[] } {
  const src = { ...raw, text: noNotes(raw.text, { n: 0 }) };
  return { text: src.text, spans: spansOf(src, reader) };
}

/** Reads one fact source: its numbers (refs `<id>:n<k>`) and its paragraphs and tables. */
function readSource(
  src: FactSource,
  reader?: 2,
  /** FactsInput.workedCites. */
  worked = false
): {
  numbers: (EngineNumberIn & WrittenNumber)[];
  items: FactItem[];
  figures: FactFigure[];
} {
  // The session's own ledger when it read this very text; else the text is read here, once.
  const spans = spansOf(src, reader);
  const numbers: (EngineNumberIn & WrittenNumber)[] = [];
  const records = new Map<string, Figure>();
  spans.forEach((s, i) => {
    const f = s.record;
    const fieldId = `${src.id}:n${i + 1}`;
    records.set(fieldId, f);
    numbers.push({
      fieldId,
      value: f.value,
      written: s.written,
      sentence: f.sentence,
      verdict: "confirmed",
      start: s.start,
      end: s.end,
      ...(f.period ? { period: f.period.label } : {}),
      // A table cell's column measure ("2024 (US$ bn)"), so it is drawn as its record reads it.
      ...(f.cell && f.measure ? { stated: f.measure } : {}),
    });
  });
  const blocks: WrittenBlock[] = writtenInChunks(src.text, numbers);
  const items: FactItem[] = [];
  const itemOf = new Map<string, string>();
  let heading: string | null = null;
  let p = 0;
  let t = 0;
  for (const b of blocks) {
    if (b.kind === "heading") {
      heading = b.text;
      continue;
    }
    if (b.kind === "paragraph") {
      const id = `${src.id}.p${++p}`;
      const refs: string[] = [];
      const text = b.sentences
        .map((s) => {
          let out = s.text;
          for (const x of [...s.numbers].sort((a, z) => z.end - a.end)) {
            out = `${out.slice(0, x.end)} [${x.number.fieldId}]${out.slice(x.end)}`;
            refs.push(x.number.fieldId);
          }
          return out;
        })
        .join(" ");
      for (const r of refs) itemOf.set(r, id);
      items.push({
        id,
        sourceId: src.id,
        heading,
        text: `${id}: ${text}`,
        refs: [...new Set(refs)].reverse(),
        plain: plainWords(b.sentences.map((s) => s.text).join(" ")),
      });
    } else {
      const id = `${src.id}.t${++t}`;
      const refs: string[] = [];
      const rows = [
        `| ${b.header.join(" | ")} |`,
        ...b.rows.map(
          (r) =>
            `| ${r
              .map((c) => {
                let out = c.text.replace(/\|/g, "/");
                for (const n of c.numbers) {
                  refs.push(n.fieldId);
                  const at = out.indexOf(n.written);
                  out =
                    at >= 0
                      ? `${out.slice(0, at + n.written.length)} [${n.fieldId}]${out.slice(at + n.written.length)}`
                      : `${out} [${n.fieldId}]`;
                }
                return out;
              })
              .join(" | ")} |`
        ),
      ];
      for (const r of refs) itemOf.set(r, id);
      items.push({
        id,
        sourceId: src.id,
        heading,
        text: `${id}: a table.\n${rows.join("\n")}`,
        refs: [...new Set(refs)],
        plain: plainWords(
          [b.header.join(" "), ...b.rows.map((r) => r.map((c) => c.text).join(" "))].join(" ")
        ),
      });
    }
  }
  // A record with no period of its own takes the year its paragraph's lead sentence (or the sentence before it) states.
  const leadYears = leadYearsOf(blocks);
  for (const [key, years] of leadYears) {
    const n = numbers.find((x) => x.fieldId === key);
    if (n && !n.period && years.length === 1) n.period = years[0];
  }
  // The text's tables as the material gate reads them, once, for the figures in a table (citesNear).
  let read: ReturnType<typeof tableSpans> | null = null;
  const tables = () => (read ??= tableSpans(src.text, citeNumbersIn));
  let parsed: ParsedTable[] | null = null;
  const rows = () => (parsed ??= parseTables(src.text));
  const headingOf = headingLines(src);
  const starts = numbers.map((n) => n.start);
  /** Figures whose marks were only near them (citesNear `sure` false). */
  const near = new Set<string>();
  const figures = numbers.map((n) => ({
    key: n.fieldId,
    sourceId: src.id,
    itemId: itemOf.get(n.fieldId) ?? headingOf(n.start) ?? `${src.id}.p1`,
    written: n.written,
    value: n.value,
    unit: records.get(n.fieldId)?.unit ?? null,
    scale: records.get(n.fieldId)?.scale ?? 1,
    sentence: n.sentence ?? "",
    period: n.period ?? null,
    leadYears: records.get(n.fieldId)?.period ? [] : (leadYears.get(n.fieldId) ?? []),
    context: n.sentence ?? "",
    // A primary source names itself (its publisher): marks in its own text are not this deck's citations.
    cites: src.primary
      ? []
      : marksOf(n.fieldId, citesNear(src.text, n.start, n.end, tables, rows, starts)),
  }));
  function marksOf(key: string, got: { cites: number[]; sure: boolean }): number[] {
    if (worked && !got.sure && got.cites.length) near.add(key);
    return got.cites;
  }
  if (!src.primary)
    carryCites(
      figures,
      records,
      near,
      items.filter((it) => it.refs.length).map((it) => it.id)
    );
  return { numbers, items, figures };
}

/** Whether a figure's sentence calls it points right after it ("31.05 percentage-point fall", "4.1 pp", "3 points"). */
function pointsAfter(f: Pick<FactFigure, "sentence" | "written">): boolean {
  const at = f.sentence.indexOf(f.written);
  return (
    at >= 0 &&
    /^[\s*_-]*(?:percentage[\s-]?points?|pp|points?)\b/i.test(
      f.sentence.slice(at + f.written.length)
    )
  );
}

/**
 * fix-walk-1207 E1: a figure of Moe's own material with no citation of its own carries its original sources forward,
 * where code can show what it is: (1) a restatement, the same value and unit as a figure of the same text that cites
 * one; else (2) a worked-out figure, by the rule the material gate keeps it by (derived.ts arithmeticFrom, which code
 * recomputes), from two figures of its own sentence that cite one: their citations together. Neither: it stays the
 * material's own (assemble.ts documentSource), as an analyst's rate or a figure nothing backs is. Code guesses nothing.
 */
function carryCites(
  figures: FactFigure[],
  records: ReadonlyMap<string, Figure>,
  /** Figures whose marks were only near them (citesNear `sure` false). */
  near: ReadonlySet<string> = new Set(),
  /** The text's items that hold figures, in order: a figure's own and the one before it are where its operands stand. */
  order: readonly string[] = []
): void {
  const cited = () => figures.filter((f) => f.cites.length);
  if (!cited().length) return;
  const ids = (fs: readonly FactFigure[]) =>
    [...new Set(fs.flatMap((f) => f.cites))].sort((a, z) => a - z);
  // 10 Dec (Nottingham, fact-library; a kit made from now on, FactsInput.workedCites): a percentage-point figure whose
  // marks were only near it ("That is a 31.05 percentage-point deterioration, but the comparison crosses a change in
  // service coverage [9]": [9] closes the clause after the comma) and that is the difference of two per cents with marks
  // of their own, in its own paragraph or table or the nearest one before it that holds figures (the table of 93.15 [8]
  // and 62.1 [3] above it, past a line of marks), cites what they cite. A points difference only: a share or a change
  // matches a rounded per cent by chance in any table of five values (arithmeticFrom), a points difference does not.
  // Otherwise it keeps its marks, as before.
  for (const f of figures) {
    const r = records.get(f.key);
    if (!near.has(f.key) || !r) continue;
    const at = order.indexOf(f.itemId);
    const reach = new Set([f.itemId, ...(at > 0 ? [order[at - 1]!] : [])]);
    const sure = figures.filter(
      (o) =>
        o !== f && o.cites.length && !near.has(o.key) && reach.has(o.itemId) && records.has(o.key)
    );
    const worked = arithmeticFrom(
      r,
      sure.map((o) => records.get(o.key)!),
      () => true
    );
    if (
      worked?.op === "difference" &&
      worked.a.unit === "%" &&
      worked.b.unit === "%" &&
      (r.unit === "pp" || pointsAfter(f))
    )
      f.cites = ids(sure.filter((o) => [worked.a, worked.b].includes(records.get(o.key)!)));
  }
  const same = (a: FactFigure, b: FactFigure) => {
    const x = records.get(a.key);
    const y = records.get(b.key);
    return x && y
      ? x.unit === y.unit && sameFigure(x, y) && sameFigure(y, x)
      : a.value === b.value && a.unit === b.unit && a.scale === b.scale;
  };
  // A restatement: in the cited figure's own paragraph or table, or (elsewhere in the source) as an operand of a figure
  // worked out in its own sentence ("fell from 93.15% to 62.1%, a fall of 31.05 percentage points"), and only when
  // every cited figure of that value carries the same citations. A lone figure of the same value elsewhere ("our own
  // estimate is also 12%") stays the material's own.
  const operand = (f: FactFigure): boolean => {
    const r = records.get(f.key);
    if (!r || !f.sentence) return false;
    const peers = figures.filter((o) => o !== f && o.sentence === f.sentence && records.has(o.key));
    return peers.some((g) => {
      const worked = arithmeticFrom(
        records.get(g.key)!,
        [r, ...peers.filter((o) => o !== g).map((o) => records.get(o.key)!)],
        () => true
      );
      return !!worked && (worked.a === r || worked.b === r);
    });
  };
  const restated = cited();
  for (const f of figures) {
    if (f.cites.length) continue;
    const match = restated.filter((o) => same(f, o));
    const near = match.filter((o) => o.itemId === f.itemId);
    const from = near.length ? near : operand(f) ? match : [];
    const key = (o: FactFigure) => ids([o]).join(",");
    if (from.length && from.every((o) => key(o) === key(from[0]!))) f.cites = ids(from);
  }
  for (const f of figures) {
    const r = records.get(f.key);
    if (f.cites.length || !r || !f.sentence) continue;
    const beside = cited().filter(
      (o) => o !== f && o.sentence === f.sentence && records.has(o.key)
    );
    const worked = arithmeticFrom(
      r,
      beside.map((o) => records.get(o.key)!),
      () => true
    );
    if (worked)
      f.cites = ids(beside.filter((o) => [worked.a, worked.b].includes(records.get(o.key)!)));
  }
}

/**
 * A web page's address, else undefined: only a web page has a host. A workspace file (document://<id>) has none, so its
 * id is never printed as a domain or a publisher (staging 21 Nov: a deck's Sources row showed a deck's id twice).
 */
const webUrl = (url: string | undefined): string | undefined =>
  url && /^https?:\/\//i.test(url.trim()) ? url : undefined;

/** A citation's date as a kit carries it: a year, or a day (yyyy-mm-dd). Anything else is not shown. */
export const SOURCE_DATE = /^(?:19|20)\d{2}(?:-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))?$/;

export function readFacts(
  input: FactsInput,
  look?: string | null,
  /** Lab template-reader only: the plan's template palette. */
  labPalette?: DesignPalette | null
): Facts {
  const items: FactItem[] = [];
  const figures = new Map<string, FactFigure>();
  const sections: { sectionId: string; numbers: EngineNumberIn[] }[] = [];
  const publisher = new Map<string, string>();
  // The figure check's notes never reach a slide, even from a file made before they were stripped where it is built.
  const none = { n: 0 };
  for (const raw of input.sources) {
    const src = { ...raw, text: noNotes(raw.text, none) };
    const read = readSource(src, input.figureReader, !!input.workedCites);
    items.push(...read.items);
    for (const f of read.figures) figures.set(f.key, f);
    sections.push({ sectionId: src.id, numbers: read.numbers });
    publisher.set(
      src.id,
      // The source's title, as a reader knows it ("Global EV Outlook 2025 – IEA"), never a bare domain.
      src.publisher ?? (src.title || publisherOf({ url: webUrl(src.url), title: src.title }))
    );
  }
  const citations = new Map<number, string>();
  const citationHosts = new Map<number, string>();
  const citationUrls = new Map<number, string>();
  const citationDates = new Map<number, string>();
  for (const c of input.citations ?? []) {
    citations.set(c.n, c.title || publisherOf({ url: webUrl(c.url), title: c.title }));
    const host = webUrl(c.url) ? publisherOf({ url: c.url }) : "";
    if (host) citationHosts.set(c.n, host);
    if (c.url) citationUrls.set(c.n, c.url);
    if (c.date && SOURCE_DATE.test(c.date)) citationDates.set(c.n, c.date);
  }
  return {
    ...(input.figureReader === 2 ? { figureReader: 2 as const } : {}),
    citations,
    citationHosts,
    citationUrls,
    ...(citationDates.size ? { citationDates } : {}),
    declared: new Map(),
    factLog: new Map(),
    title: input.title,
    ...(input.docTitle?.trim() ? { docTitle: input.docTitle.trim() } : {}),
    question: input.question?.trim() || null,
    answer: (input.answer ? noNotes(input.answer, none) : "").trim() || null,
    sources: input.sources,
    items,
    book: numberBook(sections),
    figures,
    publisher,
    ...(look ? { look } : {}),
    ...(labPalette ? { labPalette } : {}),
  };
}

/** The report as facts: one source per part ("R1", "R2", …), the report's own Sources named on each. */
export function factsFromBriefing(b: Briefing): FactsInput {
  const notes = { n: 0 };
  const sources = b.parts.map((p, i) => {
    // A figure the report marks as having no source goes with the smallest unit that carries it (a row, a sentence).
    const left = leaveOutUnsourced(withoutBlockIds(p.markdown));
    notes.n += left.left;
    return {
      id: `R${i + 1}`,
      title: p.where,
      text: noNotes(left.markdown, { n: 0 }),
      // A figure the report states without a citation has no source to name: no source line, never the simpledoc's
      // own title or "Source: 4 · Europe".
      publisher: "",
    };
  });
  return {
    title: b.title,
    ...(b.aim ? { question: b.aim } : {}),
    sources,
    // The parts' citation marks point at the report's Sources (IEA, Wikipedia …): a slide names them.
    citations: b.sources.map((s) => ({ n: s.n, title: s.title, url: s.url })),
    ...(notes.n ? { checkNotes: notes.n } : {}),
  };
}

/** docToMarkdown's block ids ("{#b12}" / "<!-- id -->") out, so a figure is read as the analyst wrote it. */
function withoutBlockIds(md: string): string {
  return (
    md
      // A chart block's id, in its fence's JSON ("cid":"1m0l1gbphh"): random letters and digits that read as a figure.
      .replace(/^([ \t]*```chart[^\n]*\n[ \t]*\{)"cid":"[^"]*",?/gm, "$1")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s*\{#[^}]+\}/g, "")
      .replace(/\s*\^[a-z0-9-]{6,}$/gim, "")
  );
}

/* ── What the answer says that no fact writes ──────────────────────── */

const sameValue = (a: number, b: number) => a === b || Math.abs(a - b) <= Math.abs(b) * 1e-6;

/** Figures written in the chat answer that no fact writes (same value): they never reach a slide. */
export function untracedInAnswer(facts: Facts): string[] {
  if (!facts.answer) return [];
  const values = [...facts.figures.values()].filter((f) => !inHeading(f)).map((f) => f.value);
  const out: string[] = [];
  for (const s of figureSpans(facts.answer, undefined, facts.figureReader)) {
    if (values.some((v) => sameValue(v, s.record.value))) continue;
    if (!out.includes(s.written)) out.push(s.written);
  }
  return out;
}

/* ── What a prompt sees ─────────────────────────────────────────────── */

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3)
  );

/**
 * The facts a planner reads, within a budget of characters: items with figures and items that share most words with
 * the answer first, each source keeping its order. Every source keeps its fair share of the budget first, so a long
 * source cannot push the others out of the plan. `focus` (a section's title and point) pulls what the section is
 * about to the front: a section is planned from its own facts. The fill calls see their own items in full.
 */
export function factsDigest(facts: Facts, budgetChars: number, focus = ""): FactItem[] {
  if (facts.items.reduce((n, i) => n + i.text.length, 0) <= budgetChars) return facts.items;
  const guide = words(`${facts.question ?? ""} ${facts.answer ?? ""} ${facts.title}`);
  const own = words(focus);
  const scored = facts.items.map((it, at) => {
    let shared = 0;
    let ownShared = 0;
    for (const w of words(`${it.heading ?? ""} ${it.plain}`)) {
      if (guide.has(w)) shared++;
      if (own.has(w)) ownShared++;
    }
    return { it, at, score: shared + ownShared * 4 + it.refs.length * 2 };
  });
  scored.sort((a, z) => z.score - a.score || a.at - z.at);
  const keep = new Set<number>();
  let used = 0;
  // Each source's fair share first (best-scored items of the source), then the rest by score.
  const sources = [...new Set(facts.items.map((i) => i.sourceId))];
  const share = budgetChars / Math.max(1, sources.length);
  for (const source of sources) {
    let taken = 0;
    for (const s of scored) {
      if (s.it.sourceId !== source) continue;
      if (taken + s.it.text.length > share || used + s.it.text.length > budgetChars) continue;
      keep.add(s.at);
      taken += s.it.text.length;
      used += s.it.text.length;
    }
  }
  for (const s of scored) {
    if (keep.has(s.at) || used + s.it.text.length > budgetChars) continue;
    keep.add(s.at);
    used += s.it.text.length;
  }
  return facts.items.filter((_, i) => keep.has(i));
}

/** Items under their headings, for a prompt. */
export function itemsBlock(items: readonly FactItem[], facts: Facts): string {
  const out: string[] = [];
  let source = "";
  let heading: string | null | undefined;
  for (const it of items) {
    if (it.sourceId !== source) {
      const src = facts.sources.find((s) => s.id === it.sourceId);
      out.push(`# ${it.sourceId}: ${src?.title ?? ""}${src?.url ? ` (${src.url})` : ""}`);
      source = it.sourceId;
      heading = undefined;
    }
    if (it.heading !== heading && it.heading) out.push(`## ${it.heading}`);
    heading = it.heading;
    out.push(it.text);
  }
  return out.join("\n");
}

/**
 * The chat answer as facts, from the file maker's material (file-maker/material.ts `gatherMaterial`: the answers as one
 * Markdown text, and every source they cite read again in full as `{ n, title, url, text }`), plus the analyst's
 * uploads as text. The answer is the storyline; the sources and uploads are the facts.
 */
export function factsFromChat(m: {
  title: string;
  question?: string;
  material: {
    answer: string | null;
    sources: {
      n: number;
      title: string;
      url?: string;
      text: string;
      figures?: SourceFigures | null;
    }[];
  };
  uploads?: { name: string; text: string }[];
}): FactsInput {
  // The answer and the report (an upload "report.md") can carry the figure check's notes: counted, never on a slide.
  const notes = { n: 0 };
  const answer = m.material.answer ? noNotes(m.material.answer, { n: 0 }) : null;
  const uploads = (m.uploads ?? []).map((u, i) => {
    const left = leaveOutUnsourced(u.text);
    notes.n += left.left;
    return { id: `F${i + 1}`, title: u.name, text: noNotes(left.markdown, { n: 0 }) };
  });
  return {
    title: m.title,
    ...(m.question ? { question: m.question } : {}),
    ...(answer ? { answer } : {}),
    sources: [
      ...m.material.sources.map((s) => ({
        id: `S${s.n}`,
        title: s.title,
        ...(s.url ? { url: s.url } : {}),
        text: s.text,
        ...(s.figures ? { figures: s.figures } : {}),
      })),
      ...uploads,
    ],
    ...(notes.n ? { checkNotes: notes.n } : {}),
  };
}

/**
 * A figure's value, by the shared reader: "600,000" reads as one number, "10–15%" as its low end, in the range's unit.
 */
export function readFigure(written: string): { kind: "number"; value: number } | { kind: "text" } {
  const f = readFigures(written, { every: true })[0];
  return f ? { kind: "number", value: f.value } : { kind: "text" };
}

/**
 * parseWritten over a source read in full, a chunk at a time (blank-line boundaries, about 4,000 characters each):
 * the same blocks, without its cost growing with the whole text for every figure (a 200,000-character page took
 * 7 seconds in one piece).
 */
function writtenInChunks(text: string, numbers: readonly WrittenNumber[]): WrittenBlock[] {
  if (text.length <= 8000) return parseWritten(text, numbers);
  const out: WrittenBlock[] = [];
  let from = 0;
  let k = 0;
  while (from < text.length) {
    let to = Math.min(text.length, from + 4000);
    if (to < text.length) {
      const cut = text.indexOf("\n\n", to);
      to = cut < 0 ? text.length : cut + 2;
    }
    const chunk = text.slice(from, to);
    const mine: WrittenNumber[] = [];
    while (k < numbers.length && numbers[k]!.start < to) {
      const n = numbers[k]!;
      if (n.start >= from) mine.push({ ...n, start: n.start - from, end: n.end - from });
      k++;
    }
    out.push(...parseWritten(chunk, mine));
    from = to;
  }
  return out;
}
