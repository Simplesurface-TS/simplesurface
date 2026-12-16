// Free-form grader, step 1 (slice 1A): every number in a written section, with its sentence, its
// inline citation(s) and what the sentence says about it (scale, per cent, currency, unit, period).
//
// The section is the research loop's markdown (services/research-loop): prose with inline citations
// as markdown links -- GPT-Researcher's own style, "([in-text citation](url))" at the end of the
// sentence or paragraph -- or numbered "[n]" references into the sources list, plus markdown tables.
// A number with no citation in its own sentence takes the next cited sentence's citation in the
// same paragraph ("at the end of the sentence or paragraph"), then the previous one's; a table cell
// takes its row's, then the table's own.
//
// Numbers are found by probe0/numbers.ts (extractCandidates: years, quarter and fiscal-year codes
// are not figures) run over a MASKED copy of the markdown -- link text and URLs, headings, list
// markers and the references list blanked to spaces, same length, so every offset still holds.
// Sentences are cut by probe0/cut.ts sentenceSpanAt. Nothing here rewrites either.
import { sentenceSpanAt, splitCells } from "../probe0/cut.js";
import { EN_IN } from "../probe0/lang.js";
import { extractCandidates, type Qualifier } from "../probe0/numbers.js";
import { applyLabelHints, isDayOfMonth, periodNear, readQuantity } from "./quantity.js";

export type LoopSource = { url: string; title?: string; snippet?: string };

export type Citation = {
  url: string;
  title?: string;
  /** "sentence": in the number's own sentence (or table row); "paragraph": borrowed from another
   *  sentence of the same paragraph; "table": from the table as a whole. */
  from: "sentence" | "paragraph" | "table";
};

export type ExtractedNumber = {
  /** "n1", "n2", ... in reading order. */
  id: string;
  /** The figure as the section writes it, currency sign to scale word or % sign: "₹10,000 crore". */
  written: string;
  /** The numeral alone, as written: "10,000". */
  numeral: string;
  /** The numeral's value, signed (10000). */
  magnitude: number;
  /** With the scale word applied (1e11 for "10,000 crore"). */
  value: number;
  /** Decimal places written ("1.25" -> 2), for a rounding-aware re-read. */
  decimals: number;
  /** Span of `written` in the section markdown. */
  start: number;
  end: number;
  qualifier: Qualifier;
  /** "%", "pp", "bps", or a unit word ("units", "kWh"); undefined when the sentence gives none. */
  unit?: string;
  percent?: "%" | "pp" | "bps";
  currency?: string;
  scaleWord?: string;
  factor: number;
  /** The period nearest the number in its sentence ("FY2025", "2024", "Q3 2025"). */
  period?: string;
  /** The sentence (or table row) in plain words: links reduced to nothing, markdown marks kept. */
  sentence: string;
  /** The words the re-read matches the page against: the sentence, and for a table cell also the
   *  table's caption and header row (a row like "| FY2022 | 2,79,943 |" has no words of its own). */
  context: string;
  /** Its span in the section markdown. */
  sentenceStart: number;
  sentenceEnd: number;
  inTable: boolean;
  citations: Citation[];
};

type Link = { start: number; end: number; url: string; text: string };
type Ref = { start: number; end: number; urls: string[] };

/** Blanks [start, end) of `chars` to spaces, keeping newlines (so lines and offsets hold). */
function blank(chars: string[], start: number, end: number): void {
  for (let i = start; i < end && i < chars.length; i++) if (chars[i] !== "\n") chars[i] = " ";
}

/** Markdown links "[text](url)", URL parentheses balanced (Wikipedia's "Foo_(bar)"). */
function findLinks(md: string): Link[] {
  const out: Link[] = [];
  for (const m of md.matchAll(/!?\[([^\]\n]*)\]\(/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    for (; i < md.length && depth > 0; i++) {
      if (md[i] === "(") depth++;
      else if (md[i] === ")") depth--;
      else if (md[i] === "\n") break;
    }
    if (depth !== 0) continue;
    const url = md
      .slice(m.index! + m[0].length, i - 1)
      .trim()
      .replace(/^<|>$/g, "")
      .replace(/\s+"[^"]*"$/, "");
    if (/^https?:\/\//i.test(url)) out.push({ start: m.index!, end: i, url, text: m[1]! });
  }
  return out;
}

/** Numbered references "[3]", "[1, 4]", "[2-3]", "[^2]" -> the sources list (1-based). */
function findRefs(md: string, sources: readonly LoopSource[]): Ref[] {
  const out: Ref[] = [];
  for (const m of md.matchAll(/\[\^?(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\](?![(:])/g)) {
    const ns: number[] = [];
    for (const part of m[1]!.split(",")) {
      const [a, b] = part.split(/[–-]/).map((x) => Number(x.trim()));
      if (b === undefined) ns.push(a!);
      else for (let n = a!; n <= b && n - a! < 20; n++) ns.push(n);
    }
    const urls = ns.map((n) => sources[n - 1]?.url).filter((u): u is string => !!u);
    if (urls.length) out.push({ start: m.index!, end: m.index! + m[0].length, urls });
  }
  return out;
}

/** Moe's citation markers: passage or source ids, one or several ("[S3.2]", "[S3.2, S7]", "[C1]"). */
const ID = String.raw`[SFCI]\d+(?:\.\d+)?`;
const ID_MARKER = new RegExp(String.raw`\[\s*(${ID}(?:\s*[,;]\s*${ID})*)\s*\]`, "g");

/** A citation id's source: its URL (a page, or a pseudo-URL such as "calc:C1") and title; undefined when unknown. */
export type IdResolver = (id: string) => { url: string; title?: string } | undefined;

/** Passage-id markers -> the URLs of the sources their ids resolve to (unknown ids are left out). */
function findIdRefs(md: string, resolve: IdResolver): Ref[] {
  const out: Ref[] = [];
  for (const m of md.matchAll(ID_MARKER)) {
    const urls = [
      ...new Set(
        m[1]!
          .split(/[,;]/)
          .map((x) => resolve(x.trim())?.url)
          .filter((u): u is string => !!u)
      ),
    ];
    // An id that resolves to nothing is still blanked (it is never a number), with no URL.
    out.push({ start: m.index!, end: m.index! + m[0].length, urls });
  }
  return out;
}

const REFERENCES_HEADING =
  /^[ \t]*#{1,6}[ \t]+(?:\d+[.)]?\s*)?(?:references|sources|bibliography|works cited|citations)\b/im;

function maskMarkdown(md: string, links: Link[], refs: Ref[]): string {
  // One entry per UTF-16 code unit, so every offset below indexes the same character.
  const chars = md.split("");
  for (const l of links) blank(chars, l.start, l.end);
  for (const r of refs) blank(chars, r.start, r.end);
  for (const m of md.matchAll(/https?:\/\/[^\s)\]]+/g))
    blank(chars, m.index!, m.index! + m[0].length);
  for (const m of md.matchAll(/`[^`\n]*`|<[^>\n]+>/g))
    blank(chars, m.index!, m.index! + m[0].length);
  for (const m of md.matchAll(/^[ \t]*#{1,6}[ \t].*$/gm))
    blank(chars, m.index!, m.index! + m[0].length);
  for (const m of md.matchAll(/^([ \t]*(?:[-*+]|\d{1,2}[.)])[ \t]+)/gm))
    blank(chars, m.index!, m.index! + m[1]!.length);
  const refsAt = REFERENCES_HEADING.exec(md);
  if (refsAt) {
    const level = /#+/.exec(refsAt[0])![0].length;
    const after = refsAt.index + refsAt[0].length;
    const next = new RegExp(`^[ \\t]*#{1,${level}}[ \\t]`, "m").exec(md.slice(after));
    blank(chars, refsAt.index, next ? after + next.index : md.length);
  }
  return chars.join("");
}

type Block = {
  kind: "prose" | "table";
  start: number;
  end: number;
  /** Tables only: the header cells, and the line above the table. */
  headers?: string[];
  caption?: string;
  /** Tables only: each data row's span. */
  rows?: { start: number; end: number }[];
};

const TABLE_LINE = /^[ \t]*\|/;
const SEPARATOR = /^[ \t]*\|?[ \t]*:?-{2,}/;
const LIST_LINE = /^[ \t]*(?:[-*+]|\d{1,2}[.)])[ \t]+\S/;

/** Paragraphs, list items and tables, by line, over the ORIGINAL markdown (offsets shared with the
 *  masked copy). A list item is its own paragraph; a heading or blank line ends one. */
function blocksOf(md: string): Block[] {
  const lines = md.split("\n");
  const starts: number[] = [];
  let acc = 0;
  for (const l of lines) {
    starts.push(acc);
    acc += l.length + 1;
  }
  const blocks: Block[] = [];
  let prose: { start: number; end: number } | null = null;
  const flush = () => {
    if (prose) blocks.push({ kind: "prose", ...prose });
    prose = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineEnd = starts[i]! + line.length;
    if (TABLE_LINE.test(line) && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]!)) {
      flush();
      let above = i - 1;
      while (above >= 0 && !lines[above]!.trim()) above--;
      // A caption is a short line right above the table ("E2W sales (lakh units)"), not the
      // paragraph before it -- a paragraph's "%" would make every cell a per cent.
      const captionLine = above >= 0 ? lines[above]!.trim() : "";
      const caption =
        captionLine && !TABLE_LINE.test(captionLine) && captionLine.length <= 120
          ? captionLine
          : undefined;
      const rows: { start: number; end: number }[] = [];
      let j = i + 2;
      for (; j < lines.length && TABLE_LINE.test(lines[j]!); j++) {
        rows.push({ start: starts[j]!, end: starts[j]! + lines[j]!.length });
      }
      const last = rows.length ? rows[rows.length - 1]!.end : lineEnd;
      blocks.push({
        kind: "table",
        start: starts[i]!,
        end: last,
        headers: splitCells(line),
        ...(caption ? { caption } : {}),
        rows,
      });
      i = j - 1;
      continue;
    }
    if (!line.trim() || /^[ \t]*#{1,6}[ \t]/.test(line)) {
      flush();
      continue;
    }
    if (LIST_LINE.test(line)) flush();
    if (prose) prose.end = lineEnd;
    else prose = { start: starts[i]!, end: lineEnd };
  }
  flush();
  return blocks;
}

/** Sentence spans of one prose block (block-relative), cut by probe0's own sentenceSpanAt. */
function sentenceSpans(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let pos = 0; pos < text.length; ) {
    const s = sentenceSpanAt(text, pos);
    out.push(s);
    pos = Math.max(s.end, pos + 1);
  }
  return out;
}

/** A sentence in plain words: links and bare references dropped, whitespace folded. */
function plainText(md: string): string {
  return md
    .replace(/\(\s*(?:\[[^\]\n]*\]\([^)\n]*\)[\s,;]*)+\)/g, "")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "")
    .replace(/\[\^?\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]/g, "")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Letters glued before a numeral make it part of a name ("S1 Pro", "E2W"; "CY2024" is a year and
// already skipped) -- except a currency code ("Rs10", "INR500"). After it, an ordinal ("3rd") or a
// capitalised run that is not a scale or unit ("2W", "e-2Ws", "5G", "3D") marks a name. A
// lower-case run is read as a unit or scale ("$34.07b", "3.5bn", "40pc", "10kWh") and the number
// is KEPT: every skip here drops a number, so the skips stay few (the held-out run lost "$34.07b"
// to an allowlist of units that lacked "b").
const CURRENCY_TAIL = /(?:Rs\.?|INR|USD|US\$|EUR|GBP)$/;
const CAPITAL_UNITS = new Set([
  "B",
  "K",
  "L",
  "M",
  "T",
  "GW",
  "GWh",
  "MW",
  "MWh",
  "KW",
  "KWh",
  "TWh",
  "GB",
  "TB",
  "MB",
]);
function nameAfter(after: string): boolean {
  if (/^(?:st|nd|rd|th)(?![A-Za-z])/.test(after)) return true;
  const run = /^[A-Z][A-Za-z]*/.exec(after)?.[0];
  return run !== undefined && !CAPITAL_UNITS.has(run);
}
const LABEL_BEFORE =
  /\b(?:Table|Figure|Fig\.|Exhibit|Chart|Section|Phase|Tier|Level|Gen|Class|Schedule|Rule|Article|Step|Round|Part|No\.)\s$/i;

function isNameOrLabel(text: string, coreStart: number, coreEnd: number): boolean {
  const before = text.slice(Math.max(0, coreStart - 6), coreStart);
  if (/[A-Za-z]$/.test(before) && !CURRENCY_TAIL.test(before)) return true;
  const after = text.slice(coreEnd, coreEnd + 8);
  if (nameAfter(after)) return true;
  if (LABEL_BEFORE.test(text.slice(Math.max(0, coreStart - 14), coreStart))) return true;
  return isDayOfMonth(text, coreStart, coreEnd);
}

/** The numeral inside a numbers.ts candidate's raw ("more than 42.1" -> "42.1", "(12.3)" -> "12.3"). */
function numeralOf(raw: string): { at: number; text: string } {
  const first = raw.search(/\d/);
  let last = raw.length - 1;
  while (last > first && !/\d/.test(raw[last]!)) last--;
  return { at: first, text: raw.slice(first, last + 1) };
}

function decimalsOf(numeral: string): number {
  const i = numeral.lastIndexOf(".");
  return i < 0 ? 0 : numeral.length - i - 1;
}

/**
 * Every number in the section, in reading order. `sources` maps numbered references "[n]". `ids` (deep research)
 * also reads Moe's passage-id citations ("[S3.2]"), each resolved to its source's URL; without it the old engine's
 * markdown is read exactly as before.
 */
export function extractNumbers(
  md: string,
  sources: readonly LoopSource[] = [],
  opts: { ids?: IdResolver } = {}
): ExtractedNumber[] {
  const links = findLinks(md);
  const idRefs = opts.ids ? findIdRefs(md, opts.ids) : [];
  const refs = [...findRefs(md, sources), ...idRefs];
  const masked = maskMarkdown(md, links, refs);
  const titleOf = new Map(sources.map((s) => [s.url, s.title]));
  if (opts.ids)
    for (const r of idRefs)
      for (const m of md.slice(r.start, r.end).matchAll(new RegExp(ID, "g"))) {
        const hit = opts.ids(m[0]);
        if (hit?.title && !titleOf.has(hit.url)) titleOf.set(hit.url, hit.title);
      }
  const plain = opts.ids ? (t: string) => plainText(t.replace(ID_MARKER, "")) : plainText;
  const cite = (url: string, from: Citation["from"]): Citation => {
    const title = titleOf.get(url) ?? links.find((l) => l.url === url)?.text;
    return { url, ...(title ? { title } : {}), from };
  };
  const markers = [...links.map((l) => ({ start: l.start, urls: [l.url] })), ...refs];
  /** Citation URLs whose marker starts inside [start, end). */
  const urlsIn = (start: number, end: number): string[] => {
    const urls: string[] = [];
    for (const l of links) if (l.start >= start && l.start < end) urls.push(l.url);
    for (const r of refs) if (r.start >= start && r.start < end) urls.push(...r.urls);
    return [...new Set(urls)];
  };
  const out: ExtractedNumber[] = [];

  for (const block of blocksOf(md)) {
    const text = masked.slice(block.start, block.end);
    const candidates = extractCandidates(text, "dot-decimal", [EN_IN]);
    if (!candidates.length) continue;

    // Sentences (or table rows) of this block, each with its own citation URLs.
    type Unit = { start: number; end: number; urls: string[]; header?: number };
    const units: Unit[] = [];
    if (block.kind === "table") {
      for (const r of block.rows!) units.push({ ...r, urls: urlsIn(r.start, r.end) });
    } else {
      const spans = sentenceSpans(text).map((s) => ({
        start: block.start + s.start,
        end: block.start + s.end,
        urls: [] as string[],
      }));
      // A citation that opens a sentence ("... units. ([Mercom](url)) Next ...") closes the one
      // before it: GPT-Researcher puts the citation after the full stop.
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i]!;
        for (const m of markers) {
          if (m.start < s.start || m.start >= s.end) continue;
          const lead = masked.slice(s.start, m.start);
          const target = i > 0 && /^[\s(]*$/.test(lead) ? spans[i - 1]! : s;
          for (const url of m.urls) if (!target.urls.includes(url)) target.urls.push(url);
        }
      }
      units.push(...spans);
    }
    const tableUrls =
      block.kind === "table"
        ? [...urlsIn(block.start, block.end), ...urlsIn(block.end, nextParagraphEnd(md, block.end))]
        : [];

    const citationsFor = (u: number): Citation[] => {
      const own = units[u]!.urls;
      if (own.length) return own.map((url) => cite(url, "sentence"));
      if (block.kind === "table") return [...new Set(tableUrls)].map((url) => cite(url, "table"));
      for (let k = u + 1; k < units.length; k++)
        if (units[k]!.urls.length) return units[k]!.urls.map((url) => cite(url, "paragraph"));
      for (let k = u - 1; k >= 0; k--)
        if (units[k]!.urls.length) return units[k]!.urls.map((url) => cite(url, "paragraph"));
      return [];
    };

    for (const c of candidates) {
      const num = numeralOf(c.raw);
      const coreStart = c.start + num.at;
      const coreEnd = coreStart + num.text.length;
      if (isNameOrLabel(text, coreStart, coreEnd)) continue;
      const absStart = block.start + coreStart;
      const u = units.findIndex((x) => absStart >= x.start && absStart < x.end);
      if (u < 0) continue;
      const unit = units[u]!;
      const q = readQuantity(text, coreStart, coreEnd);
      const sentenceMasked = masked.slice(unit.start, unit.end);
      const localStart = absStart - unit.start;
      let period = periodNear(sentenceMasked, localStart, localStart + num.text.length);

      // A table cell with no scale, per cent or currency of its own takes its column header's,
      // then the caption's; its period is the column header's, then the row label's.
      if (block.kind === "table") {
        const cells = splitCells(md.slice(unit.start, unit.end));
        const col = cellIndexAt(md.slice(unit.start, unit.end), localStart);
        const header = block.headers?.[col];
        applyLabelHints(q, [header, cells[0], block.caption]);
        period =
          periodNear(header ?? "", 0, 0) ??
          periodNear(cells[0] ?? "", 0, 0) ??
          period ??
          periodNear(block.caption ?? "", 0, 0);
      }

      const signed = c.value; // numbers.ts: signed, no scale word applied
      out.push({
        id: `n${out.length + 1}`,
        written: md.slice(block.start + q.start, block.start + q.end),
        numeral: num.text,
        magnitude: signed,
        value: signed * q.factor,
        decimals: decimalsOf(num.text),
        start: block.start + q.start,
        end: block.start + q.end,
        qualifier: c.qualifier,
        ...(q.percent || q.unitWord ? { unit: q.percent ?? q.unitWord } : {}),
        ...(q.percent ? { percent: q.percent } : {}),
        ...(q.currency ? { currency: q.currency } : {}),
        ...(q.scaleWord ? { scaleWord: q.scaleWord } : {}),
        factor: q.factor,
        ...(period ? { period } : {}),
        sentence: plain(md.slice(unit.start, unit.end)),
        context:
          block.kind === "table"
            ? [
                block.caption,
                (block.headers ?? []).join(" "),
                plain(md.slice(unit.start, unit.end)),
              ]
                .filter(Boolean)
                .join(" ")
            : plain(md.slice(unit.start, unit.end)),
        sentenceStart: unit.start,
        sentenceEnd: unit.end,
        inTable: block.kind === "table",
        citations: citationsFor(u),
      });
    }
  }
  return out;
}

/** Which cell of a "| a | b | c |" row the offset falls in (0-based, leading pipe ignored). */
export function cellIndexAt(row: string, offset: number): number {
  const lead = row.search(/\S/);
  const body = row.slice(lead).startsWith("|") ? lead + 1 : lead;
  return Math.max(0, (row.slice(body, offset).match(/\|/g) ?? []).length);
}

/** End of the paragraph right after `from` (a table's "Source: ..." line), or `from` itself. */
function nextParagraphEnd(md: string, from: number): number {
  const rest = md.slice(from);
  const m = /^\s*\n([^\n]+)/.exec(rest);
  if (!m || TABLE_LINE.test(m[1]!) || /^[ \t]*#/.test(m[1]!)) return from;
  if (!/^\s*(?:\*|_)?(?:sources?|data)\b/i.test(m[1]!)) return from;
  return from + m[0].length;
}
