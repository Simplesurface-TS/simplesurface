/**
 * "Chart that table" — a chart block for a table already in the report. No model: code reads the table and writes the
 * block, so the chart's numbers are the table's and its `tableId` is the table's id (the editor, the Word writer and
 * the slides all draw the chart from that table; nothing is typed twice).
 *
 * The rule is one the report already keeps: a figure with no source is not in it. A table whose plotted rows do not
 * all carry a citation is not charted, and the line says which row has none. This module only plans; the engine writes
 * (filing/engine.ts fileChart), so undo, the version and the "Filed" line work as for any filing.
 */
import {
  chartSpecFromTable,
  isChartError,
  layoutOf,
  parseNumericCell,
  tableCaption,
  type DocMap,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { partNumber, samePart, whereOf } from "../update/outline.js";

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

export type ChartKind = "bar" | "line" | "pie";

/** What the analyst's words picked out: a part, a table by its caption or a column, a kind of chart, a title. */
export type ChartAsk = {
  part?: string | null;
  table?: string | null;
  kind?: ChartKind | null;
  title?: string | null;
};

export type ChartPlan = {
  ok: true;
  /** The section the table is in, the hash the write re-checks, and its name as the analyst reads it. */
  sid: string;
  hash: string;
  where: string;
  tid: string;
  /** The block to append, as Markdown (a ```chart fence holding its settings). */
  markdown: string;
  kind: ChartKind;
  title: string;
  /** The categories and series the chart will draw: the table's own cells, read once more. */
  categories: string[];
  series: { name: string; values: (number | null)[] }[];
};

export type NoChart = { ok: false; line: string };

const CITATION = /\[\d{1,4}(?:\s*,\s*\d{1,4})*\]/;

const textOf = (n: JNode): string =>
  n.type === "text"
    ? (n.text ?? "")
    : (n.content ?? []).map(textOf).join(n.type === "paragraph" ? "" : " ");

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const bare = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A table in the report with where it sits. */
type Found = {
  sid: string;
  tid: string;
  table: JNode;
  caption: string | null;
  charted: boolean;
};

function tablesOf(json: SimpleDocJSON): Found[] {
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const layout = layoutOf(blocks as never);
  const charted = new Set(
    blocks.flatMap((b) =>
      b.type === "chart" && typeof b.attrs?.tableId === "string" ? [b.attrs.tableId] : []
    )
  );
  const out: Found[] = [];
  for (const span of layout.sections) {
    if (span.isSources || !span.sid) continue;
    for (let i = span.start + 1; i < span.ownEnd; i++) {
      const b = blocks[i]!;
      const tid = b.attrs?.tid;
      if (b.type !== "table" || typeof tid !== "string" || !tid) continue;
      out.push({
        sid: span.sid,
        tid,
        table: b,
        caption: tableCaption((blocks[i - 1] ?? null) as never),
        charted: charted.has(tid),
      });
    }
  }
  return out;
}

/** Years, quarters and fiscal years as labels: a line over time reads better than bars. */
const PERIOD_LABEL =
  /^(?:(?:19|20)\d{2}[EF]?|Q[1-4]\s?'?\d{0,4}|FY\s?'?\d{2,4}[EF]?|H[12]\s?\d{0,4})$/i;

function kindFor(
  categories: string[],
  series: { values: (number | null)[] }[],
  unit: string | null
) {
  if (categories.length >= 3 && categories.every((c) => PERIOD_LABEL.test(c.trim()))) return "line";
  const only = series.length === 1 ? series[0]!.values : null;
  if (only && only.length >= 2 && only.length <= 8 && only.every((v) => v !== null && v >= 0)) {
    const sum = only.reduce<number>((a, v) => a + (v ?? 0), 0);
    // Parts of one whole: per cents adding up to about 100.
    if (unit === "%" && sum >= 98 && sum <= 102) return "pie";
  }
  return "bar";
}

/** Which table the analyst means, from what they said; `null` with the reason when it is not one table. */
function pick(found: Found[], ask: ChartAsk, map: DocMap): Found | string {
  let pool = found;
  const part = clean(ask.part ?? "");
  if (part) {
    const n = /^(?:part\s*)?(\d+)$/i.exec(part)?.[1];
    const inPart = pool.filter((f) => {
      const s = map.sections.find((x) => x.sid === f.sid);
      if (!s) return false;
      return n
        ? partNumber(s.title) === Number(n) || s.number === n || s.number.startsWith(`${n}.`)
        : samePart(part, s.title) || bare(s.title).includes(bare(part));
    });
    if (!inPart.length) return `The simpledoc has no table in "${part}".`;
    pool = inPart;
  }
  const hint = bare(clean(ask.table ?? ""));
  if (hint) {
    const words = hint.split(" ").filter((w) => w.length > 2);
    const score = (f: Found) => {
      const hay = bare(
        `${f.caption ?? ""} ${textOf((f.table.content ?? [])[0] ?? { type: "text", text: "" })}`
      );
      return words.filter((w) => hay.includes(w)).length;
    };
    const best = Math.max(0, ...pool.map(score));
    if (best > 0) pool = pool.filter((f) => score(f) === best);
  }
  // "That table" is the newest one: the last in the report that has no chart yet.
  const open = pool.filter((f) => !f.charted);
  if (!open.length)
    return pool.length === 1
      ? "That table already has a chart."
      : "Every table in the simpledoc already has a chart.";
  return open[open.length - 1]!;
}

/** The plan for one chart, or the one plain line saying why there is none. */
export function planChart(
  doc: { json: SimpleDocJSON; map: DocMap },
  ask: ChartAsk = {}
): ChartPlan | NoChart {
  const found = tablesOf(doc.json);
  if (!found.length) return { ok: false, line: "The simpledoc has no table to chart." };
  const chosen = pick(found, ask, doc.map);
  if (typeof chosen === "string") return { ok: false, line: chosen };
  const section = doc.map.sections.find((s) => s.sid === chosen.sid);
  if (!section) return { ok: false, line: "That table's part is no longer in the simpledoc." };
  const where = whereOf(section);

  const spec = chartSpecFromTable(chosen.table, { kind: ask.kind ?? undefined }, chosen.caption);
  if (isChartError(spec))
    return {
      ok: false,
      line:
        spec.code === "no-numbers"
          ? `Nothing was charted: the table in ${where} has no numbers to draw.`
          : `Nothing was charted: the table in ${where} is too small to draw (it needs a header row, a row of data and two columns).`,
    };

  // Every figure the chart draws is a row of this table, and a row with a figure carries a citation. A chart is a
  // second way to read the table, never a way to show a figure the table does not source.
  const rows = ((chosen.table.content ?? []) as JNode[]).filter((r) => r.type === "tableRow");
  const plotted = rows.slice(1).flatMap((r) => {
    const cells = r.content ?? [];
    const label = clean(textOf(cells[spec.labelCol] ?? { type: "text", text: "" })).replace(
      CITATION,
      ""
    );
    const hasNumber = spec.valueCols.some((c) =>
      parseNumericCell(textOf(cells[c] ?? { type: "text", text: "" }))
    );
    return hasNumber ? [{ label: clean(label), cited: CITATION.test(textOf(r)) }] : [];
  });
  // A trailing "Total" row is not drawn (chart-data.ts), so it needs no source here either.
  const last = plotted[plotted.length - 1];
  if (plotted.length > 2 && last && /^(?:grand\s+)?total$/i.test(last.label)) plotted.pop();
  const unsourced = plotted.filter((p) => !p.cited);
  if (unsourced.length)
    return {
      ok: false,
      line:
        unsourced.length === plotted.length
          ? `Nothing was charted: the figures in the table in ${where} have no source, and a chart would show them as if they had one.`
          : `Nothing was charted: ${unsourced.length === 1 ? "one row" : `${unsourced.length} rows`} of the table in ${where} (${unsourced
              .slice(0, 3)
              .map((u) => `"${u.label}"`)
              .join(", ")}) ${unsourced.length === 1 ? "has" : "have"} no source.`,
    };

  const kind: ChartKind = ask.kind ?? kindFor(spec.categories, spec.series, spec.unit);
  const title =
    clean(ask.title ?? "") ||
    spec.title ||
    clean(section.title.replace(/^\d+(?:\.\d+)*\s*[·.)-]?\s*/, ""));
  const settings = {
    tableId: chosen.tid,
    kind,
    title,
    labelCol: spec.labelCol,
    valueCols: spec.valueCols,
  };
  return {
    ok: true,
    sid: chosen.sid,
    hash: section.hash,
    where,
    tid: chosen.tid,
    markdown: `\`\`\`chart\n${JSON.stringify(settings)}\n\`\`\``,
    kind,
    title,
    categories: spec.categories,
    series: spec.series,
  };
}
