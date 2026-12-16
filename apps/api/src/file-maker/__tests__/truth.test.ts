/**
 * What the Excel card says is true (item 14): a figure the material prints is never listed as untraced, a total the
 * source states without its parts is information (never a failure), and a total that really does not add up is said
 * plainly.
 */
import { describe, expect, it } from "vitest";
import { dropTraced, numbersIn, NumberIndex } from "../trace.js";
import { briefingLine, outcomeFacts, outcomeOf, resultLine, type FileOutcome } from "../outcome.js";
import type { MakeFileResult, UntracedFigure } from "../types.js";

const fig = (value: number, label = "Orders received Value (MSEK)"): UntracedFigure => ({
  where: "Facts!C2",
  sheet: "Facts",
  cell: "C2",
  label,
  value,
});

describe("number reading", () => {
  const v = (t: string) => numbersIn(t).map((n) => n.value);

  it("reads thousands commas, Indian grouping, space-grouped thousands and a decimal comma", () => {
    expect(v("SEK 1,234,567")).toContain(1234567);
    expect(v("₹10,71,174 crore")).toContain(1071174);
    expect(v("Orders received 33 160 MSEK")).toContain(33160);
    expect(v("Orders received 33 160 MSEK")).toContain(33160);
    expect(v("1 234 567,89 TSEK")).toContain(1234567.89);
    expect(v("margin 21,3 %")).toContain(21.3);
    // The plain reading is still there: nothing is ever harder to find.
    expect(v("33 160")).toEqual(expect.arrayContaining([33, 160, 33160]));
  });

  it("a year followed by a number is not one number", () => {
    expect(v("in 2025 100 units")).not.toContain(2025100);
  });

  it("a figure written to decimals stands for what rounds to it, not for anything near it", () => {
    const idx = new NumberIndex(numbersIn("orders SEK 34.2 billion"));
    expect(idx.has(34159)).toBe(true);
    expect(idx.has(34100)).toBe(false);
    // Two figures shown only (4.2) are too coarse to vouch for 4,170.
    expect(new NumberIndex(numbersIn("margin 4.2%")).has(4170)).toBe(false);
  });
});

describe("dropTraced", () => {
  const texts = [
    "## Answer 1\n\nOrders received were SEK 33.2 billion [1].",
    "Source [1]: Orders received 33 160 MSEK (31 489 a year earlier). Revenues 10,71,174 crore.",
    "The analyst: instant 40, roast 35, ready-to-drink 20.",
  ];

  it("a traced figure is not listed: in the source with a space, in the answer rounded, in Indian grouping", () => {
    expect(dropTraced([fig(33160), fig(31489), fig(1071174), fig(40)], texts)).toEqual([]);
  });

  it("a figure found nowhere is still listed", () => {
    const listed = dropTraced([fig(33160), fig(48213, "Made up Value (MSEK)")], texts);
    expect(listed.map((u) => u.value)).toEqual([48213]);
  });

  it("with no readable text, nothing is claimed traced", () => {
    expect(dropTraced([fig(1)], [""])).toHaveLength(1);
  });
});

const outcome = (over: Partial<FileOutcome> = {}): FileOutcome => ({
  outcome: "clean",
  untraced: [],
  problemsLeft: [],
  spentUsd: 0.1,
  rounds: [],
  stopNote: null,
  answers: [],
  notes: [],
  checked: { figures: 10, tied: 0, cantTie: [] },
  ...over,
});

const statedTotals = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    what: `Share ${i + 1}`,
    reason: "exact components not supplied",
  }));

describe("the card line on totals", () => {
  it("20 totals the source states without their parts: information for Moe, not on the card", () => {
    const line = resultLine(
      outcome({
        checked: { figures: 40, tied: 0, cantTie: statedTotals(20), stated: 20, broken: 0 },
      })
    );
    expect(line).toBe("Made. Every figure is from your material.");
    expect(line).not.toMatch(/stated by the source|couldn't be tied|not tied|fail|trace/i);
    expect(line).not.toContain("the totals tie");
    // Moe's briefing still has them.
    expect(
      briefingLine(
        outcome({
          checked: { figures: 40, tied: 0, cantTie: statedTotals(20), stated: 20, broken: 0 },
        })
      )
    ).toContain("Totals the source states without their parts (information, not a fault)");
  });

  it("one to three such totals are named for Moe; more are counted; none is on the card", () => {
    const one = outcome({ checked: { figures: 5, tied: 0, cantTie: statedTotals(1), stated: 1 } });
    expect(resultLine(one)).not.toContain("Share 1");
    expect(briefingLine(one)).toContain("Share 1");
    const many = outcome({ checked: { figures: 5, tied: 0, cantTie: statedTotals(4), stated: 4 } });
    expect(resultLine(many)).not.toMatch(/stated|Share/);
    expect(briefingLine(many)).toContain("Share 4");
  });

  it("a total that really does not add up is flagged plainly, once", () => {
    const o = outcome({
      outcome: "problems-left",
      problemsLeft: [
        "Tie broken, Ties row 4 (Total sales): ours 95, the source says 100. Your parts or rows are wrong.",
      ],
      checked: {
        figures: 4,
        tied: 1,
        cantTie: [],
        stated: 1,
        broken: 1,
        mismatches: [{ what: "Total sales", ours: 95, source: 100 }],
      },
    });
    expect(resultLine(o)).toBe(
      "Made. 1 total doesn't add up: Total sales (the parts give 95, the source says 100)."
    );
    expect(briefingLine(o)).toContain("1 total doesn't add up: Total sales");
  });

  it("the chat voice gets nothing about stated totals, and never an open problem for them", () => {
    const facts = outcomeFacts(
      outcome({ checked: { figures: 5, tied: 0, cantTie: statedTotals(3), stated: 3, broken: 0 } })
    );
    // Not even a count reaches the voice: it is the source's business, not the analyst's.
    expect(facts.counts).toEqual({});
    expect(facts.unresolved).toEqual([]);
  });
});

describe("what the box reports is kept on the job", () => {
  const result = (ties: object): MakeFileResult => ({
    outcome: "clean",
    file: null,
    problemsLeft: [],
    untraced: [],
    details: { data: { figures: 12 }, ties },
    summary: "",
    rounds: [],
    spentUsd: 0,
    trace: [],
    stopNote: null,
  });

  it("checked carries the declared totals and the broken ties", () => {
    const o = outcomeOf(
      result({
        rows: 2,
        stated: 20,
        broken: [
          { row: 4, what: "Total sales", ours: 95, source: 100 },
          { row: 5, what: "Other", self_tie: "=Facts!C9", ours: 1, source: 1 },
        ],
        cant_tie: [{ what: "Share 1", reason: "can't tie: exact components not supplied" }],
      }),
      { answers: [1], notes: [] }
    );
    expect(o.checked).toMatchObject({
      figures: 12,
      tied: 2,
      stated: 20,
      broken: 2,
      cantTie: [{ what: "Share 1", reason: "exact components not supplied" }],
      mismatches: [{ what: "Total sales", ours: 95, source: 100 }],
    });
  });

  it("a workbook that declared no totals has stated 0 and broken 0", () => {
    const o = outcomeOf(result({ rows: 0, stated: 0, broken: [], cant_tie: [] }), {
      answers: [],
      notes: [],
    });
    expect(o.checked).toMatchObject({ stated: 0, broken: 0, tied: 0 });
  });
});
