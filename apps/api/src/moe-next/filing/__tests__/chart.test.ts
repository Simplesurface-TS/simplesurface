/**
 * "Chart that table" (item 13): a table whose figures carry citations becomes a chart block whose values are the
 * table's and whose tableId is the table's id; a table without sources is not charted, with one plain line why.
 */
import { describe, expect, it } from "vitest";
import { chartSpecFromDoc, type DocMap, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { fileChart, undoPlan } from "../engine.js";
import { planChart } from "../chart.js";
import { putAsk } from "../../put-in-report.js";
import { DOC, yReport } from "./helpers.js";

const SOURCES = [
  "## Sources",
  "",
  "1. [IEA Global EV Outlook](https://www.iea.org/r) — https://www.iea.org/r",
  "2. [BNEF EV Outlook](https://about.bnef.com/r) — https://about.bnef.com/r",
].join("\n");

const report = (table: string, extra = "") =>
  [
    "# EV Market Report",
    "",
    "Electric cars are a fast-growing share of new-car sales.",
    "",
    "## 1 · Market size",
    "",
    "The global EV market reached $18.2B in 2025 [1].",
    "",
    table,
    extra,
    "## 2 · Players",
    "",
    "To come",
    "",
    SOURCES,
    "",
  ].join("\n");

const CITED = [
  "Share of new-car sales by powertrain, 2025",
  "",
  "| Powertrain | Share of sales |",
  "| --- | --- |",
  "| Battery electric | 62% [1] |",
  "| Plug-in hybrid | 28% [2] |",
  "| Fuel cell | 10% [2] |",
  "",
].join("\n");

const UNCITED = CITED.replace("[1]", "").replace(/\[2\]/g, "");
const HALF_CITED = CITED.replace("28% [2]", "28%");

async function chartIt(r: ReturnType<typeof yReport>, ask = {}) {
  const loaded = await r.port.load(DOC);
  if (!loaded.ok) throw new Error("load");
  return fileChart({
    filingId: "fil-chart",
    threadId: "t",
    documentId: DOC,
    docTitle: "EV Market Report",
    doc: { json: loaded.json, map: loaded.map, analystEdited: [], title: loaded.title },
    ask,
    port: r.port,
  });
}

type Block = { type: string; attrs?: Record<string, unknown> };
const blocksOf = (json: SimpleDocJSON) =>
  ((json as { content?: Block[] }).content ?? []) as Block[];

describe("chart that table, in the report", () => {
  it("a table with a citation on every row becomes a chart of the table's own numbers", async () => {
    const r = yReport(report(CITED));
    const made = await chartIt(r);
    expect(made.stored).not.toBeNull();
    const filing = made.stored!.filing;
    expect(filing.entries).toMatchObject([
      { kind: "added_to_part", where: "1 · Market size", holds: "a chart" },
    ]);

    const blocks = blocksOf(r.json());
    const table = blocks.find((b) => b.type === "table")!;
    const chart = blocks.find((b) => b.type === "chart")!;
    // The chart points at the table by its id, and the table is in the same document.
    expect(chart.attrs?.tableId).toBeTruthy();
    expect(chart.attrs?.tableId).toBe(table.attrs?.tid);
    expect(chart.attrs).toMatchObject({ kind: "pie", valueCols: [1], labelCol: 0 });
    expect(chart.attrs?.title).toBe("Share of new-car sales by powertrain, 2025");

    // The numbers it draws are the table's, with every source the table cites.
    const spec = chartSpecFromDoc(r.json(), String(chart.attrs?.cid));
    expect(spec).toMatchObject({
      categories: ["Battery electric", "Plug-in hybrid", "Fuel cell"],
      series: [{ name: "Share of sales", values: [62, 28, 10] }],
      sourceNs: [1, 2],
    });

    // The report's map lists the chart under its table, and the filing's mark lets Undo take it out.
    const map = (await r.port.load(DOC)) as { ok: true; map: DocMap };
    const section = map.map.sections.find((s) => s.title.includes("Market size"))!;
    expect(section.charts).toMatchObject([{ tableId: table.attrs?.tid }]);
    expect(r.marked("fil-chart")).toBe(1);
    const undone = await r.port.undoFiling(DOC, undoPlan(made.stored!));
    expect(undone).toMatchObject({ ok: true });
    expect(blocksOf(r.json()).some((b) => b.type === "chart")).toBe(false);
  });

  it("the chart lands directly under its table, not at the end of the part; Undo takes back only the chart", async () => {
    const r = yReport(report(CITED, "The closing paragraph of the part, after the table.\n"));
    const before = r.md();
    const made = await chartIt(r);
    expect(made.stored).not.toBeNull();
    const kinds = blocksOf(r.json()).map((b) => b.type);
    const table = kinds.indexOf("table");
    expect(kinds[table + 1]).toBe("chart");
    // The part's closing paragraph is after the chart.
    expect(kinds.slice(table + 2, table + 3)).toEqual(["paragraph"]);
    const chart = blocksOf(r.json()).find((b) => b.type === "chart")!;
    const tbl = blocksOf(r.json()).find((b) => b.type === "table")!;
    expect(chart.attrs?.tableId).toBe(tbl.attrs?.tid);
    // Only the chart is new to the part: it alone carries the filing's mark.
    expect(r.marked("fil-chart")).toBe(1);
    const undone = await r.port.undoFiling(DOC, undoPlan(made.stored!));
    expect(undone).toMatchObject({ ok: true });
    expect(r.md()).toBe(before);
  });

  it("a table with no citations is not charted: one plain line, the report is unchanged", async () => {
    const r = yReport(report(UNCITED));
    const before = r.md();
    const made = await chartIt(r);
    expect(made.stored).toBeNull();
    expect((made as { line: string }).line).toBe(
      "Nothing was charted: the figures in the table in 1 · Market size have no source, and a chart would show them as if they had one."
    );
    expect(r.md()).toBe(before);
    expect(r.writes).toHaveLength(0);
  });

  it("one row without a source names the row", async () => {
    const r = yReport(report(HALF_CITED));
    const made = await chartIt(r);
    expect(made.stored).toBeNull();
    expect((made as { line: string }).line).toBe(
      'Nothing was charted: one row of the table in 1 · Market size ("Plug-in hybrid") has no source.'
    );
  });

  it("charts the table the analyst names, and not one that has a chart already", async () => {
    const second = [
      "Sales by region, 2025",
      "",
      "| Region | Sales (M) |",
      "| --- | --- |",
      "| China | 11.3 [1] |",
      "| Europe | 3.2 [2] |",
      "",
    ].join("\n");
    const r = yReport(report(CITED, second));
    const first = await chartIt(r, { table: "region" });
    expect(first.stored).not.toBeNull();
    const charts = blocksOf(r.json()).filter((b) => b.type === "chart");
    expect(charts).toHaveLength(1);
    expect(charts[0]!.attrs).toMatchObject({ kind: "bar", title: "Sales by region, 2025" });

    // "That table" next is the one still without a chart.
    const next = await chartIt(r, { kind: "bar" });
    expect(next.stored).not.toBeNull();
    expect(blocksOf(r.json()).filter((b) => b.type === "chart")).toHaveLength(2);

    const again = await chartIt(r);
    expect(again.stored).toBeNull();
    expect((again as { line: string }).line).toBe(
      "Every table in the simpledoc already has a chart."
    );
  });

  it("a report with no table says so", async () => {
    const r = yReport(report("Share by powertrain is in the next part.\n"));
    const loaded = await r.port.load(DOC);
    if (!loaded.ok) throw new Error("load");
    expect(planChart(loaded)).toEqual({ ok: false, line: "The simpledoc has no table to chart." });
  });

  it("the tool's chart argument is read as a chart ask, never alongside content", () => {
    expect(putAsk({ chart: { part: "1", kind: "pie", title: "Mix" } })).toEqual({
      kind: "chart",
      ask: { part: "1", table: null, kind: "pie", title: "Mix" },
    });
    expect(putAsk({ chart: {} })).toMatchObject({ kind: "chart" });
    expect(putAsk({ chart: {}, content: "A paragraph." })).toMatchObject({ kind: "wrong" });
  });
});
