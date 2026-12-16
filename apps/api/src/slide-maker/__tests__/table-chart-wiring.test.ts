/**
 * A slide planned as a chart from a cited table of its report part uses the table's own chart (table-chart.ts): the
 * values are the table's cells and each has its fact. A 6-slide plan with one cited table.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type FactsInput } from "../facts.js";
import { chartFromTable } from "../table-chart.js";
import { fakeModel, makeDeck } from "./fake-model.js";

const input: FactsInput = {
  title: "Coffee in India",
  citations: [
    { n: 1, title: "Trade body", url: "https://example.com/1" },
    { n: 2, title: "Market study", url: "https://example.com/2" },
  ],
  sources: [
    {
      id: "R1",
      title: "1 · Segments",
      publisher: "Coffee in India",
      text:
        "## Segments\n\nShare of the market by type, 2025 [1]\n\n" +
        "| Type | Share (%) |\n| --- | --- |\n| Instant | 41% [1] |\n| Roast and ground | 36% [1] |\n| Ready-to-drink | 23% [2] |\n\n" +
        "The market was worth $1.1 billion in 2025 [1], up 9% on 2024 and 14% on 2023, with 120 chains open [2].\n\n" +
        "Cafes grew 12% in 2025 while retail grew 5%, and 30 new roasters opened in the year [2].\n",
    },
  ],
};

describe("a cited table in the report part becomes the slide's chart", () => {
  it("6 slides, one planned as a chart of the table: its values are the table's, a fact for each", async () => {
    const fake = fakeModel({ chartTableOn: [2] });
    const r = await makeDeck(
      input,
      { pages: 6, date: "19 October 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(r.pages).toHaveLength(6);
    expect(r.plan.dropped).toEqual([]);
    const facts = readFacts(input);
    const charted = r.plan.slides.filter((s) => {
      const b = (s.slide as { blocks?: { type?: string }[] }).blocks?.[0];
      return b?.type === "donut";
    });
    expect(charted).toHaveLength(1);
    const slide = charted[0]!.slide as {
      blocks: { parts: { label: string; value: { ref: string } }[] }[];
      facts: { ref: string; label: string }[];
    };
    // The chart's values are the table's cells, as the table writes them.
    const items = slide.blocks[0]!.parts;
    expect(items.map((i) => facts.figures.get(i.value.ref)!.written)).toEqual([
      "41%",
      "36%",
      "23%",
    ]);
    expect(items.map((i) => i.label)).toEqual(["Instant", "Roast and ground", "Ready-to-drink"]);
    // A fact for every value, each the row's own words.
    expect(slide.facts.map((f) => f.ref)).toEqual(items.map((i) => i.value.ref));
    expect(slide.facts.map((f) => f.label)).toEqual(items.map((i) => i.label));
  });

  it("a table whose figures carry no citation is not charted by code", async () => {
    const plain: FactsInput = {
      ...input,
      sources: [{ ...input.sources[0]!, text: input.sources[0]!.text.replace(/ \[\d\]/g, "") }],
    };
    const fake = fakeModel({ chartTableOn: [2] });
    const r = await makeDeck(
      plain,
      { pages: 6, date: "19 October 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(r.pages).toHaveLength(6);
    // The shares make a donut only when the table's chart is used; the fake's own bars stand without a citation.
    expect(JSON.stringify(r.plan.slides)).not.toContain('"donut"');
  });

  it("the table's chart is titled with its part's heading, without the part's number", async () => {
    const numbered: FactsInput = {
      ...input,
      sources: [
        {
          ...input.sources[0]!,
          text: input.sources[0]!.text.replace("## Segments", "## 1. Segments"),
        },
      ],
    };
    const r = await makeDeck(
      numbered,
      { pages: 6, date: "19 October 2026" },
      { model: fakeModel({ chartTableOn: [2] }).model, signal: new AbortController().signal }
    );
    expect(r.plan.dropped).toEqual([]);
    const donut = r.plan.slides
      .flatMap((s) => (s.slide as { blocks?: { type?: string; title?: string }[] }).blocks ?? [])
      .find((b) => b.type === "donut");
    expect(donut?.title).toBe("Segments");
  });
});

/**
 * A code chart that fails the slide's own block checks where it would sit steps aside (make.ts useTableChart): the
 * model's own block stays and goes through the checks and fix rounds as a block it wrote. Job 307ef068 (dd08): a year
 * table with one column of values became ranked bars of periods ("The bars are periods in time order"), swapped in
 * over the model's own column every round, so every fix round named a block the model never wrote.
 */
describe("a table's chart that fails the slide's checks is not used", () => {
  const years: FactsInput = {
    title: "Coffee in India",
    citations: [{ n: 1, title: "Trade body", url: "https://example.com/1" }],
    sources: [
      {
        id: "R1",
        title: "1. Sales by year",
        publisher: "",
        text:
          "## 1. Sales by year\n\n" +
          "| Year | Sales (USD) | Source |\n| --- | --- | --- |\n| 2023 | USD 120m | [1] |\n| 2024 | USD 131m | [1] |\n| 2025 | USD 140m | [1] |\n\n" +
          "The market was worth $1.1 billion in 2025 [1], up 9% on 2024 and 14% on 2023, with 120 chains open [1].\n\n" +
          "Cafes grew 12% in 2025 while retail grew 5%, and 30 new roasters opened in the year [1].\n",
      },
    ],
  };
  /** The model's own chart of the table: the years as a column, which the checks pass. */
  const column = (planned: { headline: string; from: string[] }, refs: string[]) => ({
    skeleton: "panel",
    headline: planned.headline,
    takeaways: [
      { lead: "Steady rise", text: "Sales rose in each of the three years." },
      { lead: "Latest", text: "The latest year is the largest." },
    ],
    blocks: [
      {
        type: "column",
        title: "Sales by year",
        series: [
          {
            name: "Sales",
            points: refs.slice(0, 3).map((ref, i) => ({ label: String(2023 + i), value: { ref } })),
          },
        ],
      },
    ],
    from: planned.from,
  });

  it("the code's ranked bars of years fail the checks: the model's own column is kept, its values traced", async () => {
    const facts = readFacts(years);
    // The code chart, as it would be built: ranked bars of three periods, which the shape check rejects.
    const code = chartFromTable(facts, "R1.t1");
    expect(code.ok && code.block).toMatchObject({ type: "bar_ranked", title: "Sales by year" });
    const fake = fakeModel({
      chartTableOn: [2],
      // The slide the fake plans as the table's chart (the only bars): the model writes its own column.
      override: (c) =>
        c.planned.blocks[0] === "bar_ranked" ? column(c.planned, c.refs) : undefined,
    });
    const r = await makeDeck(
      years,
      { pages: 6, date: "19 October 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(r.plan.dropped).toEqual([]);
    const charted = r.plan.slides.filter(
      (s) => (s.planned as { blocks: string[] }).blocks[0] === "bar_ranked"
    );
    expect(charted).toHaveLength(1);
    const block = (charted[0]!.slide as { blocks: Record<string, unknown>[] }).blocks[0]!;
    expect(block).toMatchObject({ type: "column", series: [{ name: "Sales" }] });
    // Its values are the table's cells, as the table writes them: nothing typed, nothing changed.
    const points = (block as { series: { points: { label: string; value: { ref: string } }[] }[] })
      .series[0]!.points;
    expect(points.map((p) => p.label)).toEqual(["2023", "2024", "2025"]);
    expect(points.map((p) => facts.figures.get(p.value.ref)!.written)).toEqual([
      "USD 120m",
      "USD 131m",
      "USD 140m",
    ]);
    // No check round named the code's bars: every failure logged is about what the model wrote.
    expect(JSON.stringify(r.log?.checks ?? [])).not.toContain("bar_ranked");
  });
});
