/**
 * The smallest whole removal (salvage.ts, decks S3): a failing figure goes with its whole sentence (a headline's with its
 * clause, never a bare figure), a chart that cannot be drawn is shown as its sourced figures or left out, and a slide
 * with nothing sourced keeps its headline over whole sentences of its row's own material, with no labels and no links.
 */
import { describe, expect, it } from "vitest";
import { readFacts } from "../facts.js";
import { chartToText, fallbackSlide, removeFigureWords } from "../salvage.js";

const facts = readFacts({
  title: "Coffee",
  sources: [
    {
      id: "S1",
      title: "A source",
      text: "## Size\n\nThe Indian coffee market was worth ₹9,000 crore in 2025. Instant coffee grew 12% and roast grew 8% that year.\n\nCafes are opening in every large city across the country.",
    },
  ],
});

/** No headline may end on a unit, a currency or a word that leads into a figure once one is cut. */
const DANGLING =
  /(?:\b(?:and|or|but|to|of|at|with|by|from|in|for|that|which|as|than|the|a|an|per|about|over|under)|[$€£₹%/])\s*$/i;

describe("removeFigureWords", () => {
  it("a headline loses the failing figure's clause, never a bare figure", () => {
    const r = removeFigureWords(
      { headline: "Cafes keep opening in big cities, with sales up 99% last year" },
      facts,
      true
    )!;
    expect((r.slide as { headline: string }).headline).toBe("Cafes keep opening in big cities");
    expect(r.removed).toEqual(["99%"]);
  });

  it("a headline whose figure sits in its subject is left for the text slide, not holed (Run 1's half-life)", () => {
    // Before S3: "Economy-tier token prices have a half-life years." (the figure cut out of the sentence).
    for (const headline of [
      "Economy-tier token prices have a half-life of 1.1 years",
      "One reserved H100 at $2 an hour must serve 4,800 million tokens a month to beat an API rate",
    ]) {
      const r = removeFigureWords({ headline }, facts, true);
      const left = (r?.slide as { headline?: string } | undefined)?.headline ?? headline;
      expect(left).toBe(headline);
      expect(left).not.toMatch(DANGLING);
    }
  });

  it("a takeaway, point or so-what holding a failing figure goes whole; the others stay word for word", () => {
    const r = removeFigureWords(
      {
        headline: "Cafes are opening everywhere",
        sowhat: "Chains that sign 4,000 leases a year win the best sites.",
        takeaways: [
          { lead: "Cities", text: "Every large city now has new cafes." },
          { lead: "Growth", text: "Sales grew 99% as cafes opened." },
        ],
        blocks: [
          {
            type: "points",
            items: [
              { heading: "Size", text: "The market was worth {S1:n1}." },
              { heading: "Made up", text: "A typed 77.7 million cups a day." },
            ],
          },
        ],
      },
      facts,
      true
    )!;
    const slide = r.slide as {
      sowhat?: string;
      takeaways: { text: string }[];
      blocks: { items: { text: string }[] }[];
    };
    expect(slide.sowhat).toBeUndefined();
    expect(slide.takeaways.map((t) => t.text)).toEqual(["Every large city now has new cafes."]);
    expect(slide.blocks[0]!.items.map((i) => i.text)).toEqual(["The market was worth {S1:n1}."]);
    expect(r.removed).toEqual(expect.arrayContaining(["99%", "77.7 million"]));
  });

  it("a ref the sources do not hold goes with its sentence; refs that stand stay", () => {
    const r = removeFigureWords(
      {
        headline: "Cafes are opening everywhere",
        takeaways: [
          { lead: "Held", text: "Instant grew {S1:n2}." },
          { lead: "Not held", text: "Roast grew {S1:n999}." },
        ],
      },
      facts,
      false
    )!;
    expect((r.slide as { takeaways: { text: string }[] }).takeaways).toEqual([
      { lead: "Held", text: "Instant grew {S1:n2}." },
    ]);
  });

  it("returns null when there is nothing to take out", () => {
    expect(removeFigureWords({ headline: "Cafes are opening everywhere" }, facts, true)).toBeNull();
  });
});

describe("chartToText", () => {
  const refs = [...facts.figures.keys()];
  const chart = (n: number) => ({
    skeleton: "full",
    headline: "h",
    blocks: [
      {
        type: "donut",
        title: "Mix",
        parts: refs.slice(0, n).map((ref, i) => ({ label: `Part ${i + 1}`, value: { ref } })),
      },
    ],
    from: ["S1.p1"],
  });

  it("shows a chart's sourced figures as plain points", () => {
    const r = chartToText(chart(3), facts)!;
    expect(r.how).toBe("text");
    const b = (r.slide as { blocks: { type: string; items: { text: string }[] }[] }).blocks[0]!;
    expect(b.type).toBe("points");
    expect(b.items.map((i) => i.text)).toEqual(refs.slice(0, 3).map((x) => `{${x}}`));
  });

  it("leaves the chart out when fewer than two figures are sourced", () => {
    const r = chartToText(chart(1), facts)!;
    expect(r.how).toBe("left_out");
    expect((r.slide as { blocks: unknown[] }).blocks).toEqual([]);
  });
});

describe("fallbackSlide", () => {
  const answer = readFacts({
    title: "Coffee",
    sources: [
      {
        id: "A1",
        title: "How the market moved",
        text: "## The market\n\nThe Indian coffee market was worth ₹9,000 crore in 2025 [1]. Instant coffee grew 12% that year, as [Nielsen](https://example.com/nielsen) reported [2]. **Cafes** are opening in every large city across the country. This sentence is far too long to be one point on a slide because it keeps going with clause after clause about cafes, chains, leases, rents and the people who run them.",
      },
    ],
  });

  it("a headline over whole sentences of the row's own material: no labels, no links, no marks, none cut short", () => {
    const s = fallbackSlide(
      { headline: "The premium segment leads the category", from: ["A1.p1"] },
      answer.items,
      answer
    ) as { headline: string; blocks: { items: { heading: string; text: string }[] }[] };
    expect(s.headline).toBe("The premium segment leads the category");
    const items = s.blocks[0]!.items;
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (const it of items) {
      expect(it.heading).toBe("");
      expect(it.text).toMatch(/[.!?]$/);
      expect(it.text).not.toMatch(/Point \d|\]\(|https?:|\[\d+\]|\*\*/);
      expect(it.text.split(/\s+/).length).toBeLessThanOrEqual(28);
    }
    expect(items.map((i) => i.text)).toContain(
      "Cafes are opening in every large city across the country."
    );
    expect(items[0]!.text).toMatch(/\{A1:n\d+\}/);
  });

  it("a headline that can't lose its failing figure readably takes the material's first short sentence", () => {
    const s = fallbackSlide(
      { headline: "Prices have a half-life of 1.1 years", from: ["A1.p1"] },
      answer.items,
      answer
    ) as { headline: string };
    expect(s.headline).not.toMatch(/half-life years|1\.1/);
    expect(s.headline).not.toMatch(DANGLING);
  });

  it("with no material at all, the slide is its headline alone (never dropped)", () => {
    const s = fallbackSlide(
      { headline: "The premium segment leads the category", from: [] },
      [],
      answer
    ) as { headline: string; blocks: { items: { heading: string; text: string }[] }[] };
    expect(s.blocks[0]!.items).toEqual([
      { heading: "", text: "The premium segment leads the category" },
    ]);
  });
});
