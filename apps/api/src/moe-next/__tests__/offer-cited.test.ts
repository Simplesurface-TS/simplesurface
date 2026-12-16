/**
 * The offer card's lists (walk 18 Nov, defect 4): a figure an earlier answer cited, its source holding it, goes on as a
 * source figure, never under "Moe's assumptions" (the IEA's 13% growth, Sweden's €13,000 and the UK's £3,760 did), and a
 * list cut at the setting says how many more there are instead of dropping them.
 */
import { describe, expect, it } from "vitest";
import { moesAssumptionNote, offerArgs } from "../asks.js";
import { citedSentences, citedSourceOf } from "../sourced-figures.js";

const STORED = [
  {
    sourceId: "src-iea",
    title: "The Future of Heat Pumps (IEA)",
    url: "https://www.iea.org/reports/the-future-of-heat-pumps",
    text: "Page 3:\nGlobal heat pump sales grow 13% a year to 2030 in the Announced Pledges Scenario.",
  },
  {
    sourceId: "src-costs",
    title: "Heat pump installation costs in Europe",
    url: "https://www.nesta.org.uk/report/heat-pump-costs",
    text: "An installation costs around €13,000 in Sweden. In the UK the average came to £3,760 after grants.",
  },
];

/** The chat as stored: an answer's text segments, each citation after the sentence it backs. */
const MESSAGES = [
  { role: "user", segments: [{ type: "text", text: "What do heat pumps cost in Europe?" }] },
  {
    role: "assistant",
    segments: [
      { type: "text", text: "The IEA expects sales to grow 13% a year to 2030." },
      { type: "cite", sourceIds: ["src-iea"] },
      { type: "text", text: " An install costs about €13,000 in Sweden and £3,760 in the UK." },
      { type: "cite", sourceIds: ["src-costs"] },
    ],
  },
];

describe("figures the chat cited", () => {
  it("reads each cited sentence with the sources its citation names", () => {
    expect(citedSentences(MESSAGES)).toEqual([
      { text: "The IEA expects sales to grow 13% a year to 2030.", sourceIds: ["src-iea"] },
      {
        text: "An install costs about €13,000 in Sweden and £3,760 in the UK.",
        sourceIds: ["src-costs"],
      },
    ]);
  });

  it("puts the walk's three cited figures on the card as source figures, not Moe's assumptions", () => {
    const cited = citedSentences(MESSAGES);
    const out = offerArgs(
      {
        format: "xlsx",
        what: "Build a 5-year revenue model for a European heat pump maker",
        assumptions:
          "High growth 13% (IEA); Sweden install cost €13,000; UK install cost £3,760; base share 4%",
      },
      "Build a 5-year revenue model for a European heat pump maker",
      null,
      STORED,
      cited
    );
    expect(out.sourced.map((s) => s.source)).toEqual([
      "The Future of Heat Pumps (IEA)",
      "Heat pump installation costs in Europe",
      "Heat pump installation costs in Europe",
    ]);
    expect(out.sourced[0]).toMatchObject({ url: STORED[0]!.url, page: 3 });
    expect(out.moes).toEqual(["base share 4%"]);
  });

  it("never sources a figure the chat did not cite, though a source holds it", () => {
    expect(citedSourceOf("Sweden install cost €13,000", [], STORED)).toBeNull();
    expect(
      citedSourceOf(
        "Growth 13%",
        [{ text: "Sales grow 13%.", sourceIds: ["src-iea"] }],
        [{ ...STORED[0]!, text: "No such figure here." }]
      )
    ).toBeNull();
  });
});

describe("the card's list of Moe's assumptions", () => {
  it("says how many more there are past the setting, never drops them silently", () => {
    const note = moesAssumptionNote({
      extra: { moesAssumptions: ["a 1%", "b 2%", "c 3%", "d 4%", "e 5%", "f 6%"] },
    });
    expect(note).toBe("Moe's assumptions: a 1%; b 2%; c 3%; d 4%; and 2 more.");
  });
});
