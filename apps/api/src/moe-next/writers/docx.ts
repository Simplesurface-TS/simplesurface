// Word writer (#49). Turns the report text of a simple.doc (or a checked answer) into a .docx that opens cleanly in
// Microsoft Word and LibreOffice: title, headings, paragraphs with bold/italic/links, lists, tables with a styled header
// row and borders, citations as superscript numbers that jump to a numbered Sources list, native charts, and pictures
// (docx-image.ts: read through the caller's `readImage`, a line in place of any that cannot be read).
//
// No Word library: fflate (already a dependency) zips the parts and this file writes the XML. The `docx` npm package
// has no charts, so the chart parts would have been hand-written into its zip anyway; a hand-written package keeps one
// way of building every part and adds nothing to scan for vulnerabilities.
import { zipSync } from "fflate";
import { stripCheckNotes } from "../filing/check-notes.js";
import { citationNumber, linkOf, parseReport, textOf, type RMark, type RNode } from "./parse.js";
import {
  MAX_WRITE_BYTES,
  WRITTEN_MIME,
  type FileWriter,
  type WriteInput,
  type WriteResult,
  type ReportImage,
} from "./types.js";
import { NS, REL, XML_DECL, esc, safeHref, utf8 } from "./docx-xml.js";
import {
  BORDER,
  HEADER_FILL,
  appXml,
  coreXml,
  footerXml,
  numberingXml,
  settingsXml,
  stylesXml,
} from "./docx-parts.js";
import { chartDrawingXml, chartRelsXml, chartXml, workbookBytes } from "./docx-chart.js";
import {
  IMAGE_EXT,
  IMAGE_LEFT_OUT,
  fitEmu,
  imageDrawingXml,
  imageSrcsOf,
  pixelSize,
  resolveImages,
} from "./docx-image.js";
import {
  chartSpecFromTable,
  isChartError,
  tableCaption,
  type ChartSpec,
} from "@simplesurface/simpledoc";

type ChartSpecFn = typeof chartSpecFromTable;

/** The text width of an A4 page with 2.54 cm margins, in twentieths of a point. */
const TEXT_WIDTH = 9026;
/** Refuse input this large before building anything (it could not fit under MAX_WRITE_BYTES anyway). */
const MAX_MARKDOWN_CHARS = 25_000_000;

interface RunStyle {
  b?: boolean;
  i?: boolean;
  strike?: boolean;
  u?: boolean;
  code?: boolean;
  link?: boolean;
  cite?: boolean;
}

interface Opts {
  /** Paragraph style for plain paragraphs: Quote, TableText … */
  style?: string;
  /** Bold every run (header cells). */
  bold?: boolean;
  /** Alignment for paragraphs (table cells). */
  align?: "right" | "center";
  /** Left indent in twentieths of a point (continuation paragraphs inside a list item). */
  indent?: number;
  /** Wrap a paragraph's content in this bookmark (Sources entries). */
  bookmark?: string;
}

class Build {
  readonly rels: string[] = [];
  private readonly linkIds = new Map<string, string>();
  private nextRel = 10;
  private nextBookmark = 1;
  private nextDocPr = 1;
  readonly numbered: { numId: number; ilvl: number; start: number }[] = [];
  readonly charts: { spec: ChartSpec }[] = [];
  /** Media parts, in order: word/media/image{n}.{ext}. One per distinct picture, however often it appears. */
  readonly media: { ext: string; bytes: Uint8Array }[] = [];
  private readonly mediaRel = new Map<string, string>();
  /** Pictures read before the body is written (resolveImages); null = could not be included. */
  images = new Map<string, ReportImage | null>();
  /** Pictures left out, each with a line in its place. */
  imagesLeftOut = 0;
  /** Citation numbers that have an entry in the Sources list (so the link can jump to it). */
  sourceNs = new Set<number>();
  /** Spoken to the user: what was left out or changed. */
  readonly notes: string[] = [];

  constructor(
    private readonly doc: RNode,
    private readonly chartSpec: ChartSpecFn
  ) {}

  /* ───────── relationships ───────── */

  linkRel(url: string): string {
    let id = this.linkIds.get(url);
    if (!id) {
      id = `rId${this.nextRel++}`;
      this.linkIds.set(url, id);
      this.rels.push(
        `<Relationship Id="${id}" Type="${REL.hyperlink}" Target="${esc(url)}" TargetMode="External"/>`
      );
    }
    return id;
  }

  chartRel(n: number): string {
    const id = `rId${this.nextRel++}`;
    this.rels.push(`<Relationship Id="${id}" Type="${REL.chart}" Target="charts/chart${n}.xml"/>`);
    return id;
  }

  private imageRel(src: string, img: ReportImage): string {
    let id = this.mediaRel.get(src);
    if (!id) {
      id = `rId${this.nextRel++}`;
      this.mediaRel.set(src, id);
      const ext = IMAGE_EXT[img.mimeType]!;
      this.media.push({ ext, bytes: img.bytes });
      this.rels.push(
        `<Relationship Id="${id}" Type="${REL.image}" Target="media/image${this.media.length}.${ext}"/>`
      );
    }
    return id;
  }

  /** A picture as one run: the drawing, or an italic line when it could not be included. */
  imageRun(node: RNode): string {
    const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
    const img = this.images.get(src) ?? null;
    if (!img) {
      this.imagesLeftOut++;
      return this.run(IMAGE_LEFT_OUT, { i: true });
    }
    const rid = this.imageRel(src, img);
    const id = this.nextDocPr++;
    const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt.trim() : "";
    const title = typeof node.attrs?.title === "string" ? node.attrs.title.trim() : "";
    const drawing = imageDrawingXml(
      rid,
      id,
      `Picture ${id}`,
      alt || title,
      fitEmu(pixelSize(img), img.displayWidthPx)
    );
    return `<w:r>${drawing}</w:r>`;
  }

  /* ───────── runs ───────── */

  private rpr(s: RunStyle): string {
    const parts: string[] = [];
    if (s.cite) parts.push(`<w:rStyle w:val="Citation"/>`);
    else if (s.link) parts.push(`<w:rStyle w:val="Hyperlink"/>`);
    else if (s.code) parts.push(`<w:rStyle w:val="InlineCode"/>`);
    if (s.b) parts.push(`<w:b/><w:bCs/>`);
    if (s.i) parts.push(`<w:i/><w:iCs/>`);
    if (s.strike) parts.push(`<w:strike/>`);
    if (s.u && !s.link) parts.push(`<w:u w:val="single"/>`);
    return parts.length ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
  }

  /** One run of text; line breaks inside the text become <w:br/>, tabs become <w:tab/>. */
  private run(textValue: string, s: RunStyle): string {
    const pr = this.rpr(s);
    const pieces: string[] = [];
    textValue.split("\n").forEach((line, li) => {
      if (li > 0) pieces.push(`<w:br/>`);
      line.split("\t").forEach((seg, ti) => {
        if (ti > 0) pieces.push(`<w:tab/>`);
        if (seg) pieces.push(`<w:t xml:space="preserve">${esc(seg)}</w:t>`);
      });
    });
    if (!pieces.length) return "";
    return `<w:r>${pr}${pieces.join("")}</w:r>`;
  }

  private styleOf(marks: RMark[] | undefined, base: RunStyle): RunStyle {
    const s = { ...base };
    for (const m of marks ?? []) {
      if (m.type === "bold") s.b = true;
      else if (m.type === "italic") s.i = true;
      else if (m.type === "strike") s.strike = true;
      else if (m.type === "underline") s.u = true;
      else if (m.type === "code") s.code = true;
    }
    return s;
  }

  /** A citation: a superscript number linking to its Sources entry, or to the cited address when there is no list. */
  private citation(n: number, href: string | null, withComma: boolean): string {
    const style: RunStyle = { cite: true };
    const comma = withComma ? this.run(",", style) : "";
    const label = this.run(String(n), style);
    if (this.sourceNs.has(n)) {
      return `${comma}<w:hyperlink w:anchor="src_${n}" w:history="1">${label}</w:hyperlink>`;
    }
    const safe = href ? safeHref(href) : null;
    return safe
      ? `${comma}<w:hyperlink r:id="${this.linkRel(safe)}" w:history="1">${label}</w:hyperlink>`
      : `${comma}${label}`;
  }

  /** The inline content of a paragraph, heading or cell. */
  inline(nodes: RNode[] | undefined, base: RunStyle = {}): string {
    const out: string[] = [];
    const kids = nodes ?? [];
    let lastWasCite = false;
    for (let i = 0; i < kids.length; i++) {
      const node = kids[i]!;
      if (node.type === "text") {
        const cite = citationNumber(node);
        if (cite !== null) {
          out.push(this.citation(cite, linkOf(node), lastWasCite));
          lastWasCite = true;
          continue;
        }
        lastWasCite = false;
        const href = linkOf(node);
        const safe = href ? safeHref(href) : null;
        if (!safe) {
          out.push(this.run(node.text ?? "", this.styleOf(node.marks, base)));
          continue;
        }
        // One hyperlink for a run of neighbouring text nodes with the same link (bold half-way through a link).
        const group: string[] = [];
        let j = i;
        while (j < kids.length) {
          const k = kids[j]!;
          if (k.type !== "text" || linkOf(k) !== href || citationNumber(k) !== null) break;
          group.push(this.run(k.text ?? "", this.styleOf(k.marks, { ...base, link: true })));
          j++;
        }
        i = j - 1;
        out.push(
          `<w:hyperlink r:id="${this.linkRel(safe)}" w:history="1">${group.join("")}</w:hyperlink>`
        );
        continue;
      }
      lastWasCite = false;
      if (node.type === "hardBreak") out.push(`<w:r><w:br/></w:r>`);
      else if (node.type === "image") out.push(this.imageRun(node));
      else out.push(this.run(textOf(node), base));
    }
    return out.join("");
  }

  /* ───────── blocks ───────── */

  private p(pstyle: string | null, content: string, extra = "", opts: Opts = {}): string {
    const ppr =
      (pstyle ? `<w:pStyle w:val="${pstyle}"/>` : "") +
      extra +
      (opts.indent ? `<w:ind w:left="${opts.indent}"/>` : "") +
      (opts.align ? `<w:jc w:val="${opts.align}"/>` : "");
    let body = content;
    if (opts.bookmark) {
      const id = this.nextBookmark++;
      body = `<w:bookmarkStart w:id="${id}" w:name="${opts.bookmark}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;
    }
    return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ""}${body}</w:p>`;
  }

  private paragraph(node: RNode, opts: Opts): string {
    const content = this.inline(node.content, { b: opts.bold });
    return this.p(opts.style ?? null, content, "", opts);
  }

  headingXml(node: RNode, isTitle: boolean): string {
    const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 4);
    const style = isTitle ? "Title" : `Heading${level}`;
    return this.p(style, this.inline(node.content));
  }

  blocks(nodes: RNode[] | undefined, opts: Opts = {}): string {
    return (nodes ?? []).map((n) => this.block(n, opts)).join("");
  }

  private block(node: RNode, opts: Opts): string {
    switch (node.type) {
      case "paragraph":
        return this.paragraph(node, opts);
      case "heading":
        return this.headingXml(node, false);
      case "bulletList":
      case "orderedList":
      case "taskList":
        return this.list(node, 0, opts);
      case "blockquote":
        return this.blocks(node.content, { ...opts, style: "Quote" });
      case "codeBlock": {
        const lines = textOf(node).replace(/\n$/, "").split("\n");
        return lines.map((l) => this.p("Code", this.run(l, {}))).join("");
      }
      case "horizontalRule":
        return `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${BORDER}"/></w:pBdr></w:pPr></w:p>`;
      case "table":
        return this.table(node);
      case "chart":
        return this.chart(node);
      case "image":
        return this.p(null, this.imageRun(node), "", { ...opts, align: "center" });
      default: {
        // Any other node: its text, never dropped silently.
        const t = textOf(node).trim();
        return t ? this.p(opts.style ?? null, this.run(t, { b: opts.bold }), "", opts) : "";
      }
    }
  }

  /* ───────── lists ───────── */

  private list(node: RNode, depth: number, opts: Opts, inSources = false): string {
    const ilvl = Math.min(depth, 8);
    const ordered = node.type === "orderedList";
    const task = node.type === "taskList";
    const start = ordered ? Math.max(1, Math.floor(Number(node.attrs?.start) || 1)) : 1;
    let numId = 1;
    if (ordered) {
      numId = this.numbered.length + 2;
      this.numbered.push({ numId, ilvl, start });
    }
    const out: string[] = [];
    (node.content ?? []).forEach((item, idx) => {
      const taskMark = task ? (item.attrs?.checked ? "☑ " : "☐ ") : "";
      const kids = item.content ?? [];
      let first = true;
      const numPr = task
        ? ""
        : `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`;
      const left = 720 + ilvl * 360;
      const bookmark = inSources && ordered ? `src_${start + idx}` : undefined;
      if (!kids.length) out.push(this.p("ListParagraph", "", numPr));
      kids.forEach((child) => {
        if (child.type === "paragraph") {
          const content =
            (first ? this.run(taskMark, {}) : "") + this.inline(child.content, { b: opts.bold });
          if (first) {
            out.push(
              this.p("ListParagraph", content, numPr, {
                bookmark,
                indent: task ? left - 360 : undefined,
              })
            );
          } else {
            out.push(this.p("ListParagraph", content, "", { indent: left }));
          }
          first = false;
        } else if (
          child.type === "bulletList" ||
          child.type === "orderedList" ||
          child.type === "taskList"
        ) {
          if (first) {
            out.push(this.p("ListParagraph", "", numPr, { bookmark }));
            first = false;
          }
          out.push(this.list(child, depth + 1, opts));
        } else {
          out.push(this.block(child, opts));
          first = false;
        }
      });
    });
    return out.join("");
  }

  /** Every ordered list under the Sources heading is a Sources list: its items are bookmarked src_N. */
  sourcesList(node: RNode): string {
    return this.list(node, 0, {}, true);
  }

  /* ───────── tables ───────── */

  private table(node: RNode): string {
    const rows = (node.content ?? []).filter((r) => r.type === "tableRow");
    if (!rows.length) return "";
    const cellsOf = (r: RNode) =>
      (r.content ?? []).filter((c) => c.type === "tableCell" || c.type === "tableHeader");
    const grid = rows.map(cellsOf);
    const cols = Math.max(1, ...grid.map((r) => r.reduce((n, c) => n + spanOf(c), 0)));

    // Column widths follow the text: a wide note column gets room, a "Q1" column does not.
    const weights = Array.from({ length: cols }, () => 6);
    const numeric = Array.from({ length: cols }, () => ({ n: 0, all: 0 }));
    grid.forEach((cells, ri) => {
      let col = 0;
      for (const c of cells) {
        const span = spanOf(c);
        const t = textOf(c).replace(/\s+/g, " ").trim();
        if (span === 1 && col < cols) {
          weights[col] = Math.max(weights[col]!, Math.min(Math.max(t.length, 6), 40));
          const isHeader = ri === 0 && cells.every((x) => x.type === "tableHeader");
          if (!isHeader && t) {
            numeric[col]!.all++;
            if (NUMERIC.test(t)) numeric[col]!.n++;
          }
        }
        col += span;
      }
    });
    const total = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => Math.max(600, Math.floor((w / total) * TEXT_WIDTH)));
    const scale = TEXT_WIDTH / widths.reduce((a, b) => a + b, 0);
    const colW = widths.map((w) => Math.floor(w * scale));
    const alignRight = numeric.map((x) => x.all > 0 && x.n * 2 >= x.all);

    const trs = grid.map((cells) => {
      const isHeader = cells.length > 0 && cells.every((c) => c.type === "tableHeader");
      let col = 0;
      const tcs: string[] = [];
      for (const c of cells) {
        const span = Math.min(spanOf(c), Math.max(1, cols - col));
        const w = colW.slice(col, col + span).reduce((a, b) => a + b, 0);
        const header = isHeader || c.type === "tableHeader";
        const align = alignRight[col] && span === 1 ? ("right" as const) : undefined;
        let inner = this.blocks(c.content, { style: "TableText", bold: header, align });
        if (!inner || !inner.endsWith("</w:p>"))
          inner += `<w:p><w:pPr><w:pStyle w:val="TableText"/></w:pPr></w:p>`;
        tcs.push(
          `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}` +
            (header ? `<w:shd w:val="clear" w:color="auto" w:fill="${HEADER_FILL}"/>` : "") +
            `<w:vAlign w:val="${header ? "bottom" : "top"}"/></w:tcPr>${inner}</w:tc>`
        );
        col += span;
      }
      // Short rows are padded so every row has the same number of columns.
      while (col < cols) {
        tcs.push(
          `<w:tc><w:tcPr><w:tcW w:w="${colW[col]}" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:pStyle w:val="TableText"/></w:pPr></w:p></w:tc>`
        );
        col++;
      }
      return `<w:tr><w:trPr><w:cantSplit/>${isHeader ? "<w:tblHeader/>" : ""}</w:trPr>${tcs.join("")}</w:tr>`;
    });

    return (
      `<w:tbl><w:tblPr><w:tblStyle w:val="ReportTable"/><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      `<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
      `<w:tblGrid>${colW.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${trs.join("")}</w:tbl>` +
      // A paragraph after a table: Word needs one, and it keeps two tables from merging into one.
      `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>`
    );
  }

  /* ───────── charts ───────── */

  private tableById = new Map<string, { table: RNode; caption: string | null }>();
  indexTables(): void {
    const walk = (n: RNode) => {
      const kids = n.content ?? [];
      kids.forEach((c, i) => {
        if (c.type === "table" && typeof c.attrs?.tid === "string") {
          this.tableById.set(c.attrs.tid, { table: c, caption: tableCaption(kids[i - 1] ?? null) });
        }
        walk(c);
      });
    };
    walk(this.doc);
  }

  private chart(node: RNode): string {
    const tableId = typeof node.attrs?.tableId === "string" ? node.attrs.tableId : null;
    const hit = tableId ? this.tableById.get(tableId) : undefined;
    const spec = this.chartSpec(hit?.table ?? null, node.attrs ?? {}, hit?.caption ?? null);
    if (isChartError(spec)) {
      this.notes.push(`A chart was left out: ${spec.error.replace(/\.$/, "")}.`);
      return "";
    }
    // A pie shows parts of one whole: negative values cannot be drawn, so the numbers go in a table instead.
    if (spec.kind === "pie" && spec.series[0]!.values.some((v) => v !== null && v < 0)) {
      return this.chartAsTable(spec);
    }
    const clean: ChartSpec = {
      ...spec,
      series: spec.series.map((s) => ({
        ...s,
        values: s.values.map((v) => (v !== null && Number.isFinite(v) ? v : null)),
      })),
    };
    this.charts.push({ spec: clean });
    const n = this.charts.length;
    const rid = this.chartRel(n);
    const title = clean.title || `${clean.kind} chart`;
    const descr = `${title}. ${clean.series.map((s) => s.name).join(", ")} by ${clean.categories.slice(0, 6).join(", ")}${clean.categories.length > 6 ? "…" : ""}.`;
    const drawing = chartDrawingXml(rid, this.nextDocPr++, `Chart ${n}`, descr);
    let out = this.p(null, `<w:r>${drawing}</w:r>`, `<w:keepNext/>`, { align: "center" });
    if (clean.sourceNs.length) {
      const refs = clean.sourceNs.map((c, i) => this.citation(c, null, i > 0)).join("");
      out += this.p("Caption", this.run("Source: ", {}) + refs);
    }
    return out;
  }

  /** The fallback when a chart cannot be drawn: its numbers as a captioned table. */
  private chartAsTable(spec: ChartSpec): string {
    this.notes.push(
      `A chart is a table in the DOCX file: "${spec.title || "chart"}" has negative values a pie cannot show.`
    );
    const cell = (type: string, text: string) =>
      ({
        type,
        content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
      }) as RNode;
    const fmt = (v: number | null) => (v === null ? "" : String(v));
    const rows: RNode[] = [
      {
        type: "tableRow",
        content: [cell("tableHeader", ""), ...spec.series.map((s) => cell("tableHeader", s.name))],
      },
      ...spec.categories.map((c, i) => ({
        type: "tableRow",
        content: [
          cell("tableCell", c),
          ...spec.series.map((s) => cell("tableCell", fmt(s.values[i] ?? null))),
        ],
      })),
    ];
    return (
      this.p(
        "Caption",
        this.run(`Chart data: ${spec.title || "chart"}`, { b: true }),
        "<w:keepNext/>"
      ) + this.table({ type: "table", content: rows })
    );
  }
}

const NUMERIC =
  /^[(−+-]?\s*[$€£₹¥]?\s*[−+-]?\d[\d,]*(?:\.\d+)?\s*(?:%|[kKmMbB]n?|x|pp)?\)?(?:\s*\[\d{1,4}\])*$/;

function spanOf(cell: RNode): number {
  const s = Math.floor(Number(cell.attrs?.colspan) || 1);
  return s >= 1 && s <= 50 ? s : 1;
}

const isSourcesHeading = (n: RNode) =>
  n.type === "heading" && /^\s*sources\s*:?\s*$/i.test(textOf(n));

/** What buildDocx needs beyond the input; tests pass a small size limit or their own chart reader. */
export interface DocxOptions {
  maxBytes?: number;
  chartSpec?: ChartSpecFn;
}

export async function buildDocx(
  input: WriteInput,
  options: DocxOptions = {}
): Promise<WriteResult> {
  const maxBytes = options.maxBytes ?? MAX_WRITE_BYTES;
  if (input.markdown.length > MAX_MARKDOWN_CHARS) {
    return { ok: false, reason: "This simpledoc is too large to make as a DOCX file." };
  }
  try {
    // The figure check's notes stay on the report page and in the chat; a file for a client carries the words only.
    const stripped = stripCheckNotes(input.markdown);
    const doc = parseReport(stripped.markdown);
    const top = doc.content ?? [];
    const b = new Build(doc, options.chartSpec ?? chartSpecFromTable);
    b.indexTables();
    b.images = await resolveImages(imageSrcsOf(doc), input.readImage);

    // The Sources entries (every ordered list under a "Sources" heading) are known before the body is written, so a
    // citation anywhere in the text can link to its entry.
    const sourceLists = new Set<RNode>();
    let inSources = false;
    for (const n of top) {
      if (n.type === "heading") inSources = isSourcesHeading(n);
      else if (inSources && n.type === "orderedList") {
        sourceLists.add(n);
        const start = Math.max(1, Math.floor(Number(n.attrs?.start) || 1));
        (n.content ?? []).forEach((_, i) => b.sourceNs.add(start + i));
      }
    }

    const body: string[] = [];
    const first = top[0];
    const startsWithTitle = first?.type === "heading" && Number(first.attrs?.level) === 1;
    if (startsWithTitle) body.push(b.headingXml(first!, true));
    else if (input.title.trim()) {
      body.push(
        `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${esc(input.title.trim())}</w:t></w:r></w:p>`
      );
    }
    for (const n of top.slice(startsWithTitle ? 1 : 0)) {
      body.push(sourceLists.has(n) ? b.sourcesList(n) : b.blocks([n]));
    }

    const sect =
      `<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/>` +
      `<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
    const documentXml =
      XML_DECL +
      `<w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="${NS.wp}" xmlns:a="${NS.a}" xmlns:c="${NS.c}" xmlns:pic="${NS.pic}"><w:body>${body.join("")}${sect}</w:body></w:document>`;

    const relsXml =
      XML_DECL +
      `<Relationships xmlns="${NS.rels}">` +
      `<Relationship Id="rId1" Type="${REL.styles}" Target="styles.xml"/>` +
      `<Relationship Id="rId2" Type="${REL.numbering}" Target="numbering.xml"/>` +
      `<Relationship Id="rId3" Type="${REL.footer}" Target="footer1.xml"/>` +
      `<Relationship Id="rId4" Type="${REL.settings}" Target="settings.xml"/>` +
      b.rels.join("") +
      `</Relationships>`;

    const files: Record<string, Uint8Array> = {
      "[Content_Types].xml": utf8(
        XML_DECL +
          `<Types xmlns="${NS.ct}">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Default Extension="xlsx" ContentType="${WRITTEN_MIME.xlsx}"/>` +
          [...new Set(b.media.map((m) => m.ext))]
            .map((ext) => `<Default Extension="${ext}" ContentType="image/${ext}"/>`)
            .join("") +
          `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
          `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
          `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
          `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
          b.charts
            .map(
              (_, i) =>
                `<Override PartName="/word/charts/chart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
            )
            .join("") +
          `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
          `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
          `</Types>`
      ),
      "_rels/.rels": utf8(
        XML_DECL +
          `<Relationships xmlns="${NS.rels}">` +
          `<Relationship Id="rId1" Type="${REL.officeDocument}" Target="word/document.xml"/>` +
          `<Relationship Id="rId2" Type="${REL.coreProps}" Target="docProps/core.xml"/>` +
          `<Relationship Id="rId3" Type="${REL.extProps}" Target="docProps/app.xml"/>` +
          `</Relationships>`
      ),
      "word/document.xml": utf8(documentXml),
      "word/_rels/document.xml.rels": utf8(relsXml),
      "word/styles.xml": utf8(stylesXml()),
      "word/numbering.xml": utf8(numberingXml(b.numbered)),
      "word/settings.xml": utf8(settingsXml()),
      "word/footer1.xml": utf8(footerXml()),
      "docProps/core.xml": utf8(coreXml(input.title, new Date())),
      "docProps/app.xml": utf8(appXml()),
    };
    b.media.forEach(({ ext, bytes }, i) => {
      files[`word/media/image${i + 1}.${ext}`] = bytes;
    });
    b.charts.forEach(({ spec }, i) => {
      const n = i + 1;
      const workbook = `Microsoft_Excel_Sheet${n}.xlsx`;
      files[`word/charts/chart${n}.xml`] = utf8(chartXml(spec));
      files[`word/charts/_rels/chart${n}.xml.rels`] = utf8(chartRelsXml(workbook));
      files[`word/embeddings/${workbook}`] = workbookBytes(spec);
    });

    if (b.imagesLeftOut) {
      b.notes.push(
        b.imagesLeftOut === 1
          ? "1 image could not be included."
          : `${b.imagesLeftOut} images could not be included.`
      );
    }
    const bytes = zipSync(files, { level: 6 });
    // Loaded here, not at the top: index.ts imports this file, and a top-level import back would be a cycle.
    const { fileNameFor } = await import("./index.js");
    const fileName = fileNameFor(input.title, "docx");
    if (bytes.length > maxBytes) {
      return { ok: false, reason: "This simpledoc is too large to make as a DOCX file." };
    }
    return {
      ok: true,
      bytes,
      fileName,
      mimeType: WRITTEN_MIME.docx,
      ...(b.notes.length ? { note: b.notes.join(" ") } : {}),
      ...(stripped.notes ? { checkNotes: stripped.notes } : {}),
    };
  } catch {
    return { ok: false, reason: "The DOCX file couldn't be made. Try again." };
  }
}

export const writeDocx: FileWriter = (input) => buildDocx(input);
