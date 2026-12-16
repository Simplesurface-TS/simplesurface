/**
 * Slides: a chart from a sourced table keeps a fact for every value (item 13). The block's values are refs to the
 * table's own cells and each has its fact, so verifyFacts and labelFailures pass on it.
 */
import { describe, expect, it } from "vitest";
import { checkSlide } from "../checks.js";
import { labelFailures, verifyFacts } from "../claims.js";
import { buildPptx } from "../pptx.js";
import { slidesXml } from "./fake-model.js";
import { readFacts } from "../facts.js";
import { chartFromTable, sourcedTable } from "../table-chart.js";

const facts = readFacts({
  title: "Coffee in India",
  sources: [
    {
      id: "R1",
      title: "1 · Segments",
      publisher: "Coffee in India",
      text:
        "## Segments\n\nShare of the market by type, 2025 [1]\n\n" +
        "| Type | Share (%) |\n| --- | --- |\n| Instant | 41% [1] |\n| Roast and ground | 36% [1] |\n| Ready-to-drink | 23% [2] |\n\n" +
        "Sales by type\n\n" +
        "| Type | 2023 | 2024 | 2025 |\n| --- | --- | --- | --- |\n| Instant | 120 | 131 | 140 |\n| Roast and ground | 90 | 99 | 108 |\n",
    },
  ],
});

const valueRefs = (block: unknown): string[] => [
  ...new Set(JSON.stringify(block).match(/[A-Z]\d+:n\d+/g) ?? []),
];

describe("a chart block from a table of the facts", () => {
  it("shares that add up to the whole make a donut of the table's own values, a fact for each", () => {
    const made = chartFromTable(facts, "R1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({ type: "donut", title: "Segments" });
    const refs = valueRefs(made.block);
    expect(refs).toHaveLength(3);
    // The values are the table's: each ref is a cell of it, and its written figure is the cell's.
    expect(refs.map((r) => facts.figures.get(r)!.written)).toEqual(["41%", "36%", "23%"]);
    // A fact for every value, and the slide maker's own checks pass on the slide as it would be built.
    expect(made.facts.map((f) => f.ref)).toEqual(refs);
    const slide = { blocks: [made.block], facts: made.facts };
    const verdict = verifyFacts(slide, facts);
    expect(verdict.failures).toEqual([]);
    expect(verdict.log.map((l) => l.verdict)).toEqual(["ok", "ok", "ok"]);
    expect(labelFailures(slide, facts)).toEqual([]);
  });

  it("a table over years makes a column chart with a series per row and a period per fact", () => {
    const made = chartFromTable(facts, "R1.t2", { title: "Sales by type" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({
      type: "column",
      title: "Sales by type",
      series: [
        { name: "Instant", points: [{ label: "2023" }, { label: "2024" }, { label: "2025" }] },
        { name: "Roast and ground" },
      ],
    });
    expect(valueRefs(made.block)).toHaveLength(6);
    expect(made.facts).toHaveLength(6);
    expect(made.facts.map((f) => f.period)).toEqual([
      "2023",
      "2024",
      "2025",
      "2023",
      "2024",
      "2025",
    ]);
    const slide = { blocks: [made.block], facts: made.facts };
    expect(verifyFacts(slide, facts).failures).toEqual([]);
  });

  it("no such table, or one with no figures, is not charted", () => {
    expect(chartFromTable(facts, "R1.t9")).toEqual({
      ok: false,
      why: "The facts hold no table R1.t9.",
    });
    expect(chartFromTable(facts, "R1.p1").ok).toBe(false);
  });

  it("a two-row table is a two-bar chart, and code writes the gap: 67×, calculated, in the file too", async () => {
    const two = readFacts({
      title: "Cold chain",
      sources: [
        {
          id: "R1",
          title: "1 · Capacity",
          publisher: "Cold chain report",
          text:
            "## Capacity\n\nCold storage capacity by operator, 2025\n\n" +
            "| Operator | Capacity (USD) |\n| --- | --- |\n| Large operator | USD 600,000 |\n| Small operator | USD 9,000 |\n",
        },
      ],
    });
    const made = chartFromTable(two, "R1.t1", { title: "Capacity" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({ type: "bar_ranked" });
    expect((made.block as { items: unknown[] }).items).toHaveLength(2);
    const slide = {
      skeleton: "full",
      headline: "The large operator is far ahead",
      blocks: [made.block],
      facts: made.facts,
      from: ["R1.t1"],
    };
    const res = checkSlide(slide, two, { section: "Capacity", page: null, summary: false });
    expect(res.check?.failures.filter((f) => f.check === "V5")).toEqual([]);
    expect(res.check?.layout?.overflow).toEqual([]);
    const layout = res.check!.layout!;
    const texts = layout.elements.flatMap((e) =>
      e.kind === "text" ? [e.runs.map((r) => r.text).join("")] : []
    );
    expect(texts).toContain("67×");
    expect(texts.some((t) => /^Source:.*calculated/.test(t))).toBe(true);
    // The file carries the gap as a text box over the native chart, with the same words.
    const xml = [...slidesXml(await buildPptx([{ layout }], { title: "t" })).values()].join("");
    expect(xml).toContain("67×");
    expect(xml).toContain("<c:chart");
  });
});

/** A one-table source: its markdown table under a heading. */
const tableFacts = (table: string, heading = "Private AI investment by country") =>
  readFacts({
    title: "AI investment",
    sources: [{ id: "A1", title: "Answer", publisher: "", text: `## ${heading}\n\n${table}` }],
  });

describe("a column header that is a period with its unit in brackets is read as that period", () => {
  // Round 2, job 5b46ad24 (deck c-dd07): Moe states the unit in each value column's header, as the number check
  // accepts it (claims.ts verifyFacts reads a cell's unit in its "row · column" context).
  const dd07 = tableFacts(
    "| Country | 2024 (US$ bn) | 2025 (US$ bn) |\n| --- | --- | --- |\n" +
      "| United States | 109.1 [1] | 285.9 [1] |\n| China | 9.3 | 12.4 |\n"
  );

  it("job 5b46ad24: countries by years draws a series per country over 2024 and 2025, not a series per year", () => {
    const cell = [...dd07.figures.values()].find((f) => f.written === "109.1")!;
    expect(cell.context).toBe("United States · 2024 (US$ bn)");
    expect(sourcedTable(dd07, "A1.t1")).toBe(true);
    const made = chartFromTable(dd07, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    // Before: series "2024 (US$ bn)" and "2025 (US$ bn)", each with the countries as its points (sideways).
    expect(made.block).toMatchObject({
      type: "column",
      series: [
        { name: "United States", points: [{ label: "2024" }, { label: "2025" }] },
        { name: "China", points: [{ label: "2024" }, { label: "2025" }] },
      ],
    });
    // The labels drop the unit; the chart's unit line says it ("USD billion, 2024–2025"), so the title does not.
    expect(made.block).toMatchObject({ title: "Private AI investment by country" });
    expect(made.facts.map((f) => [f.label, f.period])).toEqual([
      ["United States", "2024"],
      ["United States", "2025"],
      ["China", "2024"],
      ["China", "2025"],
    ]);
    const slide = { blocks: [made.block], facts: made.facts };
    expect(verifyFacts(slide, dd07).failures).toEqual([]);
    expect(labelFailures(slide, dd07)).toEqual([]);
  });

  it("a wrong period on such a cell still fails the number check", () => {
    const made = chartFromTable(dd07, "A1.t1");
    if (!made.ok) throw new Error(made.why);
    const wrong = made.facts.map((f) => ({
      ...f,
      period: f.period === "2024" ? "2023" : f.period,
    }));
    expect(verifyFacts({ blocks: [made.block], facts: wrong }, dd07).failures.join(" ")).toMatch(
      /next to no 2023/
    );
  });

  it("a single period column with its unit is still a ranked bar, its facts dated by that period", () => {
    const one = tableFacts(
      "| Country | 2024 (US$ bn) |\n| --- | --- |\n| United States | 109.1 [1] |\n| China | 9.3 |\n"
    );
    const made = chartFromTable(one, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({
      type: "bar_ranked",
      items: [{ label: "United States" }, { label: "China" }],
    });
    expect(made.facts.map((f) => f.period)).toEqual(["2024", "2024"]);
  });

  it("a single per-cent period column whose shares make the whole is still a donut", () => {
    const one = tableFacts(
      "| Type | 2025 (%) |\n| --- | --- |\n| Instant | 41% [1] |\n| Roast and ground | 36% |\n| Ready-to-drink | 23% |\n",
      "Coffee by type"
    );
    const made = chartFromTable(one, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({ type: "donut" });
    expect(made.facts.map((f) => f.period)).toEqual(["2025", "2025", "2025"]);
  });

  it("measures with units in brackets are not periods: a series per column, headers whole, as before", () => {
    const m = tableFacts(
      "| Company | Revenue (US$ bn) | Margin (%) |\n| --- | --- | --- |\n" +
        "| Alpha | 12.1 [1] | 18% |\n| Beta | 8.4 | 11% |\n",
      "Company results"
    );
    const made = chartFromTable(m, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({
      type: "column",
      series: [
        { name: "Revenue (US$ bn)", points: [{ label: "Alpha" }, { label: "Beta" }] },
        { name: "Margin (%)", points: [{ label: "Alpha" }, { label: "Beta" }] },
      ],
    });
    expect(made.facts.every((f) => f.period === undefined)).toBe(true);
  });

  /** A two-country table under these value-column headers. */
  const byCountry = (heads: string[], heading = "Output") =>
    tableFacts(
      `| Country | ${heads.join(" | ")} |\n| --- |${" --- |".repeat(heads.length)}\n` +
        `| India | ${heads.map((_, i) => (i ? 12 + i : "10 [1]")).join(" | ")} |\n` +
        `| Brazil | ${heads.map((_, i) => 7 + i).join(" | ")} |\n`,
      heading
    );
  const passesChecks = (
    made: ReturnType<typeof chartFromTable>,
    f: ReturnType<typeof tableFacts>
  ) => {
    if (!made.ok) throw new Error(made.why);
    const slide = { blocks: [made.block], facts: made.facts };
    expect(verifyFacts(slide, f).failures).toEqual([]);
    expect(labelFailures(slide, f)).toEqual([]);
  };

  it("periods in a unit that is not a currency, scale or per cent ('2023 (TWh)') are a series per row, labels whole", () => {
    const t = byCountry(["2023 (TWh)", "2024 (TWh)"], "Power generation");
    const made = chartFromTable(t, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.block).toMatchObject({
      title: "Power generation",
      series: [
        { name: "India", points: [{ label: "2023 (TWh)" }, { label: "2024 (TWh)" }] },
        { name: "Brazil", points: [{ label: "2023 (TWh)" }, { label: "2024 (TWh)" }] },
      ],
    });
    expect(made.facts.map((f) => [f.label, f.period])).toEqual([
      ["India (TWh)", "2023"],
      ["India (TWh)", "2024"],
      ["Brazil (TWh)", "2023"],
      ["Brazil (TWh)", "2024"],
    ]);
    passesChecks(made, t);
  });

  it("'2023', '2024 (est.)', '2025 (forecast)' are a series per row; an estimate is never shown as a plain year", () => {
    const t = byCountry(["2023", "2024 (est.)", "2025 (forecast)"]);
    const made = chartFromTable(t, "A1.t1");
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const labels = ["2023", "2024 (est.)", "2025 (forecast)"].map((label) => ({ label }));
    expect(made.block).toMatchObject({
      title: "Output",
      series: [
        { name: "India", points: labels },
        { name: "Brazil", points: labels },
      ],
    });
    expect(made.facts.map((f) => f.period)).toEqual([
      "2023",
      "2024",
      "2025",
      "2023",
      "2024",
      "2025",
    ]);
    passesChecks(made, t);
  });

  it("periods in two value units ('2024 (US$ bn)' beside '2025 (EUR bn)' or '2024 (%)') are not a time series, as before", () => {
    for (const heads of [
      ["2024 (US$ bn)", "2025 (EUR bn)"],
      ["2024 (US$ bn)", "2024 (%)"],
    ]) {
      const made = chartFromTable(byCountry(heads), "A1.t1");
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      expect(made.block).toMatchObject({
        title: "Output",
        series: heads.map((name) => ({ name, points: [{ label: "India" }, { label: "Brazil" }] })),
      });
    }
  });

  /** The chart as the slide draws it: its title and unit line, and the labels on its bars. */
  const drawn = (made: ReturnType<typeof chartFromTable>, f: ReturnType<typeof tableFacts>) => {
    if (!made.ok) throw new Error(made.why);
    const res = checkSlide(
      { skeleton: "full", headline: "Investment rose", blocks: [made.block], facts: made.facts },
      f,
      { section: "x", page: null, summary: false }
    );
    const els = res.check!.layout!.elements;
    const text = (e: { runs?: { text: string }[] }) => (e.runs ?? []).map((r) => r.text).join("");
    const chart = els.find((e) => e.kind === "chart") as
      | { marks: { kind: string; runs?: { text: string }[] }[] }
      | undefined;
    return {
      texts: els.flatMap((e) => (e.kind === "text" ? [text(e)] : [])),
      labels: (chart?.marks ?? []).filter((m) => m.kind === "text").map(text),
    };
  };

  it("the unit shows once: on the chart's unit line, which the cells' own measure fills", () => {
    // "(US$ bn)": the cells read as US$ billions, so the unit line says it and the title is left alone.
    const bare = byCountry(["2024 (US$ bn)", "2025 (US$ bn)"], "AI investment");
    const made = chartFromTable(bare, "A1.t1");
    expect(made.ok && made.block.title).toBe("AI investment");
    passesChecks(made, bare);
    const d = drawn(made, bare);
    expect(d.texts).toContain("USD billion, 2024–2025");
    expect(d.labels).toEqual(expect.arrayContaining(["10", "13", "7", "8"]));
    // "(US$ billions)": a plural scale word is the scale (18 Nov curation: "(millions)" was read as a unit word), so the
    // line reads as for "(US$ bn)", once.
    const plural = byCountry(["2024 (US$ billions)", "2025 (US$ billions)"], "AI investment");
    const p = chartFromTable(plural, "A1.t1");
    expect(p.ok && p.block.title).toBe("AI investment");
    expect(drawn(p, plural).texts).toContain("USD billion, 2024–2025");
    expect(drawn(p, plural).texts).not.toContain("USD billions, 2024–2025");
    // A heading that already says the unit: nothing appended.
    const said = byCountry(
      ["2024 (US$ bn)", "2025 (US$ bn)"],
      "AI investment, 2024 vs 2025 (US$ billions)"
    );
    const kept = chartFromTable(said, "A1.t1");
    expect(kept.ok && kept.block.title).toBe("AI investment, 2024 vs 2025 (US$ billions)");
    // One column in its unit: a ranked bar, its unit on the line.
    const oneFacts = byCountry(["2024 (INR crore)"], "Sales");
    const one = chartFromTable(oneFacts, "A1.t1");
    expect(one.ok && one.block).toMatchObject({ type: "bar_ranked", title: "Sales" });
    expect(drawn(one, oneFacts).texts).toContain("INR crore, 2024");
  });

  it("a per-cent column's unit stands on the unit line ('%, 2025'), not in the title", () => {
    const shares = tableFacts(
      "| Type | 2025 (%) |\n| --- | --- |\n| Instant | 41 [1] |\n| Roast and ground | 36 |\n| Ready-to-drink | 23 |\n",
      "Coffee by type"
    );
    const made = chartFromTable(shares, "A1.t1");
    expect(made.ok && made.block).toMatchObject({ type: "donut", title: "Coffee by type" });
  });

  it("only where no cell carries a measure (a record read without one) does the title say the column's unit", () => {
    const bare = byCountry(["2024 (US$ bn)", "2025 (US$ bn)"], "AI investment");
    for (const [key, n] of bare.book)
      (bare.book as Map<string, typeof n>).set(key, {
        ...n,
        measure: { unit: null, currency: null, percent: false, scale: null },
      });
    const made = chartFromTable(bare, "A1.t1");
    expect(made.ok && made.block.title).toBe("AI investment (US$ bn)");
  });

  it("a plain '2023'/'2024'/'2025' table gives exactly the chart it gave before", () => {
    const made = chartFromTable(facts, "R1.t2", { title: "Sales by type" });
    expect(made).toEqual(BEFORE_PLAIN_YEARS);
  });
});

/** chartFromTable(facts, "R1.t2", { title: "Sales by type" }) as staging 8b2e1b569 built it, before the change. */
const point = (label: string, n: number) => ({ label, value: { ref: `R1:n${n}` } });
const fact = (n: number, label: string, period: string) => ({
  ref: `R1:n${n}`,
  label,
  period,
  quote: `${label} · ${period}`,
});
const BEFORE_PLAIN_YEARS = {
  ok: true,
  block: {
    type: "column",
    title: "Sales by type",
    series: [
      { name: "Instant", points: [point("2023", 4), point("2024", 5), point("2025", 6)] },
      { name: "Roast and ground", points: [point("2023", 7), point("2024", 8), point("2025", 9)] },
    ],
  },
  facts: [
    fact(4, "Instant", "2023"),
    fact(5, "Instant", "2024"),
    fact(6, "Instant", "2025"),
    fact(7, "Roast and ground", "2023"),
    fact(8, "Roast and ground", "2024"),
    fact(9, "Roast and ground", "2025"),
  ],
};
