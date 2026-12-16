/**
 * The 18 Nov re-test 2 of simplesheets (after #1172), with no paid call. Moe told the analyst growth, share and price
 * were his own ("€5,000 manufacturer ASP (my default…)", "Three inputs are assumptions"), and the workbook labelled all
 * six inputs "Source":
 *   - the 1.5% share quoted a chart's axis, "0.00% 0.50% 1.00% 1.50% … 85,000";
 *   - the €5,000 price quoted an unrelated "…investment cost threshold with €5 000";
 *   - the 5/10/15% growth scenarios quoted past growth rates for 2015–2021;
 * and the Bench's line said "Of its 6 inputs, 6 are from your sources". Code now keeps "source" only where it can prove
 * one; when in doubt, it is Moe's assumption, kept and marked.
 */
import { describe, expect, it } from "vitest";
import type { Cell, Declared, WorkbookCells } from "@simplesurface/sheets-engine";
import type { MakerSource } from "../../file-maker/types.js";
import { madeLine, resultLine, type FileOutcome } from "../../file-maker/outcome.js";
import { finishSimplesheet, inputCountsOf } from "../../file-maker/simplesheet.js";
import type { BoxRun } from "../../file-maker/types.js";
import { FIXED_INPUTS, WALK_ASK, WALK_SOURCES, walkFixture } from "./fixtures/walk.js";
import { cleanCitations } from "../../moe-next/cite.js";
import { newEvidence } from "../../moe-next/evidence.js";
import {
  citedFacts,
  moesOwnWords,
  numberRun,
  quoteProves,
  reconcileInputs,
} from "../provenance.js";

const EHPA: MakerSource = {
  n: 3,
  title: "Market data - European Heat Pump Association",
  url: "https://www.ehpa.org/market-data",
  text: "Heat pump sales rose 13% in 2025, hitting 2.9 million in 21 European countries, after two years of decline.",
};
const NATURE: MakerSource = {
  n: 6,
  title: "Heating up the global heat pump market",
  url: "https://www.nature.com/articles/heat-pump-market",
  text:
    "Page 1: This trend continued in 2021 with market growth of 15% in 2021, capping a run of consistent yearly " +
    "growth above 5% since 2015. Before that, the market had been growing by around 10% per year.",
};
const THESIS: MakerSource = {
  n: 7,
  title: "Economic Viability of Air-to-Water Heat Pumps",
  url: "https://urn.kb.se/resolve?urn=urn:nbn:se:kth:diva-1",
  text:
    "Page 41: Figure 12. Payback against the share of heat demand\n" +
    "0.00% 0.50% 1.00% 1.50% 2.00% 2.50% 3.00% 3.50% 4.00% 4.50% 15,000 25,000 35,000 45,000 55,000 65,000 75,000 85,000\n" +
    "As Figure 13 illustrates, a change of heat pump SPF from 2.8 to 3.4 could lead to an increase of the upper limit " +
    "of the investment cost threshold with €5 000. Our share of the Austrian market is 1.5% of unit sales, the " +
    "survey finds.",
};
const SOURCES = [EHPA, NATURE, THESIS];

/** The walk's answer, as Moe wrote it: the market cited, the three assumptions declared his own (two carry marks). */
const ANSWER =
  "## Answer 1\n\nMarket size: heat pump sales hit 2.9 million in 2025 across 21 countries, up 13% [3].\n\n" +
  "The model: one Inputs sheet and a Model sheet with low/base/high scenarios over 2026–2030. Three inputs are " +
  "assumptions, so I've set defaults you can change to your own:\n\n" +
  "- Growth (annual): low 5%, base 10%, high 15% [6]\n" +
  "- Our share: 1.5% (my default for a mid-size maker) [7]\n" +
  "- Price per unit: €5,000 manufacturer ASP (my default, between the UK equipment figure and the Swedish " +
  "installed price) [7]\n\n" +
  "At base (2.9m units × 1.5% × €5,000), year-1 revenue is about €218 million.\n\n## Sources\n[3] EHPA\n[6] Nature\n[7] KTH";
/** The offer's request, as offerArgs passes it: Moe's own clauses marked. */
const ASSUMPTIONS =
  "Moe's assumption: Growth scenarios (annual, 2026–2030): low 5%; Moe's assumption: base 10%; " +
  "Moe's assumption: high 15%; Moe's assumption: our market share: 1.5%; " +
  "Moe's assumption: price per unit: €5,000 manufacturer ASP";

/** The walk's Inputs sheet: the switch in B1, growth by scenario on row 5, then market, share and price. */
function walkBook(): WorkbookCells {
  const cells = (rows: [string, Cell][]) => new Map(rows);
  return {
    sheets: [
      {
        name: "Inputs",
        cells: cells([
          ["A1", { v: "Scenario (1 Low, 2 Base, 3 High)" }],
          ["B1", { v: 2 }],
          ["A4", { v: "Input" }],
          ["B4", { v: "Low" }],
          ["C4", { v: "Base" }],
          ["D4", { v: "High" }],
          ["A5", { v: "Market growth (annual)" }],
          ["B5", { v: 0.05 }],
          ["C5", { v: 0.1 }],
          ["D5", { v: 0.15 }],
          ["A9", { v: "Market size 2025 (m units)" }],
          ["B9", { v: 2.9 }],
          ["A10", { v: "Our market share" }],
          ["B10", { v: 0.015 }],
          ["A11", { v: "Price per unit (manufacturer ASP, EUR)" }],
          ["B11", { v: 5000 }],
        ]),
      },
      {
        name: "Model",
        cells: cells([
          ["A2", { v: 2026 }],
          ["B2", { f: "Inputs!$B$9*(1+INDEX(Inputs!$B$5:$D$5,Inputs!$B$1))", v: 3.19 }],
          ["C2", { f: "Inputs!$B$10", v: 0.015 }],
          ["D2", { f: "Inputs!$B$11", v: 5000 }],
        ]),
      },
    ],
    names: [],
    wouldLose: [],
  };
}

const decl = (over: Partial<Declared> & Pick<Declared, "cell" | "label">): Declared => ({
  sheet: "Inputs",
  basis: "source",
  source: "",
  where: "",
  quote: "",
  url: "",
  switch: false,
  ...over,
});

/** The maker's six declarations, as the walk's Sources sheet showed them: every one "Source". */
const MAKERS: Declared[] = [
  decl({ cell: "B1", label: "Scenario", basis: "assumption", switch: true }),
  decl({
    cell: "B5",
    label: "Market growth (annual), low",
    source: NATURE.title,
    quote: "capping a run of consistent yearly growth above 5% since 2015",
  }),
  decl({
    cell: "C5",
    label: "Market growth (annual), base",
    source: NATURE.title,
    quote: "Before that, the market had been growing by around 10% per year.",
  }),
  decl({
    cell: "D5",
    label: "Market growth (annual), high",
    source: NATURE.title,
    quote: "This trend continued in 2021 with market growth of 15% in 2021",
  }),
  decl({
    cell: "B9",
    label: "Market size 2025 (m units)",
    source: EHPA.title,
    quote: "Heat pump sales rose 13% in 2025, hitting 2.9 million in 21 European countries",
  }),
  decl({
    cell: "B10",
    label: "Our market share",
    source: THESIS.title,
    quote:
      "0.00% 0.50% 1.00% 1.50% 2.00% 2.50% 3.00% 3.50% 4.00% 4.50% 15,000 25,000 35,000 45,000 55,000 65,000 75,000 85,000",
  }),
  decl({
    cell: "B11",
    label: "Price per unit (manufacturer ASP, EUR)",
    source: THESIS.title,
    quote:
      "As Figure 13 illustrates, a change of heat pump SPF from 2.8 to 3.4 could lead to an increase of the upper " +
      "limit of the investment cost threshold with €5 000",
  }),
];

const page = (n: number) => `page ${n}`;
const run = (over: { inputs?: Declared[]; facts?: boolean; moes?: string[] } = {}) => {
  const rec = reconcileInputs({
    book: walkBook(),
    inputs: over.inputs ?? MAKERS,
    facts: over.facts === false ? [] : citedFacts({ answer: ANSWER, sources: SOURCES }),
    said: "Build a working 5-year revenue model for a mid-size European heat pump manufacturer.",
    sources: SOURCES,
    page,
    moes: over.moes ?? [],
  });
  return { rec, by: new Map(rec.inputs.map((d) => [d.cell, d])) };
};

describe("rule 2: a source needs a cited fact or a quote that states the input", () => {
  it("the walk's three quotes prove nothing, even with no word from the chat: each is Moe's assumption", () => {
    const { by, rec } = run({ facts: false });
    // The chart's axis for the 1.5% share, and the unrelated "€5 000" sentence for the price.
    expect(by.get("B10")).toMatchObject({
      basis: "assumption",
      where: "No source found",
      quote: "",
    });
    expect(by.get("B11")).toMatchObject({
      basis: "assumption",
      where: "No source found",
      quote: "",
    });
    // Past growth rates for 2026–2030 scenarios (rule 3: the switch picks among them).
    for (const c of ["B5", "C5", "D5"])
      expect(by.get(c)).toMatchObject({ basis: "assumption", where: "No source found" });
    // A real sentence stating the market's size is a source, with no cited fact needed.
    expect(by.get("B9")).toMatchObject({ basis: "source", source: EHPA.title });
    expect(rec.changes).toEqual(
      expect.arrayContaining([
        "Inputs!B10 source → assumption (No source found)",
        "Inputs!B11 source → assumption (No source found)",
        "Inputs!C5 source → assumption (a scenario's value)",
      ])
    );
  });

  it("reads a quote as a sentence: an axis is a run of numbers, an unrelated figure shares no word with the label", () => {
    expect(numberRun(MAKERS[5]!.quote)).toBe(true);
    expect(numberRun("Vaillant 25.8%")).toBe(false);
    expect(numberRun("Heat pump sales rose 13% in 2025, hitting 2.9 million")).toBe(false);
    const text = THESIS.text.toLowerCase().replace(/\s+/g, " ");
    expect(
      quoteProves(MAKERS[6]!.quote, "Price per unit (manufacturer ASP, EUR)", 5000, text)
    ).toBe(false);
    // The value with its unit: 1.5% is the share 0.015, never 1.5 units, and the label's word is in the sentence.
    const share = "Our share of the Austrian market is 1.5% of unit sales";
    expect(quoteProves(share, "Our market share", 0.015, text)).toBe(true);
    expect(quoteProves(share, "Our market share", 1.5, text)).toBe(true);
    expect(quoteProves(share, "Our market share", 0.15, text)).toBe(false);
    // A quote not in any source proves nothing.
    expect(quoteProves("Our share is 1.5%", "Our market share", 0.015, text)).toBe(false);
  });

  it("a cited fact stays a source, whatever the maker declared", () => {
    const { by } = run({
      inputs: [
        decl({ cell: "B1", label: "Scenario", basis: "assumption", switch: true }),
        decl({ cell: "B9", label: "Market size 2025 (m units)", basis: "assumption" }),
      ],
    });
    expect(by.get("B9")).toMatchObject({ basis: "source", source: EHPA.title, url: EHPA.url });
  });
});

describe("rule 1: what the analyst was told wins", () => {
  const moes = moesOwnWords({
    answer: ANSWER,
    assumptions: ASSUMPTIONS,
    mark: "Moe's assumption: ",
  });

  it("reads Moe's own figures from the offer's marked clauses and the answer's 'my default' and its list", () => {
    expect(moes).toEqual(
      expect.arrayContaining([
        "price per unit: €5,000 manufacturer ASP",
        "- Growth (annual): low 5%, base 10%, high 15% [6]",
        expect.stringContaining("Our share: 1.5% (my default"),
      ])
    );
    // The market's cited size is no declaration of Moe's.
    expect(moes.some((m) => m.includes("2.9 million"))).toBe(false);
  });

  it("a sentence where Moe calls a figure his own cites no fact, whatever mark it carries", () => {
    const facts = citedFacts({ answer: ANSWER, sources: SOURCES });
    expect(facts.some((f) => f.values.includes(5000))).toBe(false);
    expect(facts.some((f) => f.pct && f.values.includes(1.5))).toBe(false);
    expect(facts.some((f) => f.pct && [5, 10, 15].some((v) => f.values.includes(v)))).toBe(false);
    expect(
      facts.find((f) => f.values.some((v) => Math.abs(v - 2.9e6) < 1)) ?? facts[0]
    ).toMatchObject({
      source: EHPA.title,
    });
  });

  it("the walk end to end: 1 input from the sources, 5 Moe's assumptions", () => {
    const { by } = run({ moes });
    for (const c of ["B5", "C5", "D5", "B10", "B11"])
      expect(by.get(c), c).toMatchObject({
        basis: "assumption",
        where: "No source found",
        url: "",
      });
    expect(by.get("B9")).toMatchObject({ basis: "source", source: EHPA.title });
  });

  it("Moe's declaration wins over the maker's label even when a source states the figure", () => {
    const { by, rec } = run({
      moes,
      inputs: [
        decl({
          cell: "B10",
          label: "Our market share",
          source: THESIS.title,
          quote: "Our share of the Austrian market is 1.5% of unit sales",
        }),
      ],
      facts: false,
    });
    expect(by.get("B10")).toMatchObject({ basis: "assumption", where: "No source found" });
    expect(rec.changes).toContain(
      "Inputs!B10 source → assumption (Moe told the analyst it is his)"
    );
    // With no word from Moe, the same real sentence is a source.
    expect(
      run({
        inputs: [
          decl({
            cell: "B10",
            label: "Our market share",
            quote: "Our share of the Austrian market is 1.5% of unit sales",
            source: THESIS.title,
          }),
        ],
        facts: false,
      }).by.get("B10")
    ).toMatchObject({ basis: "source" });
  });
});

describe("the counts line, on the card and the Bench", () => {
  const outcome = {
    outcome: "clean",
    inputs: { source: 1, analyst: 0, assumption: 5 },
  } as FileOutcome;

  it("says whose the inputs are, from the reconciled counts", () => {
    expect(madeLine(outcome)).toBe(
      "Made. Of its 6 inputs, 1 is from your sources and 5 are Moe's assumptions."
    );
    expect(madeLine({ outcome: "clean" } as FileOutcome)).toBeNull();
    expect(madeLine({ ...outcome, outcome: "failed" })).toBeNull();
  });
});

describe("an internal tag never reaches Moe's answer", () => {
  it('"[C-model]" goes; "C-suite" stays', () => {
    const ev = newEvidence();
    const { answer } = cleanCitations(
      "Revenue compounds to €350.3 million in 2030 [C-model]. The C-suite signs off.",
      ev
    );
    expect(answer).toBe("Revenue compounds to €350.3 million in 2030. The C-suite signs off.");
  });
});

// Kept beside resultLine so the Bench line and the card read one sentence.
it("the Bench line starts with the card's counts line", () => {
  const o = {
    outcome: "clean",
    inputs: { source: 1, analyst: 0, assumption: 5 },
    untraced: [],
    problemsLeft: [],
  } as unknown as FileOutcome;
  expect(resultLine(o).startsWith(madeLine(o)!)).toBe(true);
});

describe("the Bench's counts read the reconciled record", () => {
  it("finishing a round rewrites inputs.json, and the counts follow it", () => {
    const raw = walkFixture("fixed-model.xlsx");
    const wire = (name: string, b: Uint8Array) => ({
      name,
      base64: Buffer.from(b).toString("base64"),
    });
    const sources: MakerSource[] = WALK_SOURCES.map((s, i) => ({
      n: i + 1,
      title: s.title,
      url: `https://example.com/${i + 1}`,
      text: s.text,
    }));
    const done = finishSimplesheet(
      [wire("Model.xlsx", raw), wire("inputs.json", Buffer.from(JSON.stringify(FIXED_INPUTS)))],
      { said: WALK_ASK, request: WALK_ASK, sources, facts: [], moes: [] }
    );
    const counts = inputCountsOf({
      files: done.files.map((f) => ({ name: f.name, bytes: Buffer.from(f.base64, "base64") })),
    } as unknown as BoxRun);
    // The base price quoted from the Italy study is one scenario's value, cited by no answer: Moe's assumption.
    expect(counts).toEqual({ source: 1, analyst: 0, assumption: 9 });
  });
});
