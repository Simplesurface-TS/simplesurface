// One parse of the report text for every writer, through the same markdown parser simple.docs use, so a Word file,
// a PDF and a spreadsheet made from one answer show the same structure.
import { markdownToDoc } from "@simplesurface/simpledoc";

export interface RMark {
  /** "bold" | "italic" | "strike" | "code" | "link" | "underline" … — handle unknown marks as plain text. */
  type: string;
  attrs?: { href?: string | null } & Record<string, unknown>;
}

/**
 * A node of the parsed report (ProseMirror JSON). Types seen in reports: doc, heading (attrs.level 1–4), paragraph,
 * text (with marks), hardBreak, bulletList, orderedList (attrs.start), listItem, taskList, taskItem (attrs.checked),
 * blockquote, codeBlock, horizontalRule, image (attrs.src, attrs.alt), table, tableRow, tableHeader, tableCell.
 * A writer must render any other type as the plain text it contains, never drop it silently.
 */
export interface RNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RNode[];
  text?: string;
  marks?: RMark[];
}

export function parseReport(markdown: string): RNode {
  return markdownToDoc(markdown) as RNode;
}

/** The plain text inside a node, marks dropped; hard breaks become "\n". */
export function textOf(node: RNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  const parts = (node.content ?? []).map(textOf);
  // Block children (paragraphs in a cell or list item) are separated by a newline.
  const blocky = (node.content ?? []).some((c) => c.type !== "text" && c.type !== "hardBreak");
  return parts.join(blocky ? "\n" : "");
}

/** The href of a text node's link mark, if any. */
export function linkOf(node: RNode): string | null {
  const link = node.marks?.find((m) => m.type === "link");
  const href = link?.attrs?.href;
  return typeof href === "string" && href ? href : null;
}

/** A citation mark is a link whose text is "[n]" (one number). Returns n, else null. */
export function citationNumber(node: RNode): number | null {
  if (node.type !== "text" || !linkOf(node)) return null;
  const m = /^\[(\d{1,4})\]$/.exec((node.text ?? "").trim());
  return m ? Number(m[1]) : null;
}

/** Every citation number inside a node, in order, without repeats. */
export function citationNumbers(node: RNode): number[] {
  const out: number[] = [];
  const walk = (n: RNode) => {
    const c = citationNumber(n);
    if (c !== null && !out.includes(c)) out.push(c);
    for (const child of n.content ?? []) walk(child);
  };
  walk(node);
  return out;
}

export interface ReportTable {
  /** The text of the nearest heading above the table, or null. Good for sheet names and captions. */
  heading: string | null;
  /** The header row's cells when the first row is made of tableHeader cells, else null. */
  header: RNode[] | null;
  /** The body rows; each cell is a tableCell (or tableHeader) node. Rows may have different lengths. */
  rows: RNode[][];
}

/** Every table in the report, in reading order, with the heading above it. */
export function tablesOf(doc: RNode): ReportTable[] {
  const tables: ReportTable[] = [];
  let heading: string | null = null;
  const walk = (n: RNode) => {
    if (n.type === "heading") heading = textOf(n).trim() || heading;
    if (n.type === "table") {
      const rows = (n.content ?? [])
        .filter((r) => r.type === "tableRow")
        .map((r) => r.content ?? []);
      const first = rows[0];
      const hasHeader = !!first && first.length > 0 && first.every((c) => c.type === "tableHeader");
      tables.push({
        heading,
        header: hasHeader ? first! : null,
        rows: hasHeader ? rows.slice(1) : rows,
      });
      return;
    }
    for (const child of n.content ?? []) walk(child);
  };
  walk(doc);
  return tables;
}
