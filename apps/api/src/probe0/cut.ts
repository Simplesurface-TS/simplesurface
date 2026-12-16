// P4 cut (PROBE-0-BRIEF-2026-09-24.md §7 "P4. Cut, mark, bind", §12 step 5).
//
// Markdown pipe tables become one passage per data row (caption = the line above the table,
// header row(s), row label = the first cell). Everything else is split into sentences and
// grouped into windows of at most ~600 characters. The sentence splitter follows
// moe-next/cite.ts:152-168's regex and abbreviation-exclusion list exactly (decimals and
// "e.g./Inc./Dr." etc. do not end a sentence) but is written fresh -- that function is not
// exported and its citation-marker protection does not apply to a bare web page.
import type { Passage } from "./types.js";
import { fixOcrZeros } from "./numbers.js";

const SEPARATOR_ROW = /^\|?\s*:?-{2,}/;
// moe-next/cite.ts:158, minus the "(?:\s*\d+)*" group and the citation-marker lookaround: that
// group re-attaches a trailing marker digit set aside during marker-protection (":158"'s own
// comment), which a bare web page never has -- keeping it here would treat "42.1 Mt" as ending
// a sentence after the "." (matching the "1" as if it were a trailing marker digit).
const SENTENCE_BREAK = /[.!?]+["')\]]*\s+(?=[A-Z0-9""(*])/g;
// moe-next/cite.ts:160.
const ABBREVIATION_TAIL = /\b(?:e\.g|i\.e|vs|Rs|Inc|Ltd|Co|approx|No|Mr|Ms|Dr|St|U\.S)$/i;
const WINDOW_MAX_CHARS = 600;

function isTableLine(line: string): boolean {
  return line.trim().startsWith("|");
}

export function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

/** cite.ts:152-168's algorithm, without marker protection: split on sentence-ending
 *  punctuation followed by a capital/digit/quote/paren, skipping a match whose preceding text
 *  ends in a known abbreviation (so "Dr. Smith" and "3.5%. The" both hold). */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of text.matchAll(SENTENCE_BREAK)) {
    const before = text.slice(start, m.index!);
    if (ABBREVIATION_TAIL.test(before)) continue;
    const end = m.index! + m[0].length;
    out.push(text.slice(start, end).trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// A markdown heading line ("## 2023 could see a slow bounce back").
const HEADING_LINE = /^[ \t]*#{1,6}[ \t]+\S/;
const HEADING_LINES = /(?:^|\n)[ \t]*#{1,6}[ \t]+([^\n]*\S)/g;
/** Blank-line breaks count only after a short (title-like) or punctuated line: PDF text also
 *  breaks mid-sentence across a blank line at a page end ("...on Asian spot\n\nLNG prices"). */
const SHORT_LINE_CHARS = 100;
/** Fix 4a (CTPO 2026-09-25): list items. A bullet glyph starts an item wherever it stands, inline
 *  ("• a • b") or at a line start; a markdown or numbered marker starts one at a line start ("- ",
 *  "* ", "+ ", "– ", "1. ", "2) ", "a) "). A negative number ("-5%") is no marker: one needs a space. */
const BULLET = "•◦▪▫‣∙●○■□·";
const BULLET_GLYPH = new RegExp(`(?<=^|\\s)[${BULLET}](?=\\s)`, "gm");
const LIST_ITEM_LINE = new RegExp(
  `^[ \\t]*(?:[${BULLET}]|[-*+\\u2013\\u2014]|\\d{1,2}[.)]|[a-z]\\))[ \\t]+\\S`
);
/** A line that carries on the item above it: indented, or starting in lower case. */
const CONTINUATION_LINE = /^(?:[ \t]|\p{Ll})/u;

/** The span of the ONE sentence that contains `pos` inside a passage window (a window groups
 *  several sentences, §7 P4): sentencesOf()'s own breaks, plus a line break that ends or starts a
 *  heading, plus a blank line after a short or punctuated line, plus each list item (fix 4a). bind.ts
 *  binds a candidate within this span only -- the window as a whole is not one sentence (probe-0 run
 *  2026-09-24: "expected" in the NEXT sentence marked an actual value as a forecast; "In the year
 *  2000, ... under 100 million tonnes. By 2024, ..." bound 2024 to the year-2000 value; S5-p11's
 *  "+$120 in last 15 months" made every number of its bullet list part-year). */
export function sentenceSpanAt(text: string, pos: number): { start: number; end: number } {
  const cuts = new Set<number>([0, text.length]);
  let last = 0;
  for (const m of text.matchAll(SENTENCE_BREAK)) {
    if (ABBREVIATION_TAIL.test(text.slice(last, m.index!))) continue;
    last = m.index! + m[0].length;
    cuts.add(last);
  }
  for (const m of text.matchAll(/\n[ \t]*(?:\n[ \t]*)*/g)) {
    const lineStart = text.lastIndexOf("\n", m.index! - 1) + 1;
    const prevLine = text.slice(lineStart, m.index!).trim();
    const after = m.index! + m[0].length;
    const blank = (m[0].match(/\n/g) ?? []).length >= 2;
    const nextIsHeading = HEADING_LINE.test(
      text.slice(after, text.indexOf("\n", after) >= 0 ? text.indexOf("\n", after) : text.length)
    );
    if (
      HEADING_LINE.test(prevLine) ||
      nextIsHeading ||
      (blank && (/[.!?:;]$/.test(prevLine) || prevLine.length <= SHORT_LINE_CHARS))
    ) {
      cuts.add(after);
    }
  }
  // Fix 4a: each list item is its own sentence -- it starts at its marker, and a line-broken item
  // ends at its line break unless the next line carries it on.
  for (const m of text.matchAll(BULLET_GLYPH)) cuts.add(m.index!);
  let lineStart = 0;
  for (const line of text.split("\n")) {
    const next = lineStart + line.length + 1;
    if (LIST_ITEM_LINE.test(line)) {
      cuts.add(lineStart);
      if (next < text.length && !CONTINUATION_LINE.test(text.slice(next))) cuts.add(next);
    }
    lineStart = next;
  }
  const points = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i < points.length - 1; i++) {
    if (pos >= points[i]! && pos < points[i + 1]!)
      return { start: points[i]!, end: points[i + 1]! };
  }
  return { start: 0, end: text.length };
}

/** Every heading line in `text` with where it starts, "#" marks stripped. */
export function headingsIn(text: string): { at: number; text: string }[] {
  return [...text.matchAll(HEADING_LINES)].map((m) => ({
    at: m.index!,
    text: m[1]!.replace(/^#+\s*/, "").trim(),
  }));
}

/** Groups sentences into windows of at most ~600 characters (never splitting a sentence). */
export function windowSentences(sentences: string[], maxChars = WINDOW_MAX_CHARS): string[] {
  const windows: string[] = [];
  let buf = "";
  for (const s of sentences) {
    const candidate = buf ? `${buf} ${s}` : s;
    if (buf && candidate.length > maxChars) {
      windows.push(buf);
      buf = s;
    } else {
      buf = candidate;
    }
  }
  if (buf) windows.push(buf);
  return windows;
}

// A table that PDF extraction flattened onto one line (2026-09-25 section B: customs' "Exportations
// 2023/2022 2024/2023 2025/2024 2025 en Md€ Chimie -5,4% -3,3% -6,8% 48,3 ... Pharmacie -2,7% 1,3%
// 8,7% 41,0 ...", DREES' "Dépenses (en millions d'euros) Part (en %) Sécurité sociale 26 282 76,1
// État 168 0,5 ..."): a header, then at least FLAT_MIN_ROWS rows that are each a label and the same
// number (2 to 6) of values. Read as one sentence, every row's number carried every other row's
// label ("its sentence names a different product ('chimie')") and "34 540 100,0" read as one number.
const FLAT_MIN_ROWS = 3;
const FLAT_VALUE = String.raw`[-−–+]?\d{1,3}(?:[ \u00a0]\d{3})*(?:[.,]\d+)?(?:[ \u00a0]?%)?`;
const FLAT_LABEL = String.raw`\p{L}[^\d|]*?`;
/** A label and exactly n values, each its own group (so "34 540 100,0" backtracks to two values). */
const flatRow = (n: number) =>
  new RegExp(
    String.raw`(${FLAT_LABEL})` +
      String.raw`\s+(${FLAT_VALUE})`.repeat(n) +
      String.raw`(?=\s+\p{L}|\s*$)`,
    "gu"
  );

export type FlatTable = {
  header: string;
  headers: string[];
  rows: { label: string; values: string[]; at: number }[];
};

/** The rows of a table flattened onto one line, or null when the line is not one. */
export function parseFlatTable(line: string): FlatTable | null {
  if (line.length < 40 || line.includes("|")) return null;
  let best: { n: number; matches: RegExpMatchArray[] } | null = null;
  for (let n = 2; n <= 6; n++) {
    const matches: RegExpMatchArray[] = [];
    for (const m of line.matchAll(flatRow(n))) {
      const prev = matches[matches.length - 1];
      if (prev && line.slice(prev.index! + prev[0].length, m.index!).trim()) matches.length = 0; // rows must follow each other
      matches.push(m);
    }
    if (matches.length >= FLAT_MIN_ROWS && (!best || matches.length > best.matches.length))
      best = { n, matches };
  }
  if (!best) return null;
  const first = best.matches[0]!;
  // The first row's label also holds the header's last words when those have no digit ("... Part
  // (en %) Sécurité sociale", "... 2025 en Md€ Chimie"): it starts after the header's last ")" or unit sign.
  const lead = line.slice(0, first.index!) + first[1]!;
  const cut = Math.max(
    lead.lastIndexOf(")"),
    lead.lastIndexOf("€"),
    lead.lastIndexOf("%"),
    lead.lastIndexOf("$")
  );
  const header = (cut >= 0 ? lead.slice(0, cut + 1) : line.slice(0, first.index!)).trim();
  const rows = best.matches.map((m, i) => ({
    label: (i === 0 && cut >= 0 ? lead.slice(cut + 1) : m[1]!).trim(),
    values: m.slice(2, 2 + best!.n).map((v) => v!.trim()),
    at:
      i === 0 && cut >= 0
        ? cut + 1 + (lead.length - cut - 1 - lead.slice(cut + 1).trimStart().length)
        : m.index!,
  }));
  return { header, headers: flatHeaders(header, best.n), rows };
}

/** The label column plus one header per value column, when the header splits into them: at each
 *  token that starts with a digit ("2023/2022 ... 2025 en Md€"), or after each ")" ("Dépenses (en
 *  millions d'euros) Part (en %)"). [] when it does not split into exactly that many. */
function flatHeaders(header: string, n: number): string[] {
  const atDigits = header
    .split(/\s+(?=\d)/)
    .map((h) => h.trim())
    .filter(Boolean);
  const atParens = header
    .split(/(?<=\))\s+/)
    .map((h) => h.trim())
    .filter(Boolean);
  for (const parts of [atDigits, atParens]) {
    if (parts.length === n + 1) return parts;
    if (parts.length === n) return ["", ...parts];
  }
  return [];
}

type Block =
  | { kind: "prose"; text: string; startOffset: number }
  | {
      kind: "table";
      caption?: string;
      headers: string[];
      rows: { label: string; text: string; startOffset: number }[];
      tableIndex: number;
    };

function splitBlocks(pageText: string): Block[] {
  const lines = pageText.split("\n");
  // Prefix sums: lineStart[i] is where lines[i] begins in pageText. Simpler and less error-prone
  // than accumulating an offset by hand across two branches.
  const lineStart: number[] = [];
  {
    let acc = 0;
    for (const line of lines) {
      lineStart.push(acc);
      acc += line.length + 1; // +1 for the "\n" split() removed
    }
  }

  const blocks: Block[] = [];
  let proseBuf: string[] = [];
  let proseStart = 0;
  let tableIndex = 0;
  let lastNonBlankLine: string | null = null;

  const flushProse = () => {
    if (proseBuf.length) {
      blocks.push({ kind: "prose", text: proseBuf.join("\n"), startOffset: proseStart });
      proseBuf = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const isHeaderOfTable =
      isTableLine(line) && i + 1 < lines.length && SEPARATOR_ROW.test(lines[i + 1]!.trim());
    if (isHeaderOfTable) {
      flushProse();
      tableIndex++;
      const headers = splitCells(line);
      const caption =
        lastNonBlankLine && !isTableLine(lastNonBlankLine) ? lastNonBlankLine.trim() : undefined;
      const rows: { label: string; text: string; startOffset: number }[] = [];
      let j = i + 2; // skip header + separator
      for (; j < lines.length && isTableLine(lines[j]!); j++) {
        const cells = splitCells(lines[j]!);
        // The row label is the first cell with text: a scanned table often leads with an empty
        // cell ("| | 2019 | | 19 142 | ..."), and an empty label left the row with no year.
        rows.push({
          label: cells.find((c) => c) ?? "",
          text: lines[j]!.trim(),
          startOffset: lineStart[j]!,
        });
      }
      blocks.push({ kind: "table", caption, headers, rows, tableIndex });
      i = j - 1; // the outer loop's i++ moves past the last consumed row
      lastNonBlankLine = null;
      continue;
    }

    const flat = parseFlatTable(line.trim());
    if (flat) {
      flushProse();
      tableIndex++;
      const caption = lastNonBlankLine?.trim();
      const offset = lineStart[i]! + line.indexOf(line.trim());
      const rows = flat.rows.map((r) => ({
        label: r.label,
        text: `| ${[r.label, ...r.values].join(" | ")} |`,
        startOffset: offset + r.at,
      }));
      blocks.push({
        kind: "table",
        ...(caption ? { caption } : {}),
        headers: flat.headers,
        rows,
        tableIndex,
      });
      lastNonBlankLine = null;
      continue;
    }

    if (proseBuf.length === 0) proseStart = lineStart[i]!;
    proseBuf.push(line);
    if (line.trim()) lastNonBlankLine = line;
  }
  flushProse();
  return blocks;
}

/** Cuts one page's text into Passages, numbered S<n>-p1, p2, ... in reading order. */
export function cutPage(sourceId: string, rawPageText: string): Passage[] {
  // OCR's letter-O zeros are read as 0 before anything else sees the text (same length).
  const pageText = fixOcrZeros(rawPageText);
  const blocks = splitBlocks(pageText);
  const passages: Passage[] = [];
  let p = 0;
  const nextId = () => `${sourceId}-p${++p}`;

  for (const block of blocks) {
    if (block.kind === "table") {
      for (const row of block.rows) {
        passages.push({
          id: nextId(),
          sourceId,
          kind: "table_row",
          text: row.text,
          start: row.startOffset,
          end: row.startOffset + row.text.length,
          locator: `table ${block.tableIndex}, row ${row.label}`,
          ...(block.caption ? { caption: block.caption } : {}),
          headers: block.headers,
          rowLabel: row.label,
        });
      }
    } else {
      const sentences = sentencesOf(block.text);
      const windows = windowSentences(sentences);
      let searchFrom = 0;
      for (const w of windows) {
        // Best-effort: windowSentences() rejoins sentences with a single space, which may not
        // match the source's original whitespace/newlines byte-for-byte. When it does not,
        // fall back to the running cursor -- these offsets are page-level metadata for later
        // display, not load-bearing for candidate binding (which uses passage-local offsets).
        const firstWord = w.split(" ")[0]!;
        const at = block.text.indexOf(firstWord, searchFrom);
        const start = at >= 0 ? block.startOffset + at : block.startOffset + searchFrom;
        searchFrom = Math.max(searchFrom, at >= 0 ? at + firstWord.length : searchFrom + w.length);
        passages.push({
          id: nextId(),
          sourceId,
          kind: "sentence",
          text: w,
          start,
          end: start + w.length,
          locator: `paragraph ${p}`,
        });
      }
    }
  }
  // R3 (CTPO 2026-09-25): a heading may supply a period (or region) when nothing closer does.
  const pageHeadings = headingsIn(pageText);
  for (const passage of passages) {
    const above = pageHeadings.filter((h) => h.at < passage.start);
    if (above.length) passage.heading = above[above.length - 1]!.text;
  }
  return passages;
}
