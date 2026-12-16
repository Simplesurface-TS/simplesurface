/**
 * What the analyst's messages hold (moe-next/asks.ts): the ask words a filing's record shows (never a decision), and an
 * assumption, slide count or reader only when the analyst said it. No model call.
 */
import { describe, expect, it } from "vitest";
import * as asks from "../asks.js";
import {
  askMatches,
  inTheirWords,
  moesAssumptionNote,
  numbersOf,
  offerArgs,
  saysNothing,
  splitAssumptions,
} from "../asks.js";

/** Whether the record says the message held ask words. */
const holdsAskWords = (message: string, before?: string) =>
  askMatches(message, before).report !== null;

describe("askMatches: the ask words a filing's record shows", () => {
  it("finds the words in a message that asks for something to go into the simpledoc", () => {
    for (const m of [
      "Put this in the report.",
      "Add that to part 3",
      "Please add it to my simple.doc",
      "Write a table of contents for the working document",
      "file it under the supplier section",
      "Add everything",
      "Start a report on German pod prices",
    ])
      expect(holdsAskWords(m), m).toBe(true);
  });

  it("finds none in a plain question", () => {
    for (const m of [
      "How big is the German pod market?",
      "And in France?",
      "What do suppliers charge for compostable pods?",
    ])
      expect(holdsAskWords(m), m).toBe(false);
  });

  it("a short yes is read with Moe's own question", () => {
    expect(askMatches("Yes", "Should I put the table in the report?").report).toBe("put the table");
    expect(holdsAskWords("yes please", "Which year do you want?")).toBe(false);
    expect(holdsAskWords("Yes, but only the Italian figures and nothing else for now please")).toBe(
      false
    );
  });

  it("12 Nov: a document named as a source is not the simpledoc (round 4bf88aa2)", () => {
    for (const m of [
      "Using Atlas Copco's 2024 annual report, what was Compressor Technique's revenue in 2024, its organic growth, and its operating margin? Cite the pages.",
      "What does the 10-K report say about margins?",
      "Summarise the quarterly report",
      "Which analyst report is most bearish?",
      "Check the sustainability report for scope 3 emissions",
    ])
      expect(holdsAskWords(m), m).toBe(false);
    for (const [m, words] of [
      ["put this in the report", "put this"],
      ["add it to my report", "add it"],
      ["Start a report on German pod prices", "report"],
      ["Using the annual report, find the 2024 margin and put it in the report", "put it"],
      ["Take the annual report's revenue and add it to the report", "add it"],
    ] as const)
      expect(askMatches(m).report, m).toBe(words);
  });

  it("11 Nov: the words are a record, never a gate (no test that decides is exported)", () => {
    expect(asks).not.toHaveProperty("asksForReport");
  });
});

describe("C4b: make_file reads no word pattern", () => {
  it("the file-word, go-ahead and storyline tests are gone", () => {
    for (const gone of ["asksForFile", "isGoAhead", "pendingFileAsk"])
      expect(asks).not.toHaveProperty(gone);
  });
});

describe("what the analyst said", () => {
  it("numbersOf reads digits with grouping and number words", () => {
    expect(
      [...numbersOf("growth of 8%, 1,200 units, twelve slides, forty-five days")].sort()
    ).toEqual(["1200", "12", "45", "8"].sort());
  });

  it("a value is theirs when every number in it is a number they wrote; a value with none, when most words are", () => {
    const said = "Model GSK India with 8% growth and a 12% discount rate, for our lenders.";
    expect(inTheirWords("8% growth", said)).toBe(true);
    expect(inTheirWords("10% growth", said)).toBe(false);
    expect(inTheirWords("our lenders", said)).toBe(true);
    expect(inTheirWords("the board of directors", said)).toBe(false);
  });

  it("assumptions are split clause by clause: the analyst's, and the ones Moe added", () => {
    const said = "Build a DCF with 8% revenue growth and a 12% discount rate.";
    const out = splitAssumptions("8% revenue growth; 12% discount rate; 3% terminal growth", said);
    expect(out.theirs).toBe("8% revenue growth; 12% discount rate");
    expect(out.moes).toEqual(["3% terminal growth"]);
    expect(splitAssumptions("5% churn", said)).toEqual({ theirs: null, moes: ["5% churn"] });
  });

  it("make_file's slide count and reader go on as Moe gave them, never dropped", () => {
    const said = "Make slides on pods.";
    const out = offerArgs({ what: "slides", slides: 9, reader: "the board of directors" }, said);
    expect(out.args).toEqual({ what: "slides", slides: 9, reader: "the board of directors" });
    expect(out.moes).toEqual([]);
  });

  it("an assumption Moe added goes on marked as Moe's, and the offer's note says so", () => {
    const said = "Model GSK India with 8% growth.";
    const out = offerArgs({ what: "a model", assumptions: "8% growth; 15% margin" }, said);
    expect(out.moes).toEqual(["15% margin"]);
    expect(out.args.assumptions).toBe("8% growth; Moe's assumption: 15% margin");
    expect(out.args.moesAssumptions).toEqual(["15% margin"]);
    expect(moesAssumptionNote({ extra: out.args as Record<string, unknown> })).toBe(
      "Moe's assumption: 15% margin."
    );
    // The analyst's own assumptions carry no mark and no note.
    const own = offerArgs({ what: "a model", assumptions: "8% growth" }, said);
    expect(own.args.assumptions).toBe("8% growth");
    expect(own.args).not.toHaveProperty("moesAssumptions");
    expect(moesAssumptionNote({ extra: own.args })).toBeUndefined();
    expect(moesAssumptionNote(null)).toBeUndefined();
  });

  it("an assumption that says nothing ('Moe's defaults') is not passed on, and the offer shows no empty line (walk 11 Nov)", () => {
    const said = "Build me a 5-year revenue model with base/high/low scenarios.";
    expect(saysNothing("Moe's defaults")).toBe(true);
    expect(saysNothing("Moe’s own default assumptions")).toBe(true);
    expect(saysNothing("standard assumptions")).toBe(true);
    expect(saysNothing("8% growth")).toBe(false);
    expect(saysNothing("base growth from the 2024 trend")).toBe(false);
    const empty = offerArgs({ what: "a model", assumptions: "Moe's defaults" }, said);
    expect(empty.moes).toEqual([]);
    expect(empty.args).not.toHaveProperty("assumptions");
    expect(empty.args).not.toHaveProperty("moesAssumptions");
    const mixed = offerArgs(
      { what: "a model", assumptions: "Moe's defaults; 4% base growth" },
      said
    );
    expect(mixed.args.assumptions).toBe("Moe's assumption: 4% base growth");
    expect(moesAssumptionNote({ extra: mixed.args })).toBe("Moe's assumption: 4% base growth.");
    // An offer stored before: its empty line is not shown.
    expect(moesAssumptionNote({ extra: { moesAssumptions: ["Moe's defaults"] } })).toBeUndefined();
  });
});

describe("a typed go-ahead for the simpledoc", () => {
  it("'looks right, go' is read with the storyline Moe showed, so the record holds the ask", () => {
    expect(holdsAskWords("Looks right, go.", "The storyline for the report: 1. Size ...")).toBe(
      true
    );
    expect(holdsAskWords("Looks right, go.", "What year do you mean?")).toBe(false);
  });
});

describe("the 17 Nov heat pump walk's offer (simplesheets phase 1)", () => {
  const said =
    "Build a working 5-year revenue model for a mid-size European heat pump manufacturer: inputs on one sheet (market " +
    "size, growth, our share, price per unit), each sourced or marked as my assumption, live formulas, and low/base/high scenarios.";
  const { args, moes } = offerArgs(
    {
      what: "A 5-year revenue model",
      assumptions:
        "Annual market growth: low −5%, base +5%, high +15%; Our share of the European market: base 1.0% (low 0.5%, high 2.0%)",
    },
    said
  );

  it("never takes a −5% growth for the analyst's because they asked for a 5-year model", () => {
    expect(inTheirWords("low −5%", said, { years: false })).toBe(false);
    expect(inTheirWords("base +5%", said, { years: false })).toBe(false);
    // Their own figure still is theirs, sign and per cent alike.
    expect(inTheirWords("growth 6%", "use 6% growth", { years: false })).toBe(true);
    expect(inTheirWords("growth −6%", "use 6% growth", { years: false })).toBe(false);
    expect(moes).toHaveLength(4);
  });

  it("keeps each list item with its subject, and the card shows the list once, nothing dangling", () => {
    expect(moes).toContain("Annual market growth: high +15%");
    const note = moesAssumptionNote({ extra: args })!;
    expect(note).toContain("Annual market growth: low −5%, base +5%, high +15%");
    expect(note).not.toMatch(/;\s*high \+15%/);
  });
});
