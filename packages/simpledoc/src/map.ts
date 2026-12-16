/**
 * simple.docs — the document map: a compact, pure outline of a doc that
 * Moe plans updates against without reading the whole document.
 *
 * Sections are cut from the TOP-LEVEL blocks only: a section is a heading
 * plus the blocks after it up to the next heading of ANY level (its "own"
 * content). Its subtree (deeper headings that follow) is separate sections.
 * The managed "Sources" section is not a section: it is parsed into
 * `sources[]`.
 *
 * DOM-free and dependency-free beyond the id helpers, so the editor (cards
 * view) can run it on `editor.getJSON()` as well as the API on the stored
 * snapshot or live Y.Doc.
 */
import { NON_CONTENT_ATTRS } from "./ids.js";

export interface SourceEntry {
  /** The number citations use: `[n]`. */
  n: number;
  title: string;
  url: string;
}

export interface DocMapTable {
  tid: string | null;
  /** The short paragraph right before the table (≤ 160 chars), else null. */
  caption: string | null;
  /** First-row cell texts. */
  columns: string[];
  /** Rows after the first (header) row. */
  rowCount: number;
}

export interface DocMapChart {
  cid: string | null;
  tableId: string | null;
  title: string;
}

export interface DocMapFigure {
  /** As written: "$16.1B", "12%", "₹4,200 crore". */
  text: string;
  /** The sentence it is in, trimmed to ~140 chars around the figure. */
  sentence: string;
  /** Citation numbers in that sentence. */
  citations: number[];
}

export interface DocMapSection {
  /** Stable section id ("" only on a legacy heading no write has touched yet). */
  sid: string;
  /** "1", "1.2", … following heading depth; "" for the document title. */
  number: string;
  level: number;
  title: string;
  headline: string | null;
  /** Words in the section's own body (heading excluded). */
  words: number;
  /** Hash of the section's own content (heading + own body), ids excluded. */
  hash: string;
  tables: DocMapTable[];
  charts: DocMapChart[];
  citations: number[];
  figures: DocMapFigure[];
}

export interface DocMap {
  /** The document title: a lone level-1 heading at the top, else null. */
  title: string | null;
  /** Sections in document order; the title heading (when there is one) is first, number "". */
  sections: DocMapSection[];
  /** Entries of the managed Sources section(s), by number. */
  sources: SourceEntry[];
  /** Words before the first heading. */
  preambleWords: number;
}

/* ───────────────────────── JSON helpers ─────────────────────────── */

export type JNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

const TEXTBLOCKS = new Set(["paragraph", "heading", "codeBlock"]);

/** Plain text of a node; blocks are separated by "\n". */
export function textOf(node: JNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return " ";
  const kids = node.content;
  if (!kids || kids.length === 0) return "";
  if (TEXTBLOCKS.has(node.type)) {
    let s = "";
    for (const k of kids) s += textOf(k);
    return s;
  }
  const parts: string[] = [];
  for (const k of kids) {
    const t = textOf(k);
    if (t) parts.push(t);
  }
  return parts.join("\n");
}

const WORD_RE = /\S+/g;
const countWords = (s: string): number => s.match(WORD_RE)?.length ?? 0;

/* ─────────────────────────── layout ─────────────────────────────── */

const SOURCES_RE = /^\s*sources\s*:?\s*$/i;

/** True for a heading whose text is "Sources" — the managed sources section. */
export function isSourcesHeading(node: JNode): boolean {
  return node.type === "heading" && SOURCES_RE.test(textOf(node));
}

export interface SectionSpan {
  /** Index of the heading in the top-level block list. */
  start: number;
  /** One past the last OWN block (the next heading of any level, or the end). */
  ownEnd: number;
  /** One past the last block of its subtree (next heading of the same or higher level). */
  subtreeEnd: number;
  level: number;
  sid: string;
  isTitle: boolean;
  isSources: boolean;
}

export interface Layout {
  /** One past the last block before the first heading. */
  preambleEnd: number;
  sections: SectionSpan[];
}

/** Cut top-level blocks into section spans. */
export function layoutOf(blocks: readonly JNode[]): Layout {
  const heads: number[] = [];
  for (let i = 0; i < blocks.length; i++) if (blocks[i]!.type === "heading") heads.push(i);
  const levelAt = (i: number): number => Number(blocks[i]!.attrs?.level) || 1;
  const level1 = heads.filter((i) => levelAt(i) === 1);
  const firstContent = blocks.findIndex(
    (b) => !(b.type === "paragraph" && !(b.content && b.content.length))
  );
  const titleIdx =
    heads.length > 0 && heads[0] === firstContent && levelAt(heads[0]) === 1 && level1.length === 1
      ? heads[0]
      : -1;

  const sections: SectionSpan[] = heads.map((start, h) => {
    const level = levelAt(start);
    const ownEnd = h + 1 < heads.length ? heads[h + 1]! : blocks.length;
    let subtreeEnd = blocks.length;
    for (let k = h + 1; k < heads.length; k++) {
      if (levelAt(heads[k]!) <= level) {
        subtreeEnd = heads[k]!;
        break;
      }
    }
    const node = blocks[start]!;
    const sid = node.attrs?.sid;
    return {
      start,
      ownEnd,
      subtreeEnd: start === titleIdx ? ownEnd : subtreeEnd,
      level,
      sid: typeof sid === "string" ? sid : "",
      isTitle: start === titleIdx,
      isSources: isSourcesHeading(node),
    };
  });
  return { preambleEnd: heads.length ? heads[0]! : blocks.length, sections };
}

/* ─────────────────────────── hashing ────────────────────────────── */

/** cyrb53 over a string, as 14 hex chars. Fast, stable, not cryptographic. */
function cyrb53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (
    (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0").slice(2)
  );
}

function canonAttrs(attrs: Record<string, unknown> | undefined, out: string[]): void {
  if (!attrs) return;
  const keys = Object.keys(attrs).sort();
  for (const k of keys) {
    const v = attrs[k];
    if (v === null || v === undefined || NON_CONTENT_ATTRS.has(k)) continue;
    out.push("@", k, "=", typeof v === "object" ? JSON.stringify(v) : String(v));
  }
}

function canon(node: JNode, out: string[]): void {
  out.push("<", node.type);
  canonAttrs(node.attrs, out);
  if (node.marks) {
    for (const m of node.marks) {
      out.push("~", m.type);
      canonAttrs(m.attrs, out);
    }
  }
  if (node.text !== undefined) out.push("|", node.text);
  if (node.content) for (const c of node.content) canon(c, out);
  out.push(">");
}

/**
 * Hash of a run of blocks (a section's heading + own body). Ignores ids
 * and headlines and null attributes, so it is identical whether the
 * blocks came from the stored JSON, the live Y.Doc or the editor.
 */
export function blocksHash(blocks: readonly JNode[]): string {
  const out: string[] = [];
  for (const b of blocks) canon(b, out);
  return cyrb53(out.join(""));
}

/* ───────────────────────── citations + figures ───────────────────── */

/** A citation group as it reads in plain text: "[3]", "[1, 2]", "[4]†". */
const CITE_GROUP_RE = /\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\]/g;

function citationsIn(text: string, valid: (n: number) => boolean, into: number[]): void {
  CITE_GROUP_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CITE_GROUP_RE.exec(text))) {
    for (const part of m[1]!.split(",")) {
      const n = Number(part.trim());
      if (valid(n) && !into.includes(n)) into.push(n);
    }
  }
}

const SCALE = "(?:trillion|billion|million|thousand|crore|lakh|bn|mn|tn|[KMBT](?![a-z]))";
const NUM = "\\d[\\d,]*(?:\\.\\d+)?";
/** Money ("$16.1B", "₹4,200 crore", "USD 3 bn"), percentages ("12%", "4.5 pp"), and scaled numbers ("3.2 million"). */
const FIGURE_RE = new RegExp(
  [
    `(?:[$€£₹¥]|\\b(?:USD|EUR|GBP|INR|Rs\\.?|US\\$)\\s?)\\s?${NUM}(?:\\s?${SCALE})?`,
    `\\b${NUM}\\s?(?:%|percent\\b|pp\\b|bps\\b)`,
    `\\b${NUM}\\s?(?:trillion|billion|million|crore|lakh|bn|mn)\\b`,
  ].join("|"),
  "g"
);

/** Sentence boundaries: end punctuation (plus any citation groups after it) then space + a capital/digit/quote. */
const SENTENCE_END_RE = /[.!?](?:\s*\[\d{1,4}(?:\s*,\s*\d{1,4})*\]†?)*\s+(?=[A-Z0-9"“‘(])/g;

const FIGURE_SENTENCE_CHARS = 140;
const MAX_FIGURES_PER_SECTION = 40;

function sentencesOf(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = 0;
  SENTENCE_END_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_END_RE.exec(text))) {
    const end = m.index + m[0].length;
    out.push({ start, end });
    start = end;
  }
  if (start < text.length) out.push({ start, end: text.length });
  return out;
}

function trimAround(sentence: string, at: number, len: number): string {
  const s = sentence.replace(/\s+/g, " ").trim();
  if (s.length <= FIGURE_SENTENCE_CHARS) return s;
  const from = Math.max(0, Math.min(at - 50, s.length - FIGURE_SENTENCE_CHARS));
  const cut = s.slice(from, from + FIGURE_SENTENCE_CHARS);
  void len;
  return `${from > 0 ? "…" : ""}${cut.trim()}${from + FIGURE_SENTENCE_CHARS < s.length ? "…" : ""}`;
}

function figuresIn(text: string, valid: (n: number) => boolean, into: DocMapFigure[]): void {
  if (into.length >= MAX_FIGURES_PER_SECTION) return;
  FIGURE_RE.lastIndex = 0;
  if (!FIGURE_RE.test(text)) return;
  for (const { start, end } of sentencesOf(text)) {
    const sentence = text.slice(start, end);
    FIGURE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    let cites: number[] | null = null;
    while ((m = FIGURE_RE.exec(sentence))) {
      if (into.length >= MAX_FIGURES_PER_SECTION) return;
      if (!cites) {
        cites = [];
        citationsIn(sentence, valid, cites);
      }
      into.push({
        text: m[0].trim(),
        sentence: trimAround(sentence, m.index, m[0].length),
        citations: cites,
      });
    }
  }
}

/** Visit every textblock (paragraph, list item text, quote) except inside tables and code. */
function eachProseText(node: JNode, fn: (text: string) => void): void {
  if (node.type === "paragraph" || node.type === "heading") {
    fn(textOf(node));
    return;
  }
  if (node.type === "table" || node.type === "codeBlock" || node.type === "chart") return;
  for (const c of node.content ?? []) eachProseText(c, fn);
}

function eachTableText(node: JNode, fn: (text: string) => void): void {
  if (node.type === "table") {
    fn(textOf(node));
    return;
  }
  for (const c of node.content ?? []) eachTableText(c, fn);
}

/* ─────────────────────────── sources ────────────────────────────── */

const URL_RE = /https?:\/\/[^\s<>()\]]+/;

function firstLink(node: JNode): { text: string; href: string } | null {
  if (node.type === "text") {
    const link = node.marks?.find((m) => m.type === "link");
    const href = link?.attrs?.href;
    return typeof href === "string" && href ? { text: node.text ?? "", href } : null;
  }
  for (const c of node.content ?? []) {
    const hit = firstLink(c);
    if (hit) return hit;
  }
  return null;
}

/** "Title, 2024-01-02 — https://…" -> { title, url } (the shape moe-report's footnote writes). */
function entryOf(node: JNode): { title: string; url: string } | null {
  const text = textOf(node).replace(/\s+/g, " ").trim();
  if (!text) return null;
  const link = firstLink(node);
  const url = link?.href ?? URL_RE.exec(text)?.[0] ?? "";
  let title = link && link.text && link.text !== link.href ? link.text : "";
  if (!title) {
    title = text
      .replace(URL_RE, "")
      .replace(/\s+[—–-]\s*$/, "")
      .replace(/^\[\d+\]\s*/, "")
      .trim();
  }
  if (!url && !title) return null;
  return { title: title || url, url };
}

/** Entries of one Sources section's body blocks. Numbered lists use their start; "[n] …" / "n. …" paragraphs their number. */
export function parseSourcesBlocks(blocks: readonly JNode[]): SourceEntry[] {
  const out: SourceEntry[] = [];
  let next = 1;
  for (const b of blocks) {
    if (b.type === "orderedList" || b.type === "bulletList") {
      let n = b.type === "orderedList" ? Number(b.attrs?.start) || 1 : next;
      for (const item of b.content ?? []) {
        const e = entryOf(item);
        if (e) out.push({ n, ...e });
        n++;
      }
      next = n;
      continue;
    }
    if (b.type === "paragraph") {
      const text = textOf(b).trim();
      const m = /^(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s+/.exec(text);
      if (!m) continue;
      const e = entryOf(b);
      if (!e) continue;
      const n = Number(m[1] ?? m[2]);
      out.push({ n, ...e });
      next = n + 1;
    }
  }
  return out;
}

/**
 * Sources across every Sources section, by number. A duplicate number
 * (an old document with two appended Sources lists) keeps the first
 * entry; the later one gets the next free number.
 */
export function sourcesOf(
  blocks: readonly JNode[],
  layout: Layout = layoutOf(blocks)
): SourceEntry[] {
  const all: SourceEntry[] = [];
  for (const s of layout.sections) {
    if (!s.isSources) continue;
    all.push(...parseSourcesBlocks(blocks.slice(s.start + 1, s.subtreeEnd)));
  }
  const byN = new Map<number, SourceEntry>();
  const late: SourceEntry[] = [];
  for (const e of all) {
    const hit = byN.get(e.n);
    if (!hit) byN.set(e.n, e);
    else if (hit.url !== e.url || hit.title !== e.title) late.push(e);
  }
  let max = Math.max(0, ...byN.keys());
  for (const e of late) byN.set(++max, { ...e, n: max });
  return [...byN.values()].sort((a, b) => a.n - b.n);
}

/* ─────────────────────────── the map ────────────────────────────── */

function topBlocks(docJson: unknown): JNode[] {
  const c = (docJson as { content?: unknown } | null)?.content;
  return Array.isArray(c) ? (c as JNode[]) : [];
}

/** Section spans with the Sources section (and its subtree) dropped. */
function contentSpans(layout: Layout): SectionSpan[] {
  const out: SectionSpan[] = [];
  let skipUntil = -1;
  for (const s of layout.sections) {
    if (s.start < skipUntil) continue;
    if (s.isSources) {
      skipUntil = s.subtreeEnd;
      continue;
    }
    out.push(s);
  }
  return out;
}

/** The compact outline of a document (ProseMirror JSON). Pure. */
export function documentMap(docJson: unknown): DocMap {
  const blocks = topBlocks(docJson);
  const layout = layoutOf(blocks);
  const sources = sourcesOf(blocks, layout);
  const known = new Set(sources.map((s) => s.n));
  const valid = known.size ? (n: number) => known.has(n) : (n: number) => n >= 1 && n <= 999;

  let preambleWords = 0;
  for (let i = 0; i < layout.preambleEnd; i++) preambleWords += countWords(textOf(blocks[i]!));

  const sections: DocMapSection[] = [];
  const counters: number[] = [];
  const stack: number[] = [];
  let title: string | null = null;

  for (const span of contentSpans(layout)) {
    const head = blocks[span.start]!;
    const headText = textOf(head).replace(/\s+/g, " ").trim();
    let number = "";
    if (span.isTitle) {
      title = headText;
    } else {
      while (stack.length && stack[stack.length - 1]! >= span.level) stack.pop();
      stack.push(span.level);
      const depth = stack.length - 1;
      counters.length = depth + 1;
      counters[depth] = (counters[depth] ?? 0) + 1;
      for (let d = 0; d < depth; d++) counters[d] ??= 1;
      number = counters.slice(0, depth + 1).join(".");
    }

    const own = blocks.slice(span.start, span.ownEnd);
    let words = 0;
    const tables: DocMapTable[] = [];
    const charts: DocMapChart[] = [];
    const citations: number[] = [];
    const figures: DocMapFigure[] = [];
    citationsIn(headText, valid, citations);
    for (let i = span.start + 1; i < span.ownEnd; i++) {
      const b = blocks[i]!;
      if (b.type === "chart") {
        charts.push({
          cid: (b.attrs?.cid as string | null) ?? null,
          tableId: (b.attrs?.tableId as string | null) ?? null,
          title: String(b.attrs?.title ?? ""),
        });
        continue;
      }
      words += countWords(textOf(b));
      if (b.type === "table") {
        const rows = b.content ?? [];
        const prev = blocks[i - 1];
        const prevText = prev && prev.type === "paragraph" ? textOf(prev).trim() : "";
        tables.push({
          tid: (b.attrs?.tid as string | null) ?? null,
          caption: prevText && prevText.length <= 160 ? prevText : null,
          columns: (rows[0]?.content ?? []).map((c) => textOf(c).replace(/\s+/g, " ").trim()),
          rowCount: Math.max(0, rows.length - 1),
        });
      }
      eachProseText(b, (t) => {
        citationsIn(t, valid, citations);
        figuresIn(t, valid, figures);
      });
      eachTableText(b, (t) => citationsIn(t, valid, citations));
    }

    sections.push({
      sid: span.sid,
      number,
      level: span.level,
      title: headText,
      headline: typeof head.attrs?.headline === "string" ? head.attrs.headline : null,
      words,
      hash: blocksHash(own),
      tables,
      charts,
      citations,
      figures,
    });
  }

  return { title, sections, sources, preambleWords };
}

/** sid -> own-content hash for every section (title included, Sources excluded). */
export function sectionHashes(docJson: unknown): Record<string, string> {
  const blocks = topBlocks(docJson);
  const out: Record<string, string> = {};
  for (const span of contentSpans(layoutOf(blocks))) {
    if (span.sid) out[span.sid] = blocksHash(blocks.slice(span.start, span.ownEnd));
  }
  return out;
}
