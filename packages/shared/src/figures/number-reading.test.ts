/**
 * A figure on a slide is exactly what its source says (sprint A1, 10 Nov 2026). Cases from the real records:
 * tester deck "US midterms and Indian stocks" (build job 1cd99503, round 2 job 597dc96c; fact P3:n1, P7:n3) and the
 * round 2 decks c-dd05 (job a7d33ab8), c-dd10 (job 6653fbfc) and c-dd04 (job 065da5ac).
 */
import { describe, expect, it } from "vitest";
import { labelNames, readFigures, parseNumber } from "./read.js";
import { extractFigures } from "./extract.js";
import { strayFigures } from "../design/figures.js";
import { designNumber, fromNumber, type Resolved } from "../design/numbers.js";
import { cellText, labelOf, unitsOf } from "../design/charts.js";
import { shapeCheck } from "../design/checks.js";

const read = (t: string) => readFigures(t).map((f) => ({ raw: f.raw, value: f.value }));
const ref = (written: string, key = "x"): Resolved =>
  fromNumber(
    designNumber({ fieldId: key, value: readFigures(written, { every: true })[0]!.value, written })
  );

describe("fractions and ranges (job 1cd99503, fact P3:n1: the Fed's 3¾–4% was stored as 4%)", () => {
  it("reads a vulgar fraction as its value", () => {
    expect(parseNumber("3¾")).toBe(3.75);
    expect(parseNumber("½")).toBe(0.5);
    expect(read("rates of 3½%")).toEqual([{ raw: "3½%", value: 3.5 }]);
    // A whole number spaced from its fraction is one number (a source in records-fb: "tariffs is now 22 ½%").
    expect(read("tariffs is now 22 ½%, the highest")).toEqual([{ raw: "22 ½%", value: 22.5 }]);
    expect(read("a tariff rate of 11 ½ percentage points")).toEqual([
      { raw: "11 ½ percentage points", value: 11.5 },
    ]);
  });

  it("reads the Fed's table cell as a range, both ends", () => {
    const f = readFigures("| Fed policy-rate range, October 28 | 3¾–4% [P3:n1] | [17] |");
    expect(f.map((x) => [x.raw, x.value, x.unit, x.range])).toEqual([
      ["3¾", 3.75, "%", true],
      ["4%", 4, "%", true],
    ]);
  });

  it("reads the Fed's own words as the same range (research step 41349496)", () => {
    const f = readFigures("maintain the target rate for the federal funds rate at 3¾ to 4 percent");
    expect(f.map((x) => x.value)).toEqual([3.75, 4]);
    expect(f.every((x) => x.range)).toBe(true);
  });

  it('"from X to Y" is a change between two figures, not a range (round 2 c-dd06/4, run 32e4837a)', () => {
    const f = readFigures("Australia went from 94.8 to 130.4 (2024)");
    expect(f.map((x) => [x.raw, x.value, x.range])).toEqual([
      ["94.8", 94.8, undefined],
      ["130.4", 130.4, undefined],
    ]);
    // A range written with a dash, or with "to" and no "from", is still one range.
    expect(readFigures("between 10–15%").every((x) => x.range)).toBe(true);
    expect(readFigures("estimates of 10 to 15%").every((x) => x.range)).toBe(true);
  });

  it('a year before "to" and an amount is a date, then a figure (round 2 c-dd05/6, job a7d33ab8)', () => {
    const f = readFigures("rose from $0 in 2024 to $1,509M in 2025");
    expect(f.map((x) => [x.raw, x.value, x.unit, x.range])).toEqual([
      ["$0", 0, "$", undefined],
      ["$1,509M", 1_509_000_000, "$", undefined],
    ]);
  });

  it('a year after a month before "to" and an amount is a date too (17 Nov deck A slide 10)', () => {
    const f = readFigures(
      "Lithium carbonate rose from $8,200/ton in January 2021 to $89,500/ton in December 2022"
    );
    expect(f.map((x) => [x.raw, x.range])).toEqual([
      ["$8,200", undefined],
      ["$89,500", undefined],
    ]);
    expect(readFigures("from $3 in Q3 2023 to $5 in Q1 2024").map((x) => x.raw)).toEqual([
      "$3",
      "$5",
    ]);
    // A bare number before "to" stays the range's low end.
    expect(readFigures("costs 1999 to $2,100").every((x) => x.range)).toBe(true);
  });

  it("the facts read from the table hold the whole range as written", () => {
    const text = [
      "| Financial-condition indicator | Dated observation | Source |",
      "| --- | --- | --- |",
      "| Fed policy-rate range, October 28 | 3¾–4% | [17] |",
      "| US Treasury yield, November 5 | 10-year: 4.835% | [19] |",
    ].join("\n");
    const figs = extractFigures(text, { sourceId: "P3", how: "read" }).figures;
    const fed = figs.filter((f) => f.range);
    expect(fed.map((f) => f.value)).toEqual([3.75, 4]);
    expect(text.slice(fed[0]!.at, fed[1]!.end)).toBe("3¾–4%");
  });

  it("a fraction is exact: 3¾ never counts as 4", () => {
    const [f] = readFigures("3¾%");
    expect(Math.abs(4 - f!.value)).toBeGreaterThan(f!.tolerance);
  });

  it("a range is marked a range for drawing; one figure is not", () => {
    expect(ref("3¾–4%").range).toBe(true);
    expect(ref("10–15%").range).toBe(true);
    expect(ref("4.835%").range).toBeUndefined();
  });

  it("a chart cannot hold a range: the block fails its shape check (a bar would show one end)", () => {
    const failures = shapeCheck(
      {
        type: "bar_ranked",
        title: "Policy rates",
        items: [
          { label: "Fed", value: ref("3¾–4%", "P3:n1") },
          { label: "RBI repo", value: ref("5.50%", "P3:n3") },
        ],
      },
      "full"
    );
    expect(failures.map((f) => f.reason)).toContain(
      "The bars: 3¾–4% is a range, and a chart draws one value for it (use a table or tiles)"
    );
  });

  it("a chart of single figures still passes (no new failure for a correct chart)", () => {
    const failures = shapeCheck(
      {
        type: "bar_ranked",
        title: "Policy rates",
        items: [
          { label: "US 10-year", value: ref("4.835%", "P3:n2") },
          { label: "RBI repo", value: ref("5.50%", "P3:n3") },
        ],
      },
      "full"
    );
    expect(failures).toEqual([]);
  });
});

describe("precision (job 1cd99503 slide 4: 4.835 printed 4.84, 5.2 printed 5.20)", () => {
  const col = ["4%", "4.835%", "5.50%", "5.2%"].map((w, i) => ref(w, `P3:n${i + 1}`));
  it("a column prints each value as its source writes it, never padded or rounded", () => {
    const u = unitsOf(col);
    expect(u.unit).toBe("%");
    expect(col.map((v) => cellText(v, u))).toEqual(["4", "4.835", "5.50", "5.2"]);
  });

  it("a chart labels each value as written when their decimals differ (never 4.84, never 4.000)", () => {
    const u = unitsOf(col);
    expect(u.same).toBe(false);
    expect(col.map((v) => labelOf(v, u))).toEqual(["4", "4.835", "5.50", "5.2"]);
  });

  it("a value moved to the column's larger scale is exact, with no decimals added", () => {
    const vs = [ref("USD 106.08 billion"), ref("USD 1.5 billion"), ref("USD 780 million")];
    const u = unitsOf(vs);
    expect(u.unit).toBe("USD billion");
    expect(vs.map((v) => cellText(v, u))).toEqual(["106.08", "1.5", "0.78"]);
  });

  it("a range in a column prints as written", () => {
    const v = ref("3¾–4%");
    expect(cellText(v, unitsOf([v]))).toBe("3¾–4%");
  });
});

describe("things that are not figures", () => {
  it('"H-1B" is a visa, not 1 billion (fact P7:n3 in job 1cd99503)', () => {
    expect(read("H-1B litigation and rulemaking")).toEqual([]);
    expect(read("a proposed H-1B fee of $103,265")).toEqual([{ raw: "$103,265", value: 103265 }]);
    expect(read("COVID-19 cases")).toEqual([]);
    expect(read("Refrigerant R-404 is predominant")).toEqual([]);
  });

  describe("a number in a name the material's own table labels use (job 6653fbfc, c-dd10/3 and /11)", () => {
    // P10's material: its table's header names the index; its prose then wrote "The S&P 500 [P10:n1] …".
    const p10 = [
      "The S&P 500 has historically performed well after midterms, gaining an average of 13.7% in the following year [25].",
      "",
      "| Outcome | Avg. one-year S&P 500 gain | Source |",
      "| --- | --- | --- |",
      "| All midterms | 13.7% | [25] |",
    ].join("\n");
    // P2's material: a row labelled with the index.
    const p2 = [
      "| Index | Nov 4 move | Source |",
      "| --- | --- | --- |",
      "| S&P 500 | +1.6% | [6] |",
      "| Nifty 50 | +0.4% | [7] |",
    ].join("\n");

    it("reads the names from the header and the row labels, never from a value cell", () => {
      expect(labelNames(p10)).toEqual(["S&P 500"]);
      expect(labelNames(p2)).toEqual(["Nov 4", "S&P 500", "Nifty 50"]);
      expect(labelNames("| Item | Value |\n| --- | --- |\n| Revenue | Revenue 500 |")).toEqual([]);
    });

    it("the reader leaves the name out of a text whose own tables label it (no fact P10:n1 = 500)", () => {
      expect(readFigures(p10).map((f) => f.raw)).toEqual(["13.7%", "13.7%"]);
    });

    it("the slide check takes a name its material labels as words, not a typed figure", () => {
      expect(strayFigures("Average one-year S&P 500 gain after midterms", labelNames(p10))).toEqual(
        []
      );
      expect(strayFigures("The S&P 500 and the Nifty 50 rose on Nov 4", labelNames(p2))).toEqual(
        []
      );
      expect(strayFigures("Fortune 500 firms led the market", ["Fortune 500"])).toEqual([]);
    });

    it("without the material's label, or written as an amount, the number is still a typed figure", () => {
      expect(strayFigures("Average one-year S&P 500 gain after midterms")).toEqual(["500"]);
      expect(strayFigures("Revenue 500 in the year", labelNames(p2))).toEqual(["500"]);
      expect(strayFigures("Fortune 500 firms led the market", labelNames(p2))).toEqual(["500"]);
      expect(strayFigures("the S&P 500 million fund", labelNames(p2))).toEqual(["500"]);
      expect(strayFigures("the S&P 5,000 level", labelNames(p2))).toEqual(["5,000"]);
      expect(strayFigures("Nifty 24,000 by June", labelNames(p2))).toEqual(["24,000"]);
      expect(readFigures("Revenue 500 in the year")).toHaveLength(1);
    });
  });

  it('"Figure 4.2.8" is a figure number, not 4.2 (deck job 5b46ad24)', () => {
    expect(read("AI Index 2026, Chapter 4 (Economy), Figure 4.2.8 shows")).toEqual([]);
  });

  it("a day of a month is a date (jobs a7d33ab8 slide 2, 6653fbfc slides 3 and 10)", () => {
    for (const t of [
      "The Dow rose {P2:n2} on Nov 4, its best post-midterm session",
      "Index moves on Nov 4 and Nov 5",
      "Apr 2",
      "Apr 9-13",
      "Sep 26",
      "Oct 30",
      "December 11",
      "4 Nov",
      "30th October",
    ])
      expect(strayFigures(t), t).toEqual([]);
  });

  describe("a real figure with no source is still caught", () => {
    it.each([
      ["India's fossil generation fell 52 TWh, or {P3:n8}.", ["52"]], // job 065da5ac slide 6
      ["rose 4% on Nov 4", ["4%"]],
      ["Nov 4%", ["4%"]],
      ["Apr 2 million", ["2"]],
      ["the S&P 5,000 level", ["5,000"]],
      ["Sensex 89,000", ["89,000"]],
      ["Nifty at 24,000", ["24,000"]],
      ["EPS 12.5", ["12.5"]],
    ])("%s", (text, typed) => {
      expect(strayFigures(text)).toEqual(typed);
    });

    it.each([
      ["Sensex 89,000", 89000],
      ["Nifty 24,000", 24000],
      ["the S&P 5,000 level", 5000],
      ["the S&P 500 rose", 500],
      ["the 300-of-404 completion", 404],
      ["revenue of 1B dollars", 1e9],
      ["a fee of $100,000 for H-1B visas", 100000],
    ])("the reader still reads %s", (text, value) => {
      expect(readFigures(text).map((f) => f.value)).toContain(value);
    });
  });
});

/** The attack review of PR 1074 (10 Nov): every input below is the reviewer's own (scratchpad/pr1074/out1.txt, out2.txt). */
describe("review of PR 1074", () => {
  it.each([
    ["| Headcount | Approx. 500 |", 500],
    ["| Employees | Over 1200 |", 1200],
    ["| Stores | Around 340 |", 340],
    ["| Total | Roughly 4500 |", 4500],
    ["| Users | Nearly 900 |", 900],
    ["| Q3 sales | Up 450 |", 450],
    ["| Staff | Some 250 |", 250],
    ["| Price | Est. 120 |", 120],
    ["| Units | Total 980 |", 980],
    ["| Revenue 500 | 12% |", 500],
    ["| S&P 500 | +1.6% |", 500],
  ])(
    "M1: a table row read alone (the chat's claim check) names nothing: %s reads %d",
    (row, value) => {
      expect(labelNames(row)).toEqual([]);
      expect(readFigures(row).map((f) => f.value)).toContain(value);
    }
  );

  it("M1: names come only from a ruled table's header and row labels", () => {
    const ruled = "| Index | Gain |\n|---|---|\n| S&P 500 | +1.6% |\n\nThe S&P 500 rose";
    expect(labelNames(ruled)).toEqual(["S&P 500"]);
    expect(readFigures(ruled).map((f) => f.raw)).toEqual(["+1.6%"]);
    // A label opening with a qualifier is a figure with its qualifier, never a name.
    const buckets =
      "| Segment | Share |\n|---|---|\n| Under 500 employees | 12% |\n| Over 1000 staff | 30% |\n| Year 12 | 4% |";
    expect(labelNames(buckets)).toEqual(["Year 12"]);
    expect(strayFigures("Over 1000 customers", labelNames(buckets))).toEqual(["1000"]);
    expect(strayFigures("Under 500 stores", labelNames(buckets))).toEqual(["500"]);
  });

  it('M3: "from X to Y" is a change only after a change verb; otherwise it stays a range', () => {
    for (const t of [
      "Savings range from 15 to 30 per cent",
      "Prices ranged from $120 to $150",
      "ranging from 15 to 30 per cent",
    ])
      expect(
        readFigures(t).every((f) => f.range),
        t
      ).toBe(true);
    for (const t of [
      "Australia moved from 94.8 to 130.4",
      "Revenue rose from $120m to $150m",
      "it went only from 120.1 to 130.5",
      "Prices fell from 150 to 120",
    ])
      expect(
        readFigures(t).some((f) => f.range),
        t
      ).toBe(false);
    expect(ref("15 to 30%").range).toBe(true);
  });

  it("4: the hyphen rule keeps quantities after a dash; one-letter codes are names", () => {
    expect(read("Sales-1,200 units")).toEqual([{ raw: "1,200", value: 1200 }]);
    expect(read("Net Loss-450")).toEqual([{ raw: "450", value: 450 }]);
    expect(read("Phase-300 trial")).toEqual([{ raw: "300", value: 300 }]);
    expect(read("Mid-500 range")).toEqual([{ raw: "500", value: 500 }]);
    expect(read("H-1B visas")).toEqual([]);
    expect(read("R-404 refrigerant")).toEqual([]);
  });

  it("5: a year before an amount is a date only after 'in' or a period word", () => {
    expect(readFigures("costs 1999 to $2,100").map((f) => [f.value, f.range])).toEqual([
      [1999, true],
      [2100, true],
    ]);
    expect(read("between 1950 to $2,000 per seat").map((f) => f.value)).toEqual([1950, 2000]);
    expect(read("$0 in 2024 to $1,509M")).toEqual([
      { raw: "$0", value: 0 },
      { raw: "$1,509M", value: 1_509_000_000 },
    ]);
  });

  it("8: a year is never the whole part of a fraction", () => {
    expect(read("In 2024 ½ of sales")).toEqual([{ raw: "½", value: 0.5 }]);
    expect(read("rates of 22 ½%")).toEqual([{ raw: "22 ½%", value: 22.5 }]);
  });

  it.each([
    [["12", "0.000123"], ["12", "0.000123"], false],
    [["$1.23456789 billion", "$2 billion"], ["1.23456789", "2"], false],
    [["4", "4.835", "5.50"], ["4", "4.835", "5.50"], false],
    [["4.835%", "4.8350%"], ["4.835", "4.8350"], false],
    [["$999.9995 million", "$1 billion"], ["0.9999995", "1"], false],
    [["4.50", "4.25"], ["4.50", "4.25"], true],
    [["USD 106.08 billion", "USD 99.10 billion"], ["106.08", "99.10"], true],
  ])(
    "6: chart labels print %j as %j (one label format only when shared: %s)",
    (written, labels, same) => {
      const vs = written.map((w, i) => ref(w, `k${i}`));
      const u = unitsOf(vs);
      expect(vs.map((v) => labelOf(v, u))).toEqual(labels);
      expect(u.same).toBe(same);
      if (same) expect(u.decimals).toBe((labels[0]!.split(".")[1] ?? "").length);
    }
  );
});
