/**
 * simple.docs — chart data. Pure and DOM-free.
 *
 * A `chart` block (schema: ./nodes) draws a table in the same document.
 * This file turns that table into the numbers a chart needs, so the
 * browser (SVG) and the Word builder (native Word chart) read one
 * derivation:
 *
 *   chartSpecFromDoc(docJson, cid)          the chart block `cid` + its table
 *   chartSpecFromTable(table, attrs, cap?)  one table + chart settings
 *   parseNumericCell(text)                  one cell -> number (+ unit)
 *
 * Numbers are read the way an analyst reads them: "1,234", "12%", "$16.1B",
 * "₹4,200 crore", "340M", "12k", "(3.4)" (negative), "−3.4". A cell that is
 * not a number ("n/a", "—", "10–12", "") is `null` — a gap, never a zero.
 * Values are in true units ("1.2B" -> 1_200_000_000); `unit` keeps the
 * symbol for the axis ("$", "₹", "%"). A cell's trailing citation marker
 * ("12.3 [4]") is ignored for the value and collected in `sourceNs`.
 */
import { textOf, type JNode } from "./map.js";
import { CHART_KINDS, type ChartKind } from "./nodes.js";

export interface ChartSeries {
  name: string;
  values: (number | null)[];
}

export interface ChartSpec {
  kind: ChartKind;
  title: string;
  categories: string[];
  series: ChartSeries[];
  /** Resolved column indexes (header row = row 0): the label column and one per series. */
  labelCol: number;
  valueCols: number[];
  /** "$", "₹", "%", … read from the cells (else from a "(…)" in the header); null when there is none. */
  unit: string | null;
  /** Citation numbers ([n]) in the table's cells and its caption, ascending. */
  sourceNs: number[];
}

export type ChartSpecError = {
  error: string;
  /** Stable code for callers that branch: the chart or its table is missing, or no numbers to plot. */
  code: "no-chart" | "no-table" | "no-numbers" | "empty";
};

/** The chart settings stored on the `chart` node (see ChartAttrs in ./nodes). */
export interface ChartTableAttrs {
  kind?: unknown;
  title?: unknown;
  labelCol?: unknown;
  valueCols?: unknown;
}

export const isChartError = (r: ChartSpec | ChartSpecError): r is ChartSpecError => "error" in r;

/* ───────────────────────── numbers ───────────────────────────────── */

const CURRENCY = "$€£₹¥";
const SCALES: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  lakh: 1e5,
  lakhs: 1e5,
  m: 1e6,
  mn: 1e6,
  mm: 1e6,
  million: 1e6,
  crore: 1e7,
  crores: 1e7,
  cr: 1e7,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
  t: 1e12,
  tn: 1e12,
  trillion: 1e12,
};
const CODES: Record<string, string> = {
  USD: "$",
  US$: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
  RS: "₹",
  "RS.": "₹",
  JPY: "¥",
};
const SCALE_WORDS = Object.keys(SCALES)
  .sort((a, b) => b.length - a.length)
  .join("|");

/** [prefix][sign][number][scale][%|suffix], every part optional but the number. */
const CELL_RE = new RegExp(
  `^(?<cur>[${CURRENCY}]|US\\$|USD|EUR|GBP|INR|JPY|Rs\\.?)?\\s*` +
    `(?<sign>[-+−–]?)\\s*(?<cur2>[${CURRENCY}])?\\s*` +
    `(?<num>\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+)` +
    `\\s*(?<scale>${SCALE_WORDS})?\\s*(?<pct>%|pp|percent)?$`,
  "i"
);

const CITE_ANY_RE = /\[\d{1,4}(?:\s*,\s*\d{1,4})*\]/g;
/** Footnote marks that trail a figure in analyst tables. */
const MARK_TAIL_RE = /[*†‡§]+$/;

export interface ParsedNumber {
  value: number;
  /** "$", "₹", "%", … or null. */
  unit: string | null;
}

/** One cell of text -> a number, or null when it is not one. Never throws. */
export function parseNumericCell(raw: string): ParsedNumber | null {
  let s = raw.replace(CITE_ANY_RE, " ").trim().replace(MARK_TAIL_RE, "").trim();
  if (!s) return null;
  s = s.replace(/^[~≈]\s*/, "").replace(/^(?:approx\.?|c\.|about)\s+/i, "");
  let negative = false;
  // Accounting negative: (3.4), ($3.4), (3.4%).
  const paren = /^\(\s*(.+?)\s*\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1]!;
  }
  const m = CELL_RE.exec(s);
  if (!m?.groups) return null;
  const g = m.groups as Record<string, string | undefined>;
  let value = Number((g.num ?? "").replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  // toPrecision drops float noise: 16.1 * 1e9 is 16100000000.000002 otherwise.
  if (g.scale) value = Number((value * (SCALES[g.scale.toLowerCase()] ?? 1)).toPrecision(12));
  // A leading minus, a typographic minus or an en-dash sign, or accounting brackets: negative once.
  if (negative || g.sign === "-" || g.sign === "−" || g.sign === "–") value = -value;
  let unit: string | null = null;
  const cur = g.cur ?? g.cur2;
  if (cur) unit = CODES[cur.toUpperCase()] ?? cur;
  else if (g.pct) unit = "%";
  return { value: Object.is(value, -0) ? 0 : value, unit };
}

/* ───────────────────────── tables ────────────────────────────────── */

const cellText = (cell: JNode): string => textOf(cell).replace(/\s+/g, " ").trim();

const citeNumbers = (text: string, into: Set<number>): void => {
  const re = /\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    for (const part of m[1]!.split(",")) {
      const n = Number(part.trim());
      if (n >= 1) into.add(n);
    }
  }
};

const withoutCites = (s: string): string =>
  s
    .replace(CITE_ANY_RE, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .trim();

const isIndex = (n: unknown, width: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n < width;

const TOTAL_RE = /^(?:grand\s+)?total$/i;

/** A "($M)" / "(%)" / "(USD bn)" hint in a header cell. */
function headerUnit(header: string): string | null {
  const m = /\(([^()]{1,10})\)\s*$/.exec(header);
  const hint = m?.[1]?.trim();
  if (!hint || /\d{3,}/.test(hint)) return null;
  return CODES[hint.toUpperCase()] ?? hint;
}

/**
 * One table + chart settings -> the data to plot.
 *
 * The first row is the header. `labelCol` (default 0) gives the
 * categories; `valueCols` the series — when it is empty or out of range,
 * every other column that is mostly numbers is plotted. Blank rows and a
 * trailing "Total" row are left out (a total would dwarf the parts).
 * `caption` is the short paragraph above the table, read only for its
 * citation numbers and as the title when the chart has none.
 */
export function chartSpecFromTable(
  table: unknown,
  attrs: ChartTableAttrs = {},
  caption?: string | null
): ChartSpec | ChartSpecError {
  const t = table as JNode | null;
  if (!t || t.type !== "table") {
    return { error: "The table this chart used was deleted.", code: "no-table" };
  }
  const rows = (t.content ?? []).filter((r) => r.type === "tableRow");
  const grid = rows.map((r) => (r.content ?? []).map(cellText));
  const width = Math.max(0, ...grid.map((r) => r.length));
  if (grid.length < 2 || width < 2) {
    return {
      error: "This table needs a header row, at least one row of data, and two columns.",
      code: "empty",
    };
  }

  const kind: ChartKind = (CHART_KINDS as readonly string[]).includes(String(attrs.kind))
    ? (attrs.kind as ChartKind)
    : "bar";
  const labelCol = isIndex(attrs.labelCol, width) ? attrs.labelCol : 0;

  let body = grid.slice(1);
  const parsed = body.map((r) =>
    Array.from({ length: width }, (_, c) => parseNumericCell(r[c] ?? ""))
  );

  const valueCols: number[] = Array.isArray(attrs.valueCols)
    ? [
        ...new Set((attrs.valueCols as unknown[]).filter((n): n is number => isIndex(n, width))),
      ].filter((n) => n !== labelCol)
    : [];
  if (valueCols.length === 0) {
    for (let c = 0; c < width; c++) {
      if (c === labelCol) continue;
      const filled = body.filter((r) => (r[c] ?? "") !== "").length;
      const numeric = parsed.filter((r) => r[c] !== null).length;
      if (numeric > 0 && numeric * 2 >= filled) valueCols.push(c);
    }
  }

  // Drop blank rows, and a trailing Total row.
  let keep = body.map((r, i) => ({
    r,
    p: parsed[i]!,
    blank: !(r[labelCol] ?? "") && valueCols.every((c) => parsed[i]![c] === null),
  }));
  keep = keep.filter((k) => !k.blank);
  if (keep.length > 2 && TOTAL_RE.test(withoutCites(keep[keep.length - 1]!.r[labelCol] ?? ""))) {
    keep = keep.slice(0, -1);
  }
  body = keep.map((k) => k.r);

  const header = grid[0]!;
  const series: ChartSeries[] = valueCols.map((c, i) => ({
    name: withoutCites(header[c] ?? "") || `Series ${i + 1}`,
    values: keep.map((k) => k.p[c]?.value ?? null),
  }));
  if (series.length === 0 || series.every((s) => s.values.every((v) => v === null))) {
    return { error: "No numbers found in the columns this chart plots.", code: "no-numbers" };
  }

  // The unit: the most common symbol among the plotted cells, else a "(…)" hint in a header.
  const tally = new Map<string, number>();
  for (const k of keep) {
    for (const c of valueCols) {
      const u = k.p[c]?.unit;
      if (u) tally.set(u, (tally.get(u) ?? 0) + 1);
    }
  }
  let unit: string | null = null;
  let best = 0;
  for (const [u, n] of tally) {
    if (n > best) {
      unit = u;
      best = n;
    }
  }
  if (!unit) {
    const hints = valueCols.map((c) => headerUnit(header[c] ?? ""));
    if (hints[0] && hints.every((h) => h === hints[0])) unit = hints[0];
  }

  const sources = new Set<number>();
  for (const r of grid) for (const cell of r) citeNumbers(cell, sources);
  if (caption) citeNumbers(caption, sources);

  const cleanCaption = caption ? withoutCites(caption) : "";
  const title =
    typeof attrs.title === "string" && attrs.title.trim() ? attrs.title.trim() : cleanCaption;

  return {
    kind,
    title,
    categories: keep.map((k) => withoutCites(k.r[labelCol] ?? "")),
    series,
    labelCol,
    valueCols,
    unit,
    sourceNs: [...sources].sort((a, b) => a - b),
  };
}

/** Header texts of a table (first row), for column pickers. */
export function tableColumns(table: unknown): string[] {
  const rows = ((table as JNode | null)?.content ?? []).filter((r) => r.type === "tableRow");
  return (rows[0]?.content ?? []).map((c) => withoutCites(cellText(c)));
}

/* ───────────────────────── document ──────────────────────────────── */

/** Every block with its parent's child list, so the paragraph just before a table can be found. */
function findBlock(
  nodes: JNode[],
  match: (n: JNode) => boolean
): { node: JNode; prev: JNode | null } | null {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (match(n)) return { node: n, prev: nodes[i - 1] ?? null };
    if (n.type === "paragraph" || n.type === "heading" || n.type === "text") continue;
    if (n.type === "table" || n.type === "codeBlock") continue;
    const hit = n.content ? findBlock(n.content, match) : null;
    if (hit) return hit;
  }
  return null;
}

/** The short paragraph right before a table (<= 160 chars), as the document map reads it. */
export function tableCaption(prev: JNode | null): string | null {
  if (!prev || prev.type !== "paragraph") return null;
  const text = textOf(prev).trim();
  return text && text.length <= 160 ? text : null;
}

/** The chart block `cid` in a document (ProseMirror JSON) and the table it draws, as a ChartSpec. */
export function chartSpecFromDoc(docJson: unknown, cid: string): ChartSpec | ChartSpecError {
  const blocks = (docJson as { content?: JNode[] } | null)?.content;
  if (!Array.isArray(blocks))
    return { error: "This chart is not in the document.", code: "no-chart" };
  const chart = findBlock(blocks, (n) => n.type === "chart" && n.attrs?.cid === cid);
  if (!chart) return { error: "This chart is not in the document.", code: "no-chart" };
  const tableId = chart.node.attrs?.tableId;
  const hit =
    typeof tableId === "string" && tableId
      ? findBlock(blocks, (n) => n.type === "table" && n.attrs?.tid === tableId)
      : null;
  if (!hit) return { error: "The table this chart used was deleted.", code: "no-table" };
  return chartSpecFromTable(hit.node, chart.node.attrs ?? {}, tableCaption(hit.prev));
}
