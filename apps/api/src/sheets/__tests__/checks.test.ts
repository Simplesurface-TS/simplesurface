/**
 * The pre-delivery checks (sheets/checks.ts) on the 17 Nov walk's heat pump model, rebuilt as its screenshots show it,
 * and on the same model built right (fixtures/make_walk.py). Values are the engine's (IronCalc), as the box computes
 * them for every round. Every walk defect is found; the right model gives nothing.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { declaredInputs, type InputDecl, type WorkbookCells } from "@simplesurface/sheets-engine";
import { computed, FIXED_INPUTS, WALK_ASK, WALK_INPUTS, WALK_SOURCES } from "./fixtures/walk.js";
import { checkSimplesheet, type Finding } from "../checks.js";
import { ANALYST_WORDS, JUNK } from "../words.js";

const run = (book: WorkbookCells, decls: InputDecl[]) =>
  checkSimplesheet({
    book,
    inputs: declaredInputs(
      decls,
      book.sheets.map((s) => s.name)
    ).inputs,
    said: WALK_ASK,
    sources: WALK_SOURCES,
    scenariosAsked: true,
    junk: JUNK,
    analystWords: ANALYST_WORDS,
    jumpRatio: 10,
  });

const kinds = (fs: Finding[]) => fs.map((f) => f.kind);
const of = (fs: Finding[], kind: string) => fs.filter((f) => f.kind === kind);

describe("pre-delivery checks on the 17 Nov walk's model", () => {
  let walk: Finding[];
  beforeAll(async () => {
    walk = run(await computed("walk-model.xlsx"), WALK_INPUTS);
  });

  it("finds C4 and F3 multiplying by the year, in every scenario block", () => {
    const cells = of(walk, "year_operand").map((f) => f.vars.cell);
    expect(cells).toContain("'Revenue Model'!C4");
    expect(cells).toContain("'Revenue Model'!F3");
    expect(cells).toContain("'Revenue Model'!K3");
    // One finding per column of like formulas: C4:C7 is one, with the three below it counted.
    expect(of(walk, "year_operand").find((f) => f.vars.cell === "'Revenue Model'!C4")?.vars.n).toBe(
      "3"
    );
    expect(cells).toHaveLength(6);
    expect(
      of(walk, "year_operand").find((f) => f.vars.cell === "'Revenue Model'!F3")?.vars.ref
    ).toBe("B3");
    expect(of(walk, "year_operand").every((f) => f.level === "problem")).toBe(true);
  });

  it("finds the market jumping out of scale from 2025 to 2026, as a warning with the rule's limit", () => {
    const j = of(walk, "scale_jump");
    expect(j.map((f) => f.vars.from)).toContain("'Revenue Model'!C3");
    expect(j[0]!.level).toBe("warning");
    expect(j[0]!.vars.limit).toBe("10");
  });

  it("finds growth rates called the analyst's that the analyst never gave (the ask's '5-year' is not 5%)", () => {
    expect(of(walk, "analyst_unsaid").map((f) => f.vars.cell)).toEqual(["Inputs!B3", "Inputs!B4"]);
  });

  it("finds sourced figures labelled Moe's assumption: on the Facts sheet, and in a source beside its words", () => {
    expect(of(walk, "assumption_in_facts").map((f) => f.vars.cell)).toEqual([
      "Inputs!B10",
      "Inputs!B14",
    ]);
    const src = of(walk, "assumption_in_source").map((f) => f.vars.cell);
    expect(src).toEqual(["Inputs!B12", "Inputs!B13"]);
  });

  it("finds the duplicate input, the junk in Facts and the missing scenario switch", () => {
    expect(of(walk, "duplicate_input")).toHaveLength(1);
    expect(of(walk, "duplicate_input")[0]!.vars).toMatchObject({
      cell: "Inputs!B10",
      other: "Inputs!B14",
      value: "7,374",
    });
    expect(of(walk, "junk").map((f) => f.vars.cell)).toEqual(["Facts!E3"]);
    expect(kinds(walk)).toContain("no_switch");
  });

  it('never reads "not given by the analyst" as the analyst\'s', () => {
    expect(ANALYST_WORDS.test("Assumption, Moe's own, not given by the analyst")).toBe(false);
    expect(ANALYST_WORDS.test("Assumption, from the analyst")).toBe(true);
  });

  it("finds nothing that is not a walk defect", () => {
    expect(new Set(kinds(walk))).toEqual(
      new Set([
        "year_operand",
        "scale_jump",
        "analyst_unsaid",
        "assumption_in_facts",
        "assumption_in_source",
        "duplicate_input",
        "junk",
        "no_switch",
      ])
    );
  });
});

describe("pre-delivery checks on the same model built right", () => {
  it("find nothing", async () => {
    const book = await computed("fixed-model.xlsx");
    // The switch picks Base: 2.31 × 1.05 = 2.4255m units; × 1% × €7,374 = €178.86m in 2025.
    const model = book.sheets.find((s) => s.name === "Model")!;
    expect(model.cells.get("F2")?.v).toBeCloseTo(2.4255 * 0.01 * 7374, 6);
    expect(run(book, FIXED_INPUTS)).toEqual([]);
  });

  it("asks for the switch when the ask names scenarios and nothing picks one", async () => {
    const book = await computed("fixed-model.xlsx");
    const noSwitch = FIXED_INPUTS.map((d) => ({ ...d, switch: false }));
    expect(kinds(run(book, noSwitch))).toEqual(["no_switch"]);
  });

  it("asks for a declaration of every typed-in input", async () => {
    const book = await computed("fixed-model.xlsx");
    const fs = run(book, FIXED_INPUTS.slice(0, -1));
    expect(fs.map((f) => [f.kind, f.vars.cell])).toEqual([["undeclared_input", "Inputs!D6"]]);
  });
});
