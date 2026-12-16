/**
 * A written section's markdown (the research loop's, event `section_written`)
 * cut into what the slides show: headings, paragraphs of sentences and
 * tables. Pure. Shared by the web (the plain slides, the design lab) and the
 * API (the design stage's input), so both number paragraphs and tables alike.
 *
 * The loop cites with markdown links at the end of each sentence that states
 * a figure: "… 19.1% growth ([EVreporter](https://…))." A citation is taken
 * out of the sentence's text and kept as its source; a link in running text
 * keeps its words. Every number the grader read (by its span in the
 * markdown) is mapped onto the sentence text it sits in, so the slide can
 * mark it in place.
 */

/** A number the section wrote, by its span in the markdown (the web's `WrittenNumber`). */
export interface WrittenNumber {
  fieldId: string;
  start: number;
  end: number;
  written: string;
}

export interface Cite {
  url: string;
  title: string;
}

/** A sentence as the slide prints it: its text without citations, its sources, its numbers. */
export interface WrittenSentence {
  text: string;
  cites: Cite[];
  /** Numbers in `text`, by position in `text`. */
  numbers: { start: number; end: number; number: WrittenNumber }[];
}

export type WrittenBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; sentences: WrittenSentence[] }
  | {
      kind: "table";
      /** Where the table starts in the markdown: the numbers module's table with the same start
       *  is this one (`ParsedTable.start`). */
      start: number;
      header: string[];
      /** One per body row: each cell's text, citations and numbers. */
      rows: { text: string; cites: Cite[]; numbers: WrittenNumber[] }[][];
    };

export type TableBlock = Extract<WrittenBlock, { kind: "table" }>;

/** "([Title](url))" or "([A](u), [B](v))" right before a sentence's end, and one bare link. */
const CITE_GROUP = /^\s*\(\s*(\[[^\]]*\]\([^)\s]+\)(?:\s*[,;]\s*\[[^\]]*\]\([^)\s]+\))*)\s*\)/;
const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const BARE_LINK = /^\[([^\]]*)\]\(([^)\s]+)\)/;

interface Plain {
  text: string;
  /** For each character of `text`, its offset in the markdown. */
  at: number[];
  /** Citations, each at the position in `text` it followed. */
  cites: { pos: number; cite: Cite }[];
}

/** The markdown between `start` and `end` as plain text, citations taken out. */
function plain(md: string, start: number, end: number): Plain {
  const out: Plain = { text: "", at: [], cites: [] };
  let i = start;
  while (i < end) {
    const rest = md.slice(i, end);
    const group = CITE_GROUP.exec(rest);
    if (group) {
      for (const m of group[1]!.matchAll(LINK))
        out.cites.push({ pos: out.text.length, cite: { title: m[1]!, url: m[2]! } });
      i += group[0].length;
      continue;
    }
    const link = BARE_LINK.exec(rest);
    if (link) {
      out.cites.push({ pos: out.text.length, cite: { title: link[1]!, url: link[2]! } });
      for (let k = 0; k < link[1]!.length; k++) {
        out.text += link[1]![k];
        out.at.push(i + 1 + k);
      }
      i += link[0].length;
      continue;
    }
    if (rest.startsWith("**") || rest.startsWith("__")) {
      i += 2;
      continue;
    }
    const ch = md[i]!;
    // Line breaks inside a paragraph read as spaces.
    out.text += ch === "\n" ? " " : ch;
    out.at.push(i);
    i += 1;
  }
  return out;
}

/** Numbers whose markdown span lies inside [start, end), placed on `p.text`. */
function placeNumbers(p: Plain, numbers: readonly WrittenNumber[], from = 0, to = p.text.length) {
  const out: WrittenSentence["numbers"] = [];
  for (const n of numbers) {
    const s = p.at.indexOf(n.start);
    const e = p.at.indexOf(n.end - 1);
    if (s < from || e < 0 || e >= to || s < 0) continue;
    out.push({ start: s - from, end: e + 1 - from, number: n });
  }
  return out;
}

/** Sentence ends: . ! or ? followed by a space and a capital, digit, quote or bracket. */
/** A period that closes an initialism ("U.S.", "I.V.", "e.g.") or a short title or company word
 *  ("Inc.", "vs.") never ends a sentence (A4, walk finding 4: "…Beauty Nutrition: U.S." was cut
 *  off as a sentence of its own, and the slide showed half a sentence). Joining two sentences is
 *  the safe error; cutting one never is. */
const INITIALISM = /(?:^|[\s("“'])(?:\p{L}\.)+\p{L}$/u;
const ABBREVIATION =
  /(?:^|[\s("“'])(?:inc|ltd|co|corp|plc|llc|vs|mr|mrs|ms|dr|st|no|nos|approx|est|incl|fig|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/i;

function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const m of text.matchAll(/[.!?](?=\s+["“'([A-Z0-9₹$£€])/g)) {
    const before = text.slice(Math.max(0, m.index! - 12), m.index!);
    if (m[0] === "." && (INITIALISM.test(before) || ABBREVIATION.test(before))) continue;
    ends.push(m.index! + 1);
  }
  ends.push(text.length);
  return ends;
}

function sentencesOf(p: Plain, numbers: readonly WrittenNumber[]): WrittenSentence[] {
  const out: WrittenSentence[] = [];
  let from = 0;
  for (const end of sentenceEnds(p.text)) {
    const raw = p.text.slice(from, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text) {
      const s = from + lead;
      const e = s + text.length;
      out.push({
        text,
        // A citation belongs to the sentence it closes (it sits just before the sentence's end).
        cites: p.cites.filter((c) => c.pos > s && c.pos <= e).map((c) => c.cite),
        numbers: placeNumbers(p, numbers, s, e),
      });
    }
    from = end;
  }
  return out;
}

function splitRow(md: string, lineStart: number, line: string): { start: number; end: number }[] {
  const cells: { start: number; end: number }[] = [];
  let i = line.startsWith("|") ? 1 : 0;
  const stop = line.trimEnd().endsWith("|") ? line.trimEnd().length - 1 : line.length;
  while (i <= stop) {
    const bar = line.indexOf("|", i);
    const end = bar < 0 || bar > stop ? stop : bar;
    cells.push({ start: lineStart + i, end: lineStart + end });
    i = end + 1;
    if (bar < 0 || bar >= stop) break;
  }
  return cells;
}

/** The markdown as blocks, every number placed where the slide prints it. */
export function parseWritten(markdown: string, numbers: readonly WrittenNumber[]): WrittenBlock[] {
  const lines: { start: number; text: string }[] = [];
  let at = 0;
  for (const text of markdown.split("\n")) {
    lines.push({ start: at, text });
    at += text.length + 1;
  }
  const blocks: WrittenBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const { start, text } = lines[i]!;
    const heading = /^(#{1,6})\s+(.*)$/.exec(text);
    if (!text.trim()) {
      i += 1;
    } else if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() });
      i += 1;
    } else if (text.trimStart().startsWith("|")) {
      const tableLines: { start: number; text: string }[] = [];
      while (i < lines.length && lines[i]!.text.trimStart().startsWith("|"))
        tableLines.push(lines[i++]!);
      const isRule = (l: string) => /^\|?[\s:|-]+\|?$/.test(l.trim()) && l.includes("-");
      const [head, ...body] = tableLines.filter((l) => !isRule(l.text));
      if (!head) continue;
      const cellsOf = (l: { start: number; text: string }) =>
        splitRow(markdown, l.start, l.text).map((c) => {
          const p = plain(markdown, c.start, c.end);
          return {
            text: p.text.trim(),
            cites: p.cites.map((x) => x.cite),
            numbers: numbers.filter((n) => n.start >= c.start && n.end <= c.end),
          };
        });
      blocks.push({
        kind: "table",
        start: tableLines[0]!.start,
        header: cellsOf(head).map((c) => c.text),
        rows: body.map(cellsOf),
      });
    } else {
      // A paragraph: this line and the next ones up to a blank line, heading or table. A list item
      // ("- ", "1. ") starts a paragraph of its own.
      const item = /^\s*(?:[-*+]|\d+\.)\s+/.exec(text);
      const from = start + (item ? item[0].length : 0);
      let end = start + text.length;
      i += 1;
      while (
        i < lines.length &&
        lines[i]!.text.trim() &&
        !/^(#{1,6})\s/.test(lines[i]!.text) &&
        !lines[i]!.text.trimStart().startsWith("|") &&
        !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]!.text)
      ) {
        end = lines[i]!.start + lines[i]!.text.length;
        i += 1;
      }
      const p = plain(markdown, from, end);
      const sentences = sentencesOf(p, numbers);
      if (sentences.length) blocks.push({ kind: "paragraph", sentences });
    }
  }
  return blocks;
}
