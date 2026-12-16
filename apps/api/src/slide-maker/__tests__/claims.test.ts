/**
 * Proof run 13 Oct (C): "17 million" labelled 2020, 22.8 labelled 2023, a vehicle count called a "share", "tripled"
 * for ×9, a wrong "largest gain". Each fact carries its period, unit and label; the slide check holds the slide to it.
 */
import { describe, expect, it } from "vitest";
import { fixRatioWords, labelFailures, verifyFacts } from "../claims.js";
import { readFacts } from "../facts.js";

const facts = readFacts({
  title: "EV",
  sources: [
    {
      id: "S1",
      title: "IEA",
      text:
        "Electric car sales exceeded 17 million in 2024. In 2020 sales were 3 million.\n\n" +
        "BYD sold 4,272,145 vehicles in 2024.\n\n" +
        "China's share of new car sales reached 48% in 2024.\n\n" +
        "| Country | 2023 | 2024 |\n| --- | --- | --- |\n| Norway | 15 | 29 |\n| Sweden | 22.8 | 27 |",
    },
  ],
});
const ref = (written: string) =>
  [...facts.figures.values()].find((f) => f.written === written)!.key;
const tiles = (...ps: [string, string][]) => ({
  blocks: [{ type: "kpi_tiles", tiles: ps.map(([label, r]) => ({ value: { ref: r }, label })) }],
});

describe("each fact carries its period, unit and label from the source", () => {
  it("reads a table cell's period and row from its row and column", () => {
    const f = facts.figures.get(ref("22.8"))!;
    expect(f.period).toBe("2023");
    expect(f.context).toBe("Sweden · 2023");
  });
});

/** A slide showing one tile, with the fact the model declared for it. */
const slideWith = (label: string, r: string, fact: Record<string, string>) => ({
  blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref: r }, label }] }],
  facts: [{ ref: r, ...fact }],
});

describe("the model reads each figure's meaning; code verifies it against the source", () => {
  it("a fact whose quote, period and unit the source bears out passes", () => {
    const r = ref("17 million");
    const out = verifyFacts(
      slideWith("Electric car sales", r, {
        label: "Electric car sales",
        period: "2024",
        unit: "million",
        quote: "Electric car sales exceeded 17 million in 2024.",
      }),
      facts
    );
    expect(out.failures).toEqual([]);
    expect(out.verified[0]).toMatchObject({ ref: r, period: "2024" });
  });

  it("17 million read as 2020: rejected, the period is not in or next to its quote", () => {
    const out = verifyFacts(
      slideWith("Electric car sales, 2020", ref("17 million"), {
        label: "Electric car sales",
        period: "2020",
        quote: "Electric car sales exceeded 17 million in 2024.",
      }),
      facts
    );
    expect(out.failures[0]).toMatch(/the sources give it next to no 2020/);
  });

  it("a count read as a share: rejected, the unit is not in or next to its quote", () => {
    const out = verifyFacts(
      slideWith("BYD share", ref("4,272,145"), {
        label: "BYD share",
        unit: "%",
        quote: "BYD sold 4,272,145 vehicles in 2024.",
      }),
      facts
    );
    expect(out.failures[0]).toMatch(/the sources don't give it in %/);
  });

  it("a quote not found word for word: the fact stands on the record, with its own words as the evidence", () => {
    const made = verifyFacts(
      slideWith("BYD sales", ref("4,272,145"), {
        label: "BYD sales",
        quote: "BYD sold 4,272,145 vehicles that year.",
      }),
      facts
    );
    expect(made.failures).toEqual([]);
    expect(made.log[0]).toMatchObject({
      verdict: "ok",
      quote: "BYD sold 4,272,145 vehicles in 2024",
    });
    expect(made.verified[0]!.quote).toBe("BYD sold 4,272,145 vehicles in 2024");
  });

  it("a quote that does not give the figure is rejected (c-dd10/3, round 2): a rounding or another figure is not it", () => {
    for (const quote of [
      "BYD sold more than 4 million vehicles in 2024.",
      "Electric car sales exceeded 17 million in 2024.",
    ]) {
      const out = verifyFacts(
        slideWith("BYD sales", ref("4,272,145"), { label: "BYD sales", quote }),
        facts
      );
      expect(out.failures).toEqual([
        `The fact for ${ref("4,272,145")} (4,272,145) is rejected: its quote does not give 4,272,145`,
      ]);
    }
  });

  it("a table cell's period stands in its row or header", () => {
    const out = verifyFacts(
      slideWith("Sweden", ref("22.8"), {
        label: "Sweden",
        period: "2023",
        quote: "| Sweden | 22.8 | 27 |",
      }),
      facts
    );
    expect(out.failures).toEqual([]);
  });

  it("no fact for a figure the slide shows: code makes one from the sentence that holds it", () => {
    const out = verifyFacts(
      { blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref: ref("48%") }, label: "China" }] }] },
      facts
    );
    expect(out.failures).toEqual([]);
    expect(out.log[0]).toMatchObject({
      verdict: "made by code",
      quote: "China's share of new car sales reached 48% in 2024",
    });
  });
});

describe("the label and period shown next to a figure are its fact's own", () => {
  const fact = {
    label: "Electric car sales",
    period: "2024",
    quote: "Electric car sales exceeded 17 million in 2024.",
  };
  it("a label that is not the fact's, or a period that is not its period, fails", () => {
    const r = ref("17 million");
    expect(labelFailures(slideWith("China's sales", r, fact), facts)[0]).toMatch(
      /is not the label of 17 million's fact/
    );
    expect(labelFailures(slideWith("Electric car sales, 2020", r, fact), facts)[0]).toMatch(
      /shows 17 million for 2020, but its fact is for 2024/
    );
    expect(labelFailures(slideWith("Electric car sales, 2024", r, fact), facts)).toEqual([]);
    expect(
      labelFailures(
        { headline: `Sales reached {${r}} in 2020`, blocks: [], facts: [{ ref: r, ...fact }] },
        facts
      )[0]
    ).toMatch(/The words give 17 million for 2020; its fact is for 2024/);
  });
});

describe("ratio and comparison words are checked by code against the fact values, or made plain", () => {
  it("tripled for ×9 becomes rose; doubled for ×2 stays; tripled with nothing to check becomes rose", () => {
    const nine = fixRatioWords(
      {
        headline: `Sales tripled from {${ref("3 million")}} to {${ref("17 million")}}`,
        blocks: [],
      },
      facts
    );
    expect((nine.slide as { headline: string }).headline).toMatch(/^Sales rose from/);
    expect(nine.did[0]).toMatch(/×5\.7/);
    const two = fixRatioWords(
      { headline: `Norway's count doubled from {${ref("15")}} to {${ref("29")}}`, blocks: [] },
      facts
    );
    expect((two.slide as { headline: string }).headline).toMatch(/doubled/);
    const none = fixRatioWords({ headline: "Sales tripled in four years", blocks: [] }, facts);
    expect((none.slide as { headline: string }).headline).toBe("Sales rose in four years");
  });

  it("the largest gain must be the largest shown", () => {
    const shown = tiles(["Norway", ref("29")], ["Sweden", ref("27")]);
    const wrong = fixRatioWords({ ...shown, headline: "Sweden had the largest gain" }, facts);
    expect((wrong.slide as { headline: string }).headline).toBe("Sweden had a large gain");
    const right = fixRatioWords({ ...shown, headline: "Norway had the largest gain" }, facts);
    expect((right.slide as { headline: string }).headline).toBe("Norway had the largest gain");
  });
});

describe("the ratio check is the shared one (wave 1 batch 1, C9)", () => {
  const headline = (text: string) =>
    (fixRatioWords({ headline: text, blocks: [] }, facts).slide as { headline: string }).headline;

  it("reads the figures beside the word, refs or digits: halved, more than doubled, quadrupled", () => {
    const [a, b] = [ref("3 million"), ref("17 million")];
    // 17 over 3 is ×5.7: a quadrupling is not borne out, a "more than doubled" is.
    expect(headline(`Sales quadrupled from {${a}} to {${b}}`)).toMatch(/^Sales rose from/);
    expect(headline(`Sales more than doubled from {${a}} to {${b}}`)).toMatch(/more than doubled/);
    expect(headline(`Sales halved from {${b}} to {${a}}`)).toMatch(/^Sales fell from/);
    // The figures can be written in the words: the check reads them all the same.
    expect(headline("Sales doubled from 15 to 29")).toMatch(/doubled/);
    expect(headline("Sales doubled from 15 to 90")).toBe("Sales rose from 15 to 90");
  });

  it("says what it did, with the ratio the figures give", () => {
    const r = fixRatioWords(
      {
        headline: `Sales tripled from {${ref("3 million")}} to {${ref("17 million")}}`,
        blocks: [],
      },
      facts
    );
    expect(r.did).toEqual(['"tripled" for ×5.7: made "rose"']);
  });
});
