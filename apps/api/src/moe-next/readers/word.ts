// Moe's Word reader. mammoth turns the .docx into simple HTML (headings, lists, tables, bold); we turn that into plain
// markdown ourselves and cut it into passages, each starting with the nearest heading ("Section: Market size: …").
// No model, no HTML-to-markdown dependency: mammoth's HTML is a small, regular subset, so a tiny tree walk is enough.
// Images become "[image]", comments and empty paragraphs are dropped, numbers and units are never touched.

import mammoth from "mammoth";
import type { FileInput, FileReader, FileReading } from "./types.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS } from "./types.js";

// ---------------------------------------------------------------------------------------------------------------
// 1. A very small HTML tree
// ---------------------------------------------------------------------------------------------------------------

type El = { tag: string; attrs: string; kids: Node[] };
type Node = El | string;

const VOID = new Set(["img", "br", "hr"]);
const BLOCK_TAGS = new Set([
  "p",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "div",
  "section",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => safeChar(parseInt(d, 10)))
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function safeChar(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function parseHtml(html: string): El {
  const root: El = { tag: "root", attrs: "", kids: [] };
  const stack: El[] = [root];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*?)(\/?)>|([^<]+)|</g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const top = stack[stack.length - 1] as El;
    if (m[5] !== undefined) {
      top.kids.push(decodeEntities(m[5]));
    } else if (m[2] !== undefined) {
      const tag = m[2].toLowerCase();
      if (m[1]) {
        // closing tag: pop back to the matching open tag, if there is one
        for (let i = stack.length - 1; i > 0; i--) {
          if ((stack[i] as El).tag === tag) {
            stack.length = i;
            break;
          }
        }
      } else {
        const el: El = { tag, attrs: m[3] ?? "", kids: [] };
        top.kids.push(el);
        if (!VOID.has(tag) && !m[4]) stack.push(el);
      }
    }
  }
  return root;
}

function attr(el: El, name: string): string | undefined {
  const m = new RegExp(`\\s${name}="([^"]*)"`, "i").exec(` ${el.attrs}`);
  return m ? decodeEntities(m[1] ?? "") : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// 2. HTML tree -> blocks of markdown
// ---------------------------------------------------------------------------------------------------------------

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "text"; text: string }
  | { kind: "table"; head: string; rows: string[] };

const IMAGE = "[image]";

function tidy(s: string): string {
  return s
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function collapseImages(s: string): string {
  return s.replace(/\[image\](\s*\[image\])+/g, IMAGE);
}

/** Inline content of an element as markdown. Block children are separated by a space so cells and list items stay
 *  readable. Bold is kept; italics, underline, links and super/subscripts become plain text. */
function inline(nodes: Node[], bold = true): string {
  let out = "";
  for (const n of nodes) {
    if (typeof n === "string") {
      out += n.replace(/[\r\n]+/g, " ");
      continue;
    }
    if (n.tag === "img") out += ` ${IMAGE} `;
    else if (n.tag === "br") out += "\n";
    else if (n.tag === "a") {
      const href = attr(n, "href") ?? "";
      if (/^#(footnote|endnote)-ref/.test(href)) continue; // the "back to the text" arrow after a note
      out += inline(n.kids, bold);
    } else if (n.tag === "strong" || n.tag === "b") {
      const raw = inline(n.kids, false);
      const inner = tidy(raw);
      // Spaces stay outside the ** marks, or "**Key point: **text" would run together.
      out +=
        bold && inner
          ? `${/^\s/.test(raw) ? " " : ""}**${inner}**${/\s$/.test(raw) ? " " : ""}`
          : raw;
    } else if (BLOCK_TAGS.has(n.tag)) out += ` ${inline(n.kids, bold)} `;
    else out += inline(n.kids, bold);
  }
  return out;
}

function paragraphText(el: El, bold = true): string {
  return collapseImages(tidy(inline(el.kids, bold)))
    .replace(/\*\*\s*\*\*/g, "")
    .replace(/\*\*([^*]+)\*\*\s*\*\*([^*]+)\*\*/g, "**$1 $2**");
}

function cellText(el: El): string {
  return collapseImages(tidy(inline(el.kids, false)).replace(/\n/g, " ")).replace(/\|/g, "\\|");
}

function renderList(list: El, depth: number, lines: string[]): void {
  const ordered = list.tag === "ol";
  let n = 0;
  for (const li of list.kids) {
    if (typeof li === "string" || li.tag !== "li") continue;
    n++;
    const inlineKids: Node[] = [];
    const nested: El[] = [];
    for (const k of li.kids) {
      if (typeof k !== "string" && (k.tag === "ul" || k.tag === "ol")) nested.push(k);
      else inlineKids.push(k);
    }
    const text = collapseImages(tidy(inline(inlineKids))).replace(/\n/g, " ");
    if (text) lines.push(`${"  ".repeat(depth)}${ordered ? `${n}.` : "-"} ${text}`);
    for (const sub of nested) renderList(sub, depth + 1, lines);
  }
}

function isNotesList(list: El): boolean {
  return list.kids.some(
    (li) => typeof li !== "string" && /^(footnote|endnote)-/.test(attr(li, "id") ?? "")
  );
}

function renderTable(table: El): Block | null {
  const trs: El[] = [];
  const collect = (el: El): void => {
    for (const k of el.kids) {
      if (typeof k === "string") continue;
      if (k.tag === "tr") trs.push(k);
      else if (k.tag === "thead" || k.tag === "tbody" || k.tag === "tfoot") collect(k);
    }
  };
  collect(table);

  // Lay cells out on a grid so merged cells keep every column lined up. A merged-down cell repeats its text in the
  // rows it spans (so each row reads on its own); a merged-across cell fills only its first column.
  const grid: string[][] = [];
  const carry = new Map<number, { text: string; left: number }>();
  for (const tr of trs) {
    const row: string[] = [];
    let col = 0;
    const fillCarried = (): void => {
      for (let c = carry.get(col); c; c = carry.get(col)) {
        row[col] = c.text;
        c.left--;
        if (c.left <= 0) carry.delete(col);
        col++;
      }
    };
    fillCarried();
    for (const cell of tr.kids) {
      if (typeof cell === "string" || (cell.tag !== "td" && cell.tag !== "th")) continue;
      const text = cellText(cell);
      const colspan = Math.min(Math.max(parseInt(attr(cell, "colspan") ?? "1", 10) || 1, 1), 50);
      const rowspan = Math.min(Math.max(parseInt(attr(cell, "rowspan") ?? "1", 10) || 1, 1), 200);
      for (let i = 0; i < colspan; i++) {
        row[col] = i === 0 ? text : "";
        if (rowspan > 1) carry.set(col, { text: i === 0 ? text : "", left: rowspan - 1 });
        col++;
      }
      fillCarried();
    }
    fillCarried();
    for (let i = 0; i < row.length; i++) row[i] ??= "";
    if (row.some((c) => c !== "")) grid.push(row);
  }
  if (grid.length === 0) return null;

  const width = Math.max(...grid.map((r) => r.length));
  const first = grid[0] as string[];
  if (grid.length === 1 && width === 1) return { kind: "text", text: first[0] as string }; // a one-box callout
  const line = (r: string[]): string => {
    const cells: string[] = [];
    for (let i = 0; i < width; i++) cells.push(r[i] ?? "");
    return `| ${cells.join(" | ")} |`;
  };
  const head = `${line(first)}\n| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return { kind: "table", head, rows: grid.slice(1).map(line) };
}

function toBlocks(root: El): Block[] {
  const blocks: Block[] = [];
  const pushText = (text: string): void => {
    if (!text) return;
    const prev = blocks[blocks.length - 1];
    if (text === IMAGE && prev?.kind === "text" && prev.text === IMAGE) return; // one marker per run of pictures
    blocks.push({ kind: "text", text });
  };

  const walk = (nodes: Node[]): void => {
    let loose: Node[] = [];
    const flushLoose = (): void => {
      if (loose.length) pushText(collapseImages(tidy(inline(loose))));
      loose = [];
    };
    for (const n of nodes) {
      if (typeof n === "string" || !BLOCK_TAGS.has(n.tag)) {
        if (typeof n === "string" || n.tag !== "hr") loose.push(n);
        continue;
      }
      flushLoose();
      if (/^h[1-6]$/.test(n.tag)) {
        const text = paragraphText(n, false).replace(/\n/g, " ");
        if (text) blocks.push({ kind: "heading", level: Number(n.tag[1]), text });
      } else if (n.tag === "p") {
        pushText(paragraphText(n));
      } else if (n.tag === "ul" || n.tag === "ol") {
        if (isNotesList(n)) blocks.push({ kind: "heading", level: 2, text: "Notes" });
        const lines: string[] = [];
        renderList(n, 0, lines);
        if (lines.length) pushText(lines.join("\n"));
      } else if (n.tag === "table") {
        const t = renderTable(n);
        if (t?.kind === "text") pushText(t.text);
        else if (t) blocks.push(t);
      } else {
        walk(n.kids); // div, section, blockquote…
      }
    }
    flushLoose();
  };
  walk(root.kids);
  return blocks;
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Blocks -> passages
// ---------------------------------------------------------------------------------------------------------------

const MAX_LABEL = 80;
/** A new heading starts a new passage when the current one already holds this much, or the heading is a major one. */
const BREAK_AT_CHARS = 400;

function labelOf(heading: string | null): string {
  if (!heading) return "";
  const h = heading.length > MAX_LABEL ? `${heading.slice(0, MAX_LABEL - 1).trimEnd()}…` : heading;
  return `Section: ${h}:`;
}

/** Takes the longest piece of `text` that fits in `cap` characters, cutting at a line break or a space when it can. */
function takeFit(text: string, cap: number): [string, string] {
  if (text.length <= cap) return [text, ""];
  let cut = Math.max(text.lastIndexOf("\n", cap), text.lastIndexOf(" ", cap));
  if (cut < cap * 0.5) cut = cap;
  return [text.slice(0, cut).trimEnd(), text.slice(cut).trimStart()];
}

type Open = { label: string; parts: string[]; size: number; hasBody: boolean; lead: string | null };

function cutPassages(blocks: Block[]): string[] {
  const out: string[] = [];
  let section: string | null = null;
  let cur: Open = { label: "", parts: [], size: 0, hasBody: false, lead: null };
  const roomOf = (label: string): number => PASSAGE_CHARS - (label ? label.length + 1 : 0);
  const left = (): number => roomOf(cur.label) - cur.size - (cur.parts.length ? 2 : 0);
  const push = (part: string, body: boolean): void => {
    cur.size += (cur.parts.length ? 2 : 0) + part.length;
    cur.parts.push(part);
    if (body) cur.hasBody = true;
  };
  const flush = (): void => {
    if (cur.parts.length) {
      // A passage that opens with a heading carries it as its label, so the heading line itself is not repeated.
      const parts = cur.lead !== null && cur.parts[0] === cur.lead ? cur.parts.slice(1) : cur.parts;
      if (parts.length) {
        const body = parts.join("\n\n");
        const sep = body.startsWith("|") ? "\n" : " ";
        out.push(cur.label ? `${cur.label}${sep}${body}` : body);
      }
    }
    cur = { label: labelOf(section), parts: [], size: 0, hasBody: false, lead: null };
  };

  for (const b of blocks) {
    if (b.kind === "heading") {
      const text = b.text.length > 200 ? `${b.text.slice(0, 199).trimEnd()}…` : b.text;
      const line = `${"#".repeat(b.level)} ${text}`;
      if (cur.hasBody && (cur.size >= BREAK_AT_CHARS || b.level <= 2)) flush();
      if (cur.parts.length && line.length > left()) flush();
      if (cur.parts.length === 0) {
        cur.label = labelOf(text);
        cur.lead = line;
      }
      section = text;
      push(line, false);
    } else if (b.kind === "text") {
      if (b.text.length > left() && cur.hasBody) flush();
      let rest = b.text;
      while (rest) {
        if (left() < 80 && cur.parts.length) flush();
        const [piece, remaining] = takeFit(rest, left());
        push(piece, true);
        rest = remaining;
        if (rest) flush();
      }
    } else {
      const whole = b.rows.length ? `${b.head}\n${b.rows.join("\n")}` : b.head;
      if (whole.length > left() && cur.hasBody) flush();
      if (whole.length <= left()) {
        push(whole, true);
        continue;
      }
      // Too big for one passage: cut between rows and repeat the header row, so each part can be quoted on its own.
      const repeat = b.head.length <= PASSAGE_CHARS / 3;
      let first = true;
      let buf: string[] = [];
      const withHead = (): boolean => first || repeat;
      const build = (rows: string[]): string => (withHead() ? [b.head, ...rows] : rows).join("\n");
      const emit = (): void => {
        if (!buf.length) return;
        push(build(buf), true);
        flush();
        first = false;
        buf = [];
      };
      for (let row of b.rows) {
        if (buf.length && build([...buf, row]).length > left()) emit();
        if (!buf.length && cur.parts.length && build([row]).length > left()) flush();
        const over = build([row]).length - left();
        if (over > 0) {
          // One row longer than a whole passage: keep what fits and mark the cut.
          row = `${row.slice(0, Math.max(row.length - over - 2, 0)).trimEnd()} …`;
        }
        buf.push(row);
      }
      emit();
    }
  }
  const trailing = cur.hasBody;
  flush();
  // A file made only of headings still says what it holds.
  if (out.length === 0 && !trailing) {
    return blocks.flatMap((b) =>
      b.kind === "heading" ? [`${"#".repeat(b.level)} ${b.text}`] : []
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 4. The reader
// ---------------------------------------------------------------------------------------------------------------

const NOT_WORD = "This file isn't a DOCX document Moe can open, or it is damaged.";
const OLD_OR_LOCKED =
  "This looks like an older .doc file or a password-protected DOCX file. Save it as a .docx without a password and attach it again.";

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return sig.every((b, i) => bytes[i] === b);
}

/** Reads a .docx: headings, paragraphs, lists and tables as markdown passages labelled by their nearest heading. */
export const readWord: FileReader = async (file: FileInput): Promise<FileReading> => {
  const bytes = file.bytes;
  if (!bytes || bytes.length === 0) return { ok: false, reason: "This DOCX file is empty." };
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return { ok: false, reason: OLD_OR_LOCKED };
  if (!startsWith(bytes, [0x50, 0x4b])) return { ok: false, reason: NOT_WORD };

  let html: string;
  try {
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) },
      {
        // Pictures are never read; the marker is enough.
        convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
        styleMap: ["p[style-name='Title'] => h1:fresh"],
      }
    );
    html = result.value ?? "";
  } catch {
    return { ok: false, reason: NOT_WORD };
  }

  const blocks = toBlocks(parseHtml(html));
  const hasWords = blocks.some(
    (b) =>
      b.kind === "table" ||
      (b.kind === "heading" ? b.text : b.text.replace(/\[image\]/g, "")).replace(/\s/g, "").length >
        0
  );
  if (!hasWords) {
    return {
      ok: false,
      reason: blocks.length
        ? "This DOCX file has pictures but no text Moe can read."
        : "This DOCX file has no text in it.",
    };
  }

  const all = cutPassages(blocks);
  if (all.length === 0) return { ok: false, reason: "This DOCX file has no text in it." };
  if (all.length <= MAX_PASSAGES_PER_FILE) return { ok: true, passages: all };
  return {
    ok: true,
    passages: all.slice(0, MAX_PASSAGES_PER_FILE),
    note: `Read the first ${MAX_PASSAGES_PER_FILE} parts of ${all.length}.`,
  };
};
