import { toPassages } from "./passages.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, type FileReading } from "./types.js";

// A simple.doc is stored as editor JSON, not bytes; the foundation turns it into markdown (docToMarkdown) first and
// hands that markdown here. docToMarkdown emits: # headings (levels 1-4), paragraphs, "- " / "1. " / "- [x] " lists,
// "> " quotes, ``` code fences, "---" rules, GFM pipe tables (first row is the header), ![alt](src) images, links
// ([text](url) or <url>) and <u> <mark> <sub> <sup> for marks markdown has no syntax for.
//
// The reader cuts the markdown into passages by section. Each passage is labelled by the nearest heading
// ("Section: Market size: ..."); text before the first heading has no label. A table keeps its header row in every
// passage that holds part of it. Noise is dropped (empty paragraphs, rules, HTML tags, image data); words, numbers and
// links are kept exactly as written. A ```chart fence (a chart block's settings as JSON) reads as "[chart: title]".
// Block ids ride in HTML comments (docToMarkdown { ids: true }) and are dropped with every other comment.

/** Longest heading text used in a label, so the label never eats the passage. */
const LABEL_MAX_CHARS = 100;
const EMPTY_HEADING_TEXT = "(nothing written under this heading)";

type Block = {
  /** Lines of one block: a paragraph or list run, a code block, or one table. */
  lines: string[];
  kind: "text" | "code" | "table";
  /** Table only: the header and divider rows, repeated in every part. */
  header?: string[];
};

type Section = { label: string | null; blocks: Block[] };

// ── cleaning ────────────────────────────────────────────────────────────────

const DATA_URL = /data:[\w/+.-]+;base64,[A-Za-z0-9+/=_-]+/g;
const IMAGE = /!\[((?:[^\]\\]|\\.)*)\]\((?:[^()\s]|\([^)]*\))*(?:\s+"(?:[^"\\]|\\.)*")?\s*\)/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
// Only tags simple.docs or pasted content can leave behind; `<https://…>` autolinks and a lone "<" are not matched.
const HTML_TAG =
  /<\/?(?:u|mark|sub|sup|span|div|p|br|b|i|em|strong|s|del|a|font|center|section|article|figure|figcaption|img|table|thead|tbody|tr|th|td|ul|ol|li|h[1-6])(?:\s[^<>]*)?\/?>/gi;
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
const ID_LIKE_ALT = /^[0-9a-f-]{20,}$/i;
const MD_ESCAPE = /\\([\\`*_{}[\]()#+\-.!~<>|])/g;

function cleanInline(line: string, keepPipeEscapes: boolean): string {
  let s = line.replace(DATA_URL, "[image]");
  s = s.replace(IMAGE, (_m, alt: string) => {
    const a = alt.replace(MD_ESCAPE, "$1").trim();
    return a && !ID_LIKE_ALT.test(a) && a !== "[image]" ? `[image: ${a}]` : "[image]";
  });
  s = s.replace(HTML_TAG, "");
  s = s.replace(INVISIBLE, "").replace(/\u00A0|&nbsp;/g, " ");
  s = s.replace(/\\$/, "");
  s = s.replace(MD_ESCAPE, (m, c: string) => (keepPipeEscapes && c === "|" ? m : c));
  return s.trimEnd();
}

/** Heading text for a label: markdown marks and links reduced to the words a reader sees. */
function cleanHeading(raw: string): string {
  let s = raw.replace(/\s+#+\s*$/, "");
  s = cleanInline(s, false);
  s = s.replace(/\[((?:[^\]]|\[[^\]]*\])*)\]\((?:[^()\s]|\([^)]*\))*(?:\s+"[^"]*")?\)/g, "$1");
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, "$1");
  s = s.replace(/\*\*|~~|__/g, "").replace(/^[*_]+|[*_]+$/g, "");
  s = s.replace(/\s+/g, " ").trim();
  return s.length > LABEL_MAX_CHARS ? `${s.slice(0, LABEL_MAX_CHARS - 1).trimEnd()}…` : s;
}

// ── parsing ─────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const TABLE_ROW = /^\s*\|/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const RULE = /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const BARE_MARKER = /^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s*$/;

const isBlank = (s: string): boolean => s.trim() === "";
const tableCells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/);
const isEmptyRow = (row: string): boolean => tableCells(row).every((c) => isBlank(c));

type Event = { type: "heading"; level: number; text: string } | { type: "block"; block: Block };

function parse(markdown: string): Event[] {
  const events: Event[] = [];
  const lines = markdown
    .replace(/^\uFEFF/, "")
    .replace(HTML_COMMENT, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  let para: string[] = [];
  const flush = (): void => {
    if (para.length) events.push({ type: "block", block: { kind: "text", lines: para } });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      const body: string[] = [line.trim()];
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j])) body.push(lines[j++].trimEnd());
      body.push(j < lines.length ? lines[j].trim() : fence[1]);
      i = j;
      // A chart block (```chart + its settings as JSON) reads as its title; the numbers are in its table.
      if (/^ {0,3}(`{3,}|~{3,})\s*chart\s*$/.test(line)) {
        let title = "";
        try {
          const v = JSON.parse(body.slice(1, -1).join("\n")) as { title?: unknown };
          title = typeof v.title === "string" ? v.title.trim() : "";
        } catch {
          /* unreadable settings: still a chart */
        }
        events.push({
          type: "block",
          block: { kind: "text", lines: [title ? `[chart: ${title}]` : "[chart]"] },
        });
        continue;
      }
      // A code block with nothing in it is noise.
      if (body.slice(1, -1).some((l) => !isBlank(l))) {
        events.push({ type: "block", block: { kind: "code", lines: body } });
      }
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      flush();
      const text = cleanHeading(h[2] ?? "");
      if (text) events.push({ type: "heading", level: h[1].length, text });
      continue;
    }

    if (
      TABLE_ROW.test(line) &&
      i + 1 < lines.length &&
      TABLE_DIVIDER.test(lines[i + 1]) &&
      TABLE_ROW.test(lines[i + 1])
    ) {
      flush();
      const header = [cleanInline(line, true).trim(), lines[i + 1].trim()];
      const rows: string[] = [];
      let j = i + 2;
      while (j < lines.length && TABLE_ROW.test(lines[j])) {
        const row = cleanInline(lines[j], true).trim();
        if (!isEmptyRow(row)) rows.push(row);
        j++;
      }
      i = j - 1;
      if (rows.length || !isEmptyRow(header[0])) {
        events.push({ type: "block", block: { kind: "table", header, lines: rows } });
      }
      continue;
    }

    if (isBlank(line) || RULE.test(line)) {
      flush();
      continue;
    }

    const cleaned = cleanInline(line, false);
    // Empty paragraphs and bare list markers come out as nothing once cleaned.
    if (isBlank(cleaned) || BARE_MARKER.test(cleaned)) {
      if (isBlank(cleaned)) flush();
      continue;
    }
    para.push(cleaned);
  }
  flush();
  return events;
}

// ── sections ────────────────────────────────────────────────────────────────

/** Walks the events into sections. A heading with nothing under it and a deeper heading right after becomes part of
 *  that heading's label ("Report > Summary"), so a document title is not lost. Any other heading with nothing under
 *  it is kept as its own short entry. */
function toSections(events: Event[]): Section[] {
  type Heading = { level: number; text: string; used: boolean };
  const out: Section[] = [];
  let pending: Heading[] = [];
  let current: Heading | null = null;
  let section: Section = { label: null, blocks: [] };

  const emitEmpty = (h: Heading): void => {
    if (!h.used)
      out.push({ label: h.text, blocks: [{ kind: "text", lines: [EMPTY_HEADING_TEXT] }] });
  };
  const closeSection = (): void => {
    if (section.blocks.length) out.push(section);
    else if (current) pending.push(current);
  };

  for (const ev of events) {
    if (ev.type === "block") {
      section.blocks.push(ev.block);
      continue;
    }
    closeSection();
    pending.filter((p) => p.level >= ev.level).forEach(emitEmpty);
    pending = pending.filter((p) => p.level < ev.level);
    pending.forEach((p) => (p.used = true));
    current = { level: ev.level, text: ev.text, used: false };
    section = { label: [...pending.map((p) => p.text), ev.text].join(" > "), blocks: [] };
  }
  closeSection();
  pending.forEach(emitEmpty);
  return out;
}

// ── passages ────────────────────────────────────────────────────────────────

/** Cuts one block into pieces that each fit in `room`, repeating a table's header row (or a code fence) in each. */
function splitBlock(block: Block, room: number): string[] {
  const fits = (parts: string[]): boolean => parts.join("\n").length <= room;
  if (block.kind === "table") {
    const header = block.header ?? [];
    const pieces: string[] = [];
    let rows: string[] = [];
    for (const row of block.lines) {
      if (rows.length && !fits([...header, ...rows, row])) {
        pieces.push([...header, ...rows].join("\n"));
        rows = [];
      }
      rows.push(row);
    }
    if (rows.length || !pieces.length) pieces.push([...header, ...rows].join("\n"));
    return pieces;
  }
  if (block.kind === "code") {
    const open = block.lines[0];
    const close = block.lines[block.lines.length - 1];
    const body = block.lines.slice(1, -1);
    if (fits(block.lines)) return [block.lines.join("\n")];
    const pieces: string[] = [];
    let chunk: string[] = [];
    for (const l of body) {
      if (chunk.length && !fits([open, ...chunk, l, close])) {
        pieces.push([open, ...chunk, close].join("\n"));
        chunk = [];
      }
      chunk.push(l);
    }
    if (chunk.length) pieces.push([open, ...chunk, close].join("\n"));
    return pieces;
  }
  // Paragraph and list lines: break between lines (a list item stays whole when it fits).
  const pieces: string[] = [];
  let chunk: string[] = [];
  for (const l of block.lines) {
    if (chunk.length && !fits([...chunk, l])) {
      pieces.push(chunk.join("\n"));
      chunk = [];
    }
    chunk.push(l);
  }
  if (chunk.length) pieces.push(chunk.join("\n"));
  return pieces;
}

function sectionPassages(section: Section): string[] {
  const label = section.label ? `Section: ${section.label}` : undefined;
  const room = PASSAGE_CHARS - (label ? label.length + 2 : 0);
  const pieces = section.blocks.flatMap((b) => splitBlock(b, room));
  const out: string[] = [];
  let chunk = "";
  const flush = (): void => {
    if (chunk) out.push(label ? `${label}: ${chunk}` : chunk);
    chunk = "";
  };
  for (const piece of pieces) {
    if (piece.length > room) {
      // One line longer than a passage (a very long paragraph): cut it.
      flush();
      out.push(...toPassages(piece, label, Number.MAX_SAFE_INTEGER));
      continue;
    }
    if (chunk && chunk.length + 2 + piece.length > room) flush();
    chunk = chunk ? `${chunk}\n\n${piece}` : piece;
  }
  flush();
  return out;
}

export const readSimpleDoc = async (markdown: string, _name: string): Promise<FileReading> => {
  const empty: FileReading = { ok: false, reason: "This simpledoc is empty." };
  if (typeof markdown !== "string" || isBlank(markdown)) return empty;

  let passages: string[];
  try {
    passages = toSections(parse(markdown)).flatMap(sectionPassages);
  } catch {
    return { ok: false, reason: "Moe couldn't read this simpledoc." };
  }
  if (!passages.length) return empty;

  if (passages.length > MAX_PASSAGES_PER_FILE) {
    return {
      ok: true,
      passages: passages.slice(0, MAX_PASSAGES_PER_FILE),
      note: `Read the first ${MAX_PASSAGES_PER_FILE} of ${passages.length} passages; the rest of this simpledoc was not read.`,
    };
  }
  return { ok: true, passages };
};
