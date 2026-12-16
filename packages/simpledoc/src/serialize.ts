/**
 * simple.docs — markdown <-> ProseMirror-JSON serialization, plus
 * plain-text and read-only HTML rendering.
 *
 * The canonical store for a simple.doc is its Yjs state (and the
 * ProseMirror JSON derived from it). Markdown is the interchange
 * format the agent edit API speaks. HTML is the read-only render for
 * the in-app preview and public share view.
 *
 * Round-trip contract (`markdownToDoc(docToMarkdown(x))`): stable for
 * every node and mark in the schema. Two documented lossy edges,
 * inherent to Markdown and preserved only through the JSON/Yjs path:
 *   - `textAlign` on paragraphs/headings has no Markdown representation.
 *   - Table cells are flattened to single-line inline content (GFM
 *     pipe tables cannot hold block content).
 */
import MarkdownIt from "markdown-it";
import {
  MarkdownParser,
  MarkdownSerializer,
  type MarkdownSerializerState,
} from "prosemirror-markdown";
import { type Mark as PMMark, type Node as PMNode } from "prosemirror-model";
import { schema } from "./schema.js";
import { layoutOf, type JNode } from "./map.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- prosemirror-markdown's
   token spec and serializer callbacks are typed with `any` upstream; the
   casts are localised to this module. */

/** ProseMirror document JSON (the shape of `Node.toJSON()`). */
export type SimpleDocJSON = {
  type: "doc";
  content?: unknown[];
  [k: string]: unknown;
};

/** An empty document — one blank paragraph. */
export function emptyDocJSON(): SimpleDocJSON {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

/* ─────────────────────────── markdown-it ─────────────────────────── */

/**
 * Rewrite inline `<u>`, `<mark>`, `<sub>`, `<sup>` HTML (which is how
 * Markdown carries marks it has no native syntax for) into synthetic
 * open/close tokens the MarkdownParser maps to marks. Anything else in
 * an `html_inline` / `html_block` token is dropped by the parser's
 * `ignore` mapping below.
 */
const HTML_MARK_TAGS: Record<string, string> = {
  u: "u",
  mark: "mark",
  sub: "sub",
  sup: "sup",
};

function inlineHtmlMarksPlugin(md: MarkdownIt): void {
  md.core.ruler.push("simpledoc_inline_html_marks", (state) => {
    const openRe = /^<(u|mark|sub|sup)>$/i;
    const closeRe = /^<\/(u|mark|sub|sup)>$/i;
    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      const next: typeof block.children = [];
      for (const child of block.children) {
        if (child.type === "html_inline") {
          const open = openRe.exec(child.content);
          const close = closeRe.exec(child.content);
          if (open) {
            const tag = HTML_MARK_TAGS[open[1].toLowerCase()];
            const t = new state.Token(`${tag}_open`, tag, 1);
            next.push(t);
            continue;
          }
          if (close) {
            const tag = HTML_MARK_TAGS[close[1].toLowerCase()];
            const t = new state.Token(`${tag}_close`, tag, -1);
            next.push(t);
            continue;
          }
        }
        next.push(child);
      }
      block.children = next;
    }
  });
}

/**
 * The MarkdownParser has no ProseMirror node for a bare `inline` token
 * inside a table cell, and the schema's `tableCell` / `tableHeader`
 * require `block+` content. Wrap each cell's `inline` token in a
 * `paragraph_open` / `paragraph_close` pair so the parser produces a
 * valid `tableCell(paragraph(...))`.
 */
function tableCellParagraphsPlugin(md: MarkdownIt): void {
  md.core.ruler.push("simpledoc_table_cell_paragraphs", (state) => {
    const toks = state.tokens;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if ((t.type === "th_open" || t.type === "td_open") && toks[i + 1]?.type === "inline") {
        const open = new state.Token("paragraph_open", "p", 1);
        const close = new state.Token("paragraph_close", "p", -1);
        toks.splice(i + 1, 0, open);
        toks.splice(i + 3, 0, close);
        i += 3;
      }
    }
  });
}

/**
 * The schema's image is a block (Image `inline: false`), but Markdown
 * writes `![alt](src)` inside a paragraph. Left there, the parser cannot
 * build the paragraph and the picture and its text are lost. Each image
 * comes out of its paragraph as a block of its own; the text before and
 * after it stays as paragraphs.
 */
function blockImagesPlugin(md: MarkdownIt): void {
  md.core.ruler.push("simpledoc_block_images", (state) => {
    const toks = state.tokens;
    for (let i = 0; i + 2 < toks.length; i++) {
      const open = toks[i]!;
      const inline = toks[i + 1]!;
      if (open.type !== "paragraph_open" || inline.type !== "inline") continue;
      if (toks[i + 2]!.type !== "paragraph_close") continue;
      const kids = inline.children ?? [];
      if (!kids.some((k) => k.type === "image")) continue;
      const out: typeof toks = [];
      let run: typeof kids = [];
      const flush = () => {
        // Drop line breaks and spaces around a picture: a run with no text is no paragraph.
        while (run.length && /^(softbreak|hardbreak)$/.test(run[0]!.type)) run.shift();
        while (run.length && /^(softbreak|hardbreak)$/.test(run[run.length - 1]!.type)) run.pop();
        const hasText = run.some((k) => k.type !== "text" || k.content.trim());
        if (hasText) {
          const p = new state.Token("paragraph_open", "p", 1);
          p.map = open.map;
          const body = new state.Token("inline", "", 0);
          body.children = run;
          body.content = run.map((k) => k.content).join("");
          out.push(p, body, new state.Token("paragraph_close", "p", -1));
        }
        run = [];
      };
      for (const k of kids) {
        if (k.type === "image") {
          flush();
          out.push(k);
        } else run.push(k);
      }
      flush();
      toks.splice(i, 3, ...out);
      i += out.length - 1;
    }
  });
}

/* ──────────────── block ids + chart blocks in Markdown ───────────── */

/**
 * Block ids ride in an HTML comment Markdown readers ignore:
 *
 *   ## Market size <!-- ss {"sid":"k3x9q2m1ab","headline":"Market is $16.1B"} -->
 *
 *   <!-- ss {"tid":"p0c8w7e6rt"} -->
 *
 *   | Year | Revenue |
 *
 * On a heading the comment ends the heading line; on a table it is its
 * own block right before it. The JSON escapes `<`, `>` and `--` so the
 * comment can never close early. `docToMarkdown` writes them only when
 * asked (`{ ids: true }`); `markdownToDoc` always reads them.
 *
 * A chart block is a fenced block with the info string `chart` holding
 * its attributes as JSON (`cid` only with `{ ids: true }`):
 *
 *   ```chart
 *   {"tableId":"p0c8w7e6rt","kind":"bar","title":"Revenue","labelCol":0,"valueCols":[1]}
 *   ```
 */
const SS_COMMENT_RE = /^<!--\s*ss\s+(\{[\s\S]*?\})\s*-->\s*$/;

/** Encode block attrs as an `ss` comment. */
export function idComment(attrs: Record<string, unknown>): string {
  const json = JSON.stringify(attrs)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/-(?=-)/g, "\\u002d");
  return `<!-- ss ${json} -->`;
}

function parseIdComment(raw: string): Record<string, unknown> | null {
  const m = SS_COMMENT_RE.exec(raw.trim());
  if (!m) return null;
  try {
    const v = JSON.parse(m[1]!) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function blockIdsPlugin(md: MarkdownIt): void {
  md.core.ruler.push("simpledoc_block_ids", (state) => {
    const toks = state.tokens;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!;
      // Heading: `## Title <!-- ss {...} -->`
      if (t.type === "heading_open" && toks[i + 1]?.type === "inline") {
        const kids = toks[i + 1]!.children ?? [];
        for (let k = kids.length - 1; k >= 0; k--) {
          const kid = kids[k]!;
          if (kid.type !== "html_inline") continue;
          const attrs = parseIdComment(kid.content);
          if (!attrs) continue;
          t.meta = { ...(t.meta ?? {}), ss: { ...(t.meta?.ss ?? {}), ...attrs } };
          kids.splice(k, 1);
          const prev = kids[k - 1];
          if (prev?.type === "text") prev.content = prev.content.replace(/\s+$/, "");
          break;
        }
        continue;
      }
      // Own-line comment right before a table (or heading).
      if (t.type === "html_block") {
        const attrs = parseIdComment(t.content);
        const next = toks[i + 1];
        if (attrs && next && (next.type === "table_open" || next.type === "heading_open")) {
          next.meta = { ...(next.meta ?? {}), ss: { ...attrs, ...(next.meta?.ss ?? {}) } };
          toks.splice(i, 1);
          i--;
        }
        continue;
      }
      // ```chart fence -> a single `chart` token.
      if (t.type === "fence" && t.info.trim().split(/\s+/)[0] === "chart") {
        let attrs: Record<string, unknown> = {};
        try {
          const v = JSON.parse(t.content) as unknown;
          if (v && typeof v === "object" && !Array.isArray(v)) attrs = v as Record<string, unknown>;
        } catch {
          /* malformed chart JSON -> a chart with default attrs */
        }
        const chart = new state.Token("chart", "div", 0);
        chart.block = true;
        chart.meta = { chart: attrs };
        chart.map = t.map;
        toks[i] = chart;
      }
    }
  });
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Chart attrs from untrusted JSON, every field coerced to its schema type. */
export function chartAttrsFrom(v: Record<string, unknown>): Record<string, unknown> {
  const kind = v.kind === "line" || v.kind === "pie" ? v.kind : "bar";
  const labelCol =
    typeof v.labelCol === "number" && Number.isInteger(v.labelCol) && v.labelCol >= 0
      ? v.labelCol
      : 0;
  const valueCols = Array.isArray(v.valueCols)
    ? v.valueCols.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0)
    : [];
  return {
    cid: str(v.cid),
    tableId: str(v.tableId),
    kind,
    title: typeof v.title === "string" ? v.title : "",
    labelCol,
    valueCols,
  };
}

// The default preset (not "commonmark") — it ships the GFM table and
// strikethrough rules enabled, which simple.docs needs.
const markdownIt = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: false,
})
  .use(inlineHtmlMarksPlugin)
  .use(tableCellParagraphsPlugin)
  .use(blockImagesPlugin)
  .use(blockIdsPlugin);

/* ─────────────────────────── parser ─────────────────────────────── */

const listIsTight = (tokens: any[], i: number): boolean => {
  while (++i < tokens.length) {
    if (tokens[i].type !== "list_item_open") return tokens[i].hidden;
  }
  return false;
};

const parser = new MarkdownParser(schema, markdownIt, {
  blockquote: { block: "blockquote" },
  paragraph: { block: "paragraph" },
  list_item: { block: "listItem" },
  bullet_list: { block: "bulletList" },
  ordered_list: {
    block: "orderedList",
    getAttrs: (tok: any) => ({ start: +tok.attrGet("start") || 1 }),
  },
  heading: {
    block: "heading",
    getAttrs: (tok: any) => ({
      level: Math.min(4, +tok.tag.slice(1)),
      sid: str(tok.meta?.ss?.sid),
      headline: str(tok.meta?.ss?.headline),
    }),
  },
  code_block: { block: "codeBlock", noCloseToken: true },
  fence: {
    block: "codeBlock",
    getAttrs: (tok: any) => ({ language: tok.info ? tok.info.trim().split(/\s+/)[0] : null }),
    noCloseToken: true,
  },
  hr: { node: "horizontalRule" },
  image: {
    node: "image",
    getAttrs: (tok: any) => ({
      src: tok.attrGet("src"),
      title: tok.attrGet("title") || null,
      alt: (tok.children?.[0] && tok.children[0].content) || null,
    }),
  },
  hardbreak: { node: "hardBreak" },

  // GFM tables. markdown-it wraps rows in thead/tbody; the schema
  // does not, so those wrappers are dropped.
  table: { block: "table", getAttrs: (tok: any) => ({ tid: str(tok.meta?.ss?.tid) }) },
  chart: { node: "chart", getAttrs: (tok: any) => chartAttrsFrom(tok.meta?.chart ?? {}) },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "tableRow" },
  th: { block: "tableHeader" },
  td: { block: "tableCell" },

  // Anything else HTML — a stray <div>, an html comment — is dropped
  // rather than crashing the parse. `noCloseToken` because markdown-it
  // emits these as single tokens (not _open/_close pairs).
  html_block: { ignore: true, noCloseToken: true },
  html_inline: { ignore: true, noCloseToken: true },

  em: { mark: "italic" },
  strong: { mark: "bold" },
  s: { mark: "strike" },
  link: {
    mark: "link",
    getAttrs: (tok: any) => ({
      href: tok.attrGet("href"),
      title: tok.attrGet("title") || null,
    }),
  },
  code_inline: { mark: "code", noCloseToken: true },

  // Synthetic tokens from inlineHtmlMarksPlugin.
  u: { mark: "underline" },
  mark: { mark: "highlight" },
  sub: { mark: "subscript" },
  sup: { mark: "superscript" },
});

void listIsTight; // retained for parity with prosemirror-markdown defaults

/* ──────────────────── task-list post-processing ─────────────────── */

const TASK_RE = /^\[([ xX])\]\s+/;

type JSONNode = {
  type?: string;
  content?: JSONNode[];
  attrs?: Record<string, unknown>;
  text?: string;
};

/** First text run of a node's first paragraph child, or "". */
function firstParagraphText(item: JSONNode): string {
  const para = item.content?.find((c) => c.type === "paragraph");
  const firstText = para?.content?.find((c) => c.type === "text");
  return typeof firstText?.text === "string" ? firstText.text : "";
}

/** Strip a leading `[ ] ` / `[x] ` marker from a listItem's first text run. */
function stripTaskMarker(item: JSONNode): void {
  const para = item.content?.find((c) => c.type === "paragraph");
  const firstText = para?.content?.find((c) => c.type === "text");
  if (firstText && typeof firstText.text === "string") {
    firstText.text = firstText.text.replace(TASK_RE, "");
    if (firstText.text === "") para!.content = para!.content!.filter((c) => c !== firstText);
  }
}

/**
 * markdown-it has no task-list rule. Convert any `bulletList` whose
 * every item begins with a `[ ]` / `[x]` marker into a `taskList` of
 * `taskItem`s. All-or-nothing per list so the transform is stable
 * under the serializer (which always emits homogeneous task lists).
 */
function promoteTaskLists(node: JSONNode): void {
  if (!node.content) return;
  for (const child of node.content) promoteTaskLists(child);
  if (node.type !== "bulletList" || !node.content?.length) return;
  const items = node.content;
  const allTasks = items.every(
    (it) => it.type === "listItem" && TASK_RE.test(firstParagraphText(it))
  );
  if (!allTasks) return;
  node.type = "taskList";
  for (const it of items) {
    const checked = /^\[[xX]\]/.test(firstParagraphText(it));
    stripTaskMarker(it);
    it.type = "taskItem";
    it.attrs = { ...(it.attrs ?? {}), checked };
  }
}

/* ─────────────────────────── serializer ─────────────────────────── */

/** Double-quote + escape a Markdown link/image title. */
function quoteAttr(str: string): string {
  return `"${str.replace(/"/g, '\\"')}"`;
}

// Whether the serialize call in progress writes block ids (see
// `idComment`). Serialization is synchronous, so a module flag is safe.
let emitIds = false;

// ProseMirror forbids nested links, so a single module-level flag is
// enough to remember whether the currently-open link mark was emitted
// as an autolink (`<https://…>`) so `close` can match it.
let linkAsAutolink = false;

/** Render a table node to a GFM pipe table. */
function serializeTable(state: MarkdownSerializerState, node: PMNode): void {
  const rows: string[][] = [];
  let headerSeen = false;
  node.forEach((row) => {
    const cells: string[] = [];
    let rowIsHeader = false;
    row.forEach((cell) => {
      if (cell.type.name === "tableHeader") rowIsHeader = true;
      cells.push(cellText(cell).replace(/\|/g, "\\|").replace(/\n+/g, " ").trim());
    });
    if (rowIsHeader) headerSeen = true;
    rows.push(cells);
  });
  if (rows.length === 0) return;
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => {
    const c = r.slice();
    while (c.length < width) c.push("");
    return c;
  };
  const out: string[] = [];
  const [first, ...rest] = rows;
  out.push(`| ${pad(first).join(" | ")} |`);
  out.push(
    `| ${pad(first)
      .map(() => "---")
      .join(" | ")} |`
  );
  for (const r of rest) out.push(`| ${pad(r).join(" | ")} |`);
  void headerSeen;
  const tid = str(node.attrs.tid);
  if (emitIds && tid) out.unshift(idComment({ tid }), "");
  state.write(out.join("\n"));
  state.closeBlock(node);
}

/** Flatten a table cell's content to a single inline string. */
function cellText(cell: PMNode): string {
  const parts: string[] = [];
  cell.descendants((n) => {
    if (n.isText && n.text) parts.push(n.text);
    if (n.type.name === "hardBreak") parts.push(" ");
    return true;
  });
  return parts.join("");
}

const serializer = new MarkdownSerializer(
  {
    blockquote(state, node) {
      state.wrapBlock("> ", null, node, () => state.renderContent(node));
    },
    codeBlock(state, node) {
      const lang = (node.attrs.language as string | null) ?? "";
      state.write("```" + lang + "\n");
      state.text(node.textContent, false);
      state.ensureNewLine();
      state.write("```");
      state.closeBlock(node);
    },
    heading(state, node) {
      state.write(state.repeat("#", node.attrs.level as number) + " ");
      state.renderInline(node);
      if (emitIds) {
        const attrs: Record<string, string> = {};
        const sid = str(node.attrs.sid);
        const headline = str(node.attrs.headline);
        if (sid) attrs.sid = sid;
        if (headline) attrs.headline = headline;
        if (sid || headline) state.write(` ${idComment(attrs)}`);
      }
      state.closeBlock(node);
    },
    chart(state, node) {
      const a = node.attrs;
      const body: Record<string, unknown> = {};
      if (emitIds && str(a.cid)) body.cid = a.cid;
      body.tableId = a.tableId ?? null;
      body.kind = a.kind;
      body.title = a.title ?? "";
      body.labelCol = a.labelCol ?? 0;
      body.valueCols = Array.isArray(a.valueCols) ? a.valueCols : [];
      state.write("```chart\n");
      state.text(JSON.stringify(body), false);
      state.ensureNewLine();
      state.write("```");
      state.closeBlock(node);
    },
    horizontalRule(state, node) {
      state.write("---");
      state.closeBlock(node);
    },
    bulletList(state, node) {
      state.renderList(node, "  ", () => "- ");
    },
    orderedList(state, node) {
      const start = (node.attrs.start as number) || 1;
      const maxW = String(start + node.childCount - 1).length;
      const space = state.repeat(" ", maxW + 2);
      state.renderList(node, space, (i) => {
        const nStr = String(start + i);
        return state.repeat(" ", maxW - nStr.length) + nStr + ". ";
      });
    },
    listItem(state, node) {
      state.renderContent(node);
    },
    taskList(state, node) {
      state.renderList(node, "  ", () => "- ");
    },
    taskItem(state, node) {
      state.write(`[${node.attrs.checked ? "x" : " "}] `);
      state.renderContent(node);
    },
    paragraph(state, node) {
      state.renderInline(node);
      state.closeBlock(node);
    },
    image(state, node) {
      state.write(
        `![${state.esc((node.attrs.alt as string) || "")}](${(node.attrs.src as string) || ""}${
          node.attrs.title ? ` ${quoteAttr(node.attrs.title as string)}` : ""
        })`
      );
      // A block of its own: without this the next paragraph is written on the same line.
      state.closeBlock(node);
    },
    hardBreak(state, node, parent, index) {
      for (let i = index + 1; i < parent.childCount; i++) {
        if (parent.child(i).type !== node.type) {
          state.write("\\\n");
          return;
        }
      }
    },
    text(state, node) {
      state.text(node.text ?? "", false);
    },
    table: serializeTable,
    tableRow() {
      /* handled by serializeTable */
    },
    tableHeader() {
      /* handled by serializeTable */
    },
    tableCell() {
      /* handled by serializeTable */
    },
  },
  {
    bold: { open: "**", close: "**", mixable: true, expelEnclosingWhitespace: true },
    italic: { open: "_", close: "_", mixable: true, expelEnclosingWhitespace: true },
    strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
    code: {
      open(_state, _mark, parent, index) {
        return backticksFor(parent.child(index), -1);
      },
      close(_state, _mark, parent, index) {
        return backticksFor(parent.child(index - 1), 1);
      },
      escape: false,
    },
    link: {
      open(_state, mark, parent, index) {
        linkAsAutolink = isPlainURL(mark, parent, index);
        return linkAsAutolink ? "<" : "[";
      },
      close(_state, mark) {
        if (linkAsAutolink) {
          linkAsAutolink = false;
          return ">";
        }
        return `](${(mark.attrs.href as string) || ""}${
          mark.attrs.title ? ` ${quoteAttr(mark.attrs.title as string)}` : ""
        })`;
      },
      mixable: true,
    },
    underline: { open: "<u>", close: "</u>", mixable: true, expelEnclosingWhitespace: true },
    highlight: { open: "<mark>", close: "</mark>", mixable: true, expelEnclosingWhitespace: true },
    subscript: { open: "<sub>", close: "</sub>", mixable: true, expelEnclosingWhitespace: true },
    superscript: { open: "<sup>", close: "</sup>", mixable: true, expelEnclosingWhitespace: true },
  }
);

function backticksFor(node: PMNode, side: number): string {
  const ticks = /`+/g;
  let m: RegExpExecArray | null;
  let len = 0;
  if (node.isText && node.text) {
    while ((m = ticks.exec(node.text))) len = Math.max(len, m[0].length);
  }
  let result = len > 0 && side > 0 ? " `" : "`";
  for (let i = 0; i < len; i++) result += "`";
  if (len > 0 && side < 0) result += " ";
  return result;
}

function isPlainURL(mark: PMMark, parent: PMNode, index: number): boolean {
  if (mark.attrs.title || !/^\w+:/.test((mark.attrs.href as string) || "")) return false;
  const content = parent.child(index);
  if (
    !content.isText ||
    content.text !== mark.attrs.href ||
    content.marks[content.marks.length - 1] !== mark
  ) {
    return false;
  }
  return index === parent.childCount - 1 || !mark.isInSet(parent.child(index + 1).marks);
}

/* ─────────────────────────── HTML render ────────────────────────── */

const HTML_ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};
const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => HTML_ESCAPE[c]);

/**
 * Deterministic, DOM-free JSON -> HTML for the read-only preview and
 * public share view. Hand-written (rather than a DOM serializer) so
 * the API never needs jsdom, and the markup/classes are ours to
 * style. `<img>` src is passed through only for http(s) URLs.
 */
export function docToHTML(json: SimpleDocJSON): string {
  const doc = schema.nodeFromJSON(json);
  const out: string[] = [];
  const serializeChildren = (node: PMNode): string => {
    const parts: string[] = [];
    node.forEach((child) => parts.push(renderNode(child)));
    return parts.join("");
  };
  const renderMarks = (
    text: string,
    marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[]
  ): string => {
    let acc = escapeHtml(text);
    for (const mark of marks) {
      switch (mark.type.name) {
        case "bold":
          acc = `<strong>${acc}</strong>`;
          break;
        case "italic":
          acc = `<em>${acc}</em>`;
          break;
        case "strike":
          acc = `<s>${acc}</s>`;
          break;
        case "code":
          acc = `<code>${acc}</code>`;
          break;
        case "underline":
          acc = `<u>${acc}</u>`;
          break;
        case "highlight":
          acc = `<mark>${acc}</mark>`;
          break;
        case "subscript":
          acc = `<sub>${acc}</sub>`;
          break;
        case "superscript":
          acc = `<sup>${acc}</sup>`;
          break;
        case "link": {
          const href = String(mark.attrs.href ?? "");
          const safe = /^https?:\/\//i.test(href) ? href : "#";
          acc = `<a href="${escapeHtml(safe)}" rel="noopener noreferrer nofollow" target="_blank">${acc}</a>`;
          break;
        }
      }
    }
    return acc;
  };
  const alignStyle = (node: PMNode): string => {
    const a = node.attrs.textAlign;
    return a && a !== "left" ? ` style="text-align:${escapeHtml(String(a))}"` : "";
  };
  function renderNode(node: PMNode): string {
    const name = node.type.name;
    switch (name) {
      case "paragraph":
        return `<p${alignStyle(node)}>${serializeChildren(node) || "<br>"}</p>`;
      case "heading": {
        const lvl = Math.min(4, Math.max(1, Number(node.attrs.level) || 1));
        return `<h${lvl}${alignStyle(node)}>${serializeChildren(node)}</h${lvl}>`;
      }
      case "blockquote":
        return `<blockquote>${serializeChildren(node)}</blockquote>`;
      case "bulletList":
        return `<ul>${serializeChildren(node)}</ul>`;
      case "orderedList": {
        const start = Number(node.attrs.start) || 1;
        return `<ol${start !== 1 ? ` start="${start}"` : ""}>${serializeChildren(node)}</ol>`;
      }
      case "listItem":
        return `<li>${serializeChildren(node)}</li>`;
      case "taskList":
        return `<ul class="simpledoc-task-list">${serializeChildren(node)}</ul>`;
      case "taskItem":
        return `<li class="simpledoc-task-item"><input type="checkbox" disabled${
          node.attrs.checked ? " checked" : ""
        }> <span>${serializeChildren(node)}</span></li>`;
      case "codeBlock": {
        const lang = node.attrs.language
          ? ` class="language-${escapeHtml(String(node.attrs.language))}"`
          : "";
        return `<pre><code${lang}>${escapeHtml(node.textContent)}</code></pre>`;
      }
      case "horizontalRule":
        return "<hr>";
      case "hardBreak":
        return "<br>";
      case "image": {
        const src = String(node.attrs.src ?? "");
        if (!/^https?:\/\//i.test(src)) return "";
        const alt = escapeHtml(String(node.attrs.alt ?? ""));
        const title = node.attrs.title ? ` title="${escapeHtml(String(node.attrs.title))}"` : "";
        // The width it was given in the editor (CSS pixels); the height follows the picture.
        const w = Math.round(Number(node.attrs.width));
        const width = Number.isFinite(w) && w > 0 ? ` width="${w}"` : "";
        return `<img src="${escapeHtml(src)}" alt="${alt}"${title}${width}>`;
      }
      case "table":
        return `<table><tbody>${serializeChildren(node)}</tbody></table>`;
      case "chart":
        // Read-only render: a labelled placeholder until the chart block ships its own renderer.
        return `<figure class="simpledoc-chart" data-kind="${escapeHtml(String(node.attrs.kind ?? "bar"))}"><figcaption>Chart: ${escapeHtml(String(node.attrs.title ?? ""))}</figcaption></figure>`;
      case "tableRow":
        return `<tr>${serializeChildren(node)}</tr>`;
      case "tableHeader":
        return `<th${alignStyle(node)}>${serializeChildren(node)}</th>`;
      case "tableCell":
        return `<td${alignStyle(node)}>${serializeChildren(node)}</td>`;
      case "text":
        return renderMarks(node.text ?? "", node.marks as never);
      default:
        return serializeChildren(node);
    }
  }
  doc.forEach((child) => out.push(renderNode(child)));
  return out.join("\n");
}

/* ─────────────────────────── public API ────────────────────────── */

export interface DocToMarkdownOptions {
  /**
   * Write heading `sid`/`headline`, table `tid` and chart `cid` as `ss`
   * HTML comments so a later `markdownToDoc` restores them. Off by
   * default: the default output is what readers (Moe, exports, share)
   * have always seen, with no comments in it.
   */
  ids?: boolean;
}

/** ProseMirror JSON -> Markdown. */
export function docToMarkdown(json: SimpleDocJSON, opts: DocToMarkdownOptions = {}): string {
  const node = schema.nodeFromJSON(json);
  emitIds = !!opts.ids;
  try {
    return serializer.serialize(node, { tightLists: true });
  } finally {
    emitIds = false;
  }
}

/** Markdown -> ProseMirror JSON. Never throws on malformed input; a
 *  parse that produces nothing yields an empty document. */
export function markdownToDoc(md: string): SimpleDocJSON {
  let json: SimpleDocJSON;
  try {
    const node = parser.parse(md ?? "");
    json = node.toJSON() as SimpleDocJSON;
  } catch {
    return emptyDocJSON();
  }
  promoteTaskLists(json as unknown as JSONNode);
  // Re-validate through the schema so downstream consumers get a
  // guaranteed-valid document (task promotion edits raw JSON).
  try {
    return schema.nodeFromJSON(json).toJSON() as SimpleDocJSON;
  } catch {
    return json;
  }
}

/** ProseMirror JSON -> plain text (block nodes newline-separated). */
export function docToPlainText(json: SimpleDocJSON): string {
  const node = schema.nodeFromJSON(json);
  const lines: string[] = [];
  node.forEach((child) => collectText(child, lines));
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function collectText(node: PMNode, lines: string[]): void {
  if (node.isTextblock) {
    lines.push(node.textContent);
    return;
  }
  if (node.type.name === "horizontalRule") {
    lines.push("");
    return;
  }
  if (node.childCount === 0) return;
  const before = lines.length;
  node.forEach((child) => collectText(child, lines));
  // Separate block groups (lists, blockquotes, tables) with a blank line.
  if (lines.length > before && node.type.name !== "listItem" && node.type.name !== "taskItem") {
    lines.push("");
  }
}

/**
 * The document's word count, the one counter for the editor's foot and Moe's lines about the report: every word of
 * its text, headings and table cells included, the managed Sources list left out (it is links, not writing).
 */
export function wordCount(json: SimpleDocJSON): number {
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const sources = layoutOf(blocks).sections.filter((s) => s.isSources);
  const body = blocks.filter((_, i) => !sources.some((s) => i >= s.start && i < s.subtreeEnd));
  const text = docToPlainText({ ...json, content: body } as SimpleDocJSON);
  const matches = text.match(/\S+/g);
  return matches ? matches.length : 0;
}
