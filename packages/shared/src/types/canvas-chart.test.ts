import { describe, expect, it } from "vitest";
import type { CitationCellData, TableColumn, TableRow } from "./canvas.js";
import { chartFromTable, sourceLine } from "./canvas-chart.js";

const col = (id: string, name: string, type: TableColumn["type"] = "text"): TableColumn => ({
  id,
  name,
  type,
});
const cite = (n: number, host: string): CitationCellData => ({
  sourceId: `src-${n}`,
  sourceUrl: `https://www.${host}/page`,
  sourceTitle: `${host} page`,
  rank: n,
  excerpt: "A passage that must not travel into the chart.",
});
const row = (
  id: string,
  cells: Record<string, string>,
  citations?: Record<string, CitationCellData>
): TableRow => ({ id, cells, ...(citations ? { citations } : {}) });

describe("chartFromTable", () => {
  it("draws columns for categories, one series per number column", () => {
    const res = chartFromTable({
      columns: [col("co", "Company"), col("rev", "Revenue (USD bn)", "currency")],
      rows: [
        row("1", { co: "Zepto", rev: "3.5" }),
        row("2", { co: "Blinkit", rev: "$4.1" }),
        row("3", { co: "Instamart", rev: "n/a" }),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.chart.kind).toBe("bar");
    expect(res.chart.series).toEqual([
      {
        name: "Revenue (USD bn)",
        values: [
          { x: "Zepto", y: 3.5e9 },
          { x: "Blinkit", y: 4.1e9 },
        ],
      },
    ]);
    expect(res.chart.yAxisLabel).toBe("USD");
  });

  it("draws a line, oldest first, when the points are periods", () => {
    const res = chartFromTable({
      columns: [col("yr", "Year"), col("v", "Users (m)")],
      rows: [
        row("1", { yr: "FY2024", v: "12" }),
        row("2", { yr: "FY2022", v: "8" }),
        row("3", { yr: "FY2023", v: "10" }),
      ],
    });
    expect(res.ok && res.chart.kind).toBe("line");
    expect(res.ok && res.chart.series[0]!.values.map((p) => p.x)).toEqual([
      "FY2022",
      "FY2023",
      "FY2024",
    ]);
  });

  it("keeps the analyst's order and draws columns for a short quarterly run", () => {
    const res = chartFromTable({
      columns: [col("q", "Quarter"), col("v", "Orders")],
      rows: [row("1", { q: "Q1 FY24", v: "5" }), row("2", { q: "Q2 FY24", v: "7" })],
    });
    expect(res.ok && res.chart.kind).toBe("bar");
    const longer = chartFromTable({
      columns: [col("q", "Quarter"), col("v", "Orders")],
      rows: [
        row("1", { q: "Q1 FY24", v: "5" }),
        row("2", { q: "Q2 FY24", v: "7" }),
        row("3", { q: "Q3 FY24", v: "9" }),
      ],
    });
    expect(longer.ok && longer.chart.kind).toBe("line");
  });

  it("draws one line per row when the column headings are periods", () => {
    const res = chartFromTable({
      columns: [
        col("co", "Company"),
        col("a", "2024", "currency"),
        col("b", "2022", "currency"),
        col("c", "2023", "currency"),
      ],
      rows: [
        row("1", { co: "Zepto", a: "30", b: "10", c: "20" }),
        row("2", { co: "Blinkit", a: "50", b: "25", c: "" }),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.chart.kind).toBe("line");
    expect(res.chart.series.map((s) => s.name)).toEqual(["Zepto", "Blinkit"]);
    expect(res.chart.series[0]!.values.map((p) => p.x)).toEqual(["2022", "2023", "2024"]);
    expect(res.chart.series[1]!.values.map((p) => p.x)).toEqual(["2022", "2024"]);
  });

  it("leaves out a column that counts something else, and says so", () => {
    const res = chartFromTable({
      columns: [
        col("co", "Company"),
        col("rev", "Revenue (USD m)", "currency"),
        col("sh", "Share (%)", "percentage"),
      ],
      rows: [
        row("1", { co: "A", rev: "10", sh: "40%" }),
        row("2", { co: "B", rev: "20", sh: "60%" }),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.chart.series.map((s) => s.name)).toEqual(["Revenue (USD m)"]);
    expect(res.note).toContain("Share (%)");
  });

  it("draws exactly the columns Moe names, and refuses ones that are not there", () => {
    const table = {
      columns: [
        col("co", "Company"),
        col("rev", "Revenue (USD m)", "currency"),
        col("sh", "Share (%)", "percentage"),
      ],
      rows: [row("1", { co: "A", rev: "10", sh: "40%" })],
    };
    const only = chartFromTable(table, { y: ["sh"], kind: "pie" });
    expect(only.ok && only.chart.series.map((s) => s.name)).toEqual(["Share (%)"]);
    expect(only.ok && only.chart.kind).toBe("pie");
    const bad = chartFromTable(table, { y: ["nope"] });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.message).toContain("nope");
  });

  it("says why there is nothing to chart", () => {
    expect(chartFromTable({ columns: [col("a", "A")], rows: [] })).toEqual({
      ok: false,
      message: "The table has no rows to chart.",
    });
    const words = chartFromTable({
      columns: [col("a", "Name"), col("b", "Notes")],
      rows: [row("1", { a: "x", b: "about five" })],
    });
    expect(words.ok).toBe(false);
  });

  it("carries the table's sources: the cells drawn and the row source columns, once each", () => {
    const res = chartFromTable({
      columns: [
        col("co", "Company"),
        col("rev", "Revenue (USD m)", "currency"),
        col("src", "Source", "citation"),
      ],
      rows: [
        row("1", { co: "A", rev: "10" }, { rev: cite(1, "statista.com") }),
        row("2", { co: "B", rev: "20" }, { src: cite(2, "imf.org") }),
        row("3", { co: "C", rev: "30" }, { rev: cite(3, "statista.com") }),
        row("4", { co: "D", rev: "n/a" }, { rev: cite(4, "ignored.com") }),
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.chart.sources.map((s) => s.sourceUrl)).toEqual([
      "https://www.statista.com/page",
      "https://www.imf.org/page",
    ]);
    expect(res.chart.sources.map((s) => s.rank)).toEqual([1, 2]);
    expect(res.chart.sources.every((s) => s.excerpt === undefined)).toBe(true);
    expect(res.chart.sourceCitation).toBe("Sources: statista.com, imf.org");
  });

  it("has no source line when the table cites nothing", () => {
    const res = chartFromTable({
      columns: [col("a", "Name"), col("b", "Count")],
      rows: [row("1", { a: "x", b: "4" })],
    });
    expect(res.ok && res.chart.sourceCitation).toBeUndefined();
    expect(res.ok && res.chart.sources).toEqual([]);
  });
});

describe("sourceLine", () => {
  it("names one source, several, and counts the rest", () => {
    expect(sourceLine([])).toBeUndefined();
    expect(sourceLine([cite(1, "a.com")])).toBe("Source: a.com");
    expect(sourceLine([1, 2, 3, 4, 5, 6].map((n) => cite(n, `s${n}.com`)))).toBe(
      "Sources: s1.com, s2.com, s3.com, s4.com and 2 more"
    );
  });
});
