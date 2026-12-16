import { describe, expect, it } from "vitest";
import {
  chartSpecFromDoc,
  chartSpecFromTable,
  isChartError,
  parseNumericCell,
  tableCaption,
} from "../chart-data.js";

type J = { type: string; attrs?: Record<string, unknown>; content?: J[]; text?: string };

const text = (t: string): J[] => (t ? [{ type: "text", text: t }] : []);
const para = (t: string): J => ({ type: "paragraph", content: text(t) });
const cell = (t: string, header = false): J => ({
  type: header ? "tableHeader" : "tableCell",
  content: [para(t)],
});
const table = (tid: string, rows: string[][]): J => ({
  type: "table",
  attrs: { tid },
  content: rows.map((r, i) => ({ type: "tableRow", content: r.map((c) => cell(c, i === 0)) })),
});
const doc = (...content: J[]): J => ({ type: "doc", content });
const chart = (attrs: Record<string, unknown>): J => ({
  type: "chart",
  attrs: { cid: "c1", tableId: "t1", kind: "bar", title: "", labelCol: 0, valueCols: [], ...attrs },
});

describe("parseNumericCell", () => {
  const v = (s: string) => parseNumericCell(s)?.value;
  it("reads plain numbers, commas and decimals", () => {
    expect(v("42")).toBe(42);
    expect(v("1,234")).toBe(1234);
    expect(v("1,234,567.89")).toBe(1234567.89);
    expect(v(".5")).toBe(0.5);
    expect(v("  7 ")).toBe(7);
  });
  it("reads percentages and keeps the % unit", () => {
    expect(parseNumericCell("12%")).toEqual({ value: 12, unit: "%" });
    expect(parseNumericCell("4.5 %")).toEqual({ value: 4.5, unit: "%" });
  });
  it("reads currency symbols, codes and scales", () => {
    expect(parseNumericCell("$16.1B")).toEqual({ value: 16.1e9, unit: "$" });
    expect(parseNumericCell("€340M")).toEqual({ value: 340e6, unit: "€" });
    expect(parseNumericCell("₹4,200 crore")).toEqual({ value: 4200 * 1e7, unit: "₹" });
    expect(parseNumericCell("USD 3 bn")).toEqual({ value: 3e9, unit: "$" });
    expect(parseNumericCell("Rs. 5 lakh")).toEqual({ value: 5e5, unit: "₹" });
    expect(v("12k")).toBe(12000);
    expect(v("340M")).toBe(340e6);
    expect(v("1.2B")).toBe(1.2e9);
    expect(v("2.5 trillion")).toBe(2.5e12);
  });
  it("reads negatives: minus, typographic minus, brackets", () => {
    expect(v("-3.4")).toBe(-3.4);
    expect(v("−3.4")).toBe(-3.4);
    expect(v("(3.4)")).toBe(-3.4);
    expect(parseNumericCell("($3.4M)")).toEqual({ value: -3.4e6, unit: "$" });
    expect(parseNumericCell("-$5")).toEqual({ value: -5, unit: "$" });
    expect(v("(−3)")).toBe(-3);
  });
  it("ignores a trailing citation or footnote mark", () => {
    expect(v("12.3 [4]")).toBe(12.3);
    expect(v("$5B [1, 2]")).toBe(5e9);
    expect(v("7*")).toBe(7);
  });
  it("returns null for gaps, text and ranges", () => {
    for (const s of [
      "",
      " ",
      "n/a",
      "N/A",
      "—",
      "–",
      "-",
      "TBD",
      "10–12",
      "10-12",
      "1.2.3",
      "abc",
      "12 units",
    ]) {
      expect(parseNumericCell(s), s).toBeNull();
    }
  });
  it("reads an approximation sign", () => {
    expect(v("~12")).toBe(12);
    expect(v("≈ 1,000")).toBe(1000);
  });
});

describe("chartSpecFromTable", () => {
  const t = table("t1", [
    ["Year", "Revenue ($M)", "Margin"],
    ["2022", "120", "12%"],
    ["2023", "150.5 [3]", "14%"],
    ["2024", "n/a", "(2%)"],
  ]);

  it("plots every mostly-numeric column when none is chosen", () => {
    const spec = chartSpecFromTable(t, { kind: "line", title: "Growth" });
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.kind).toBe("line");
    expect(spec.title).toBe("Growth");
    expect(spec.categories).toEqual(["2022", "2023", "2024"]);
    expect(spec.series).toEqual([
      { name: "Revenue ($M)", values: [120, 150.5, null] },
      { name: "Margin", values: [12, 14, -2] },
    ]);
    expect(spec.sourceNs).toEqual([3]);
  });

  it("honours labelCol and valueCols, and the unit comes from the cells", () => {
    const spec = chartSpecFromTable(t, { labelCol: 0, valueCols: [2] });
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.series.map((s) => s.name)).toEqual(["Margin"]);
    expect(spec.unit).toBe("%");
  });

  it("takes the unit from a header hint when the cells carry none", () => {
    const spec = chartSpecFromTable(t, { valueCols: [1] });
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.unit).toBe("$M");
  });

  it("falls back to defaults for a bad kind or out-of-range columns", () => {
    const spec = chartSpecFromTable(t, { kind: "radar", labelCol: 9, valueCols: [7, 1, 1] });
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.kind).toBe("bar");
    expect(spec.categories).toEqual(["2022", "2023", "2024"]);
    expect(spec.series.map((s) => s.name)).toEqual(["Revenue ($M)"]);
  });

  it("drops blank rows and a trailing Total row", () => {
    const spec = chartSpecFromTable(
      table("t1", [
        ["Region", "Sales"],
        ["North", "10"],
        ["", ""],
        ["South", "20"],
        ["East", "30"],
        ["Total", "60"],
      ])
    );
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.categories).toEqual(["North", "South", "East"]);
    expect(spec.series[0]!.values).toEqual([10, 20, 30]);
  });

  it("collects citation numbers from cells and the caption, not into labels", () => {
    const spec = chartSpecFromTable(
      table("t1", [
        ["Segment [7]", "Share"],
        ["A [2]", "60%"],
        ["B", "40% [5]"],
      ]),
      {},
      "Market share by segment [1, 9]"
    );
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.sourceNs).toEqual([1, 2, 5, 7, 9]);
    expect(spec.categories).toEqual(["A", "B"]);
    expect(spec.title).toBe("Market share by segment");
  });

  it("errors on a missing table, a header-only table and a table with no numbers", () => {
    expect(chartSpecFromTable(null)).toMatchObject({ code: "no-table" });
    expect(chartSpecFromTable(table("t1", [["A", "B"]]))).toMatchObject({ code: "empty" });
    expect(
      chartSpecFromTable(
        table("t1", [
          ["A", "B"],
          ["x", "y"],
        ])
      )
    ).toMatchObject({ code: "no-numbers" });
  });
});

describe("chartSpecFromDoc", () => {
  const t1 = table("t1", [
    ["Year", "Sales"],
    ["2023", "$1.5B"],
    ["2024", "$2B"],
  ]);

  it("finds the chart by cid and its table by tid, with the caption above the table", () => {
    const d = doc(para("Sales by year [4]"), t1, chart({ kind: "pie", title: "Sales" }));
    const spec = chartSpecFromDoc(d, "c1");
    if (isChartError(spec)) throw new Error(spec.error);
    expect(spec.kind).toBe("pie");
    expect(spec.title).toBe("Sales");
    expect(spec.unit).toBe("$");
    expect(spec.series[0]!.values).toEqual([1.5e9, 2e9]);
    expect(spec.sourceNs).toEqual([4]);
  });

  it("finds a chart and a table nested in other blocks", () => {
    const d = doc({ type: "blockquote", content: [t1, chart({})] });
    expect(isChartError(chartSpecFromDoc(d, "c1"))).toBe(false);
  });

  it("says so when the table was deleted or the chart is gone", () => {
    expect(chartSpecFromDoc(doc(chart({})), "c1")).toMatchObject({
      code: "no-table",
      error: "The table this chart used was deleted.",
    });
    expect(chartSpecFromDoc(doc(chart({ tableId: null })), "c1")).toMatchObject({
      code: "no-table",
    });
    expect(chartSpecFromDoc(doc(t1), "c1")).toMatchObject({ code: "no-chart" });
    expect(chartSpecFromDoc(null, "c1")).toMatchObject({ code: "no-chart" });
  });

  it("does not use a long paragraph above the table as a caption", () => {
    expect(tableCaption(para("x".repeat(200)))).toBeNull();
    expect(tableCaption(para("Short"))).toBe("Short");
    expect(tableCaption(null)).toBeNull();
  });
});
