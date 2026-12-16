/**
 * Formula evaluator (redesign PR-10) — the sandboxed arithmetic that makes
 * "derived numbers via code, never model arithmetic" real. Exhaustive: every
 * operator + precedence + failure mode, so a malformed model formula fails
 * cleanly (a coded error) rather than producing a wrong number or crashing.
 */
import { describe, expect, it } from "vitest";
import { evaluateFormula, formulaVariables } from "../formula-eval.js";

describe("evaluateFormula — arithmetic", () => {
  it("evaluates the four operators with correct precedence", () => {
    expect(evaluateFormula("2 + 3 * 4", {})).toBe(14);
    expect(evaluateFormula("(2 + 3) * 4", {})).toBe(20);
    expect(evaluateFormula("10 / 4", {})).toBe(2.5);
    expect(evaluateFormula("10 % 3", {})).toBe(1);
    expect(evaluateFormula("2 * 3 + 4 * 5", {})).toBe(26);
  });

  it("handles unary minus and nested parentheses", () => {
    expect(evaluateFormula("-5 + 3", {})).toBe(-2);
    expect(evaluateFormula("-(2 + 3)", {})).toBe(-5);
    expect(evaluateFormula("((1 + 2) * (3 + 4))", {})).toBe(21);
    expect(evaluateFormula("2 - -3", {})).toBe(5);
  });

  it("parses decimals + scientific notation", () => {
    expect(evaluateFormula("0.5 * 4", {})).toBe(2);
    expect(evaluateFormula("1.5e3", {})).toBe(1500);
    expect(evaluateFormula(".25 + .25", {})).toBe(0.5);
  });

  it("resolves named variables (a real market-sizing formula)", () => {
    // SAM = TAM × penetration.
    expect(evaluateFormula("tam * penetration", { tam: 15_000_000_000, penetration: 0.08 })).toBe(
      1_200_000_000
    );
    expect(evaluateFormula("base * (1 + cagr)", { base: 100, cagr: 0.2 })).toBeCloseTo(120);
  });
});

describe("evaluateFormula — failure modes (coded errors, never a wrong number)", () => {
  it("throws on an unknown variable (never guesses)", () => {
    expect(() => evaluateFormula("tam * penetration", { tam: 100 })).toThrow(
      /formula_unknown_variable:penetration/
    );
  });
  it("throws on divide/modulo by zero", () => {
    expect(() => evaluateFormula("5 / 0", {})).toThrow(/formula_div_by_zero/);
    expect(() => evaluateFormula("5 % 0", {})).toThrow(/formula_div_by_zero/);
  });
  it("throws on a bad character / injection attempt (no call syntax, no bitwise)", () => {
    expect(() => evaluateFormula("alert(1)", {})).toThrow(); // `alert` then `(1)` → not a valid grammar
    expect(() => evaluateFormula("2 & 3", {})).toThrow(/formula_bad_char/);
    expect(() => evaluateFormula("2 ** 3", {})).toThrow(); // no exponent operator
  });
  it("throws on unbalanced parentheses + trailing tokens", () => {
    expect(() => evaluateFormula("(2 + 3", {})).toThrow(/formula_unbalanced_parens/);
    expect(() => evaluateFormula("2 3", {})).toThrow(/formula_trailing_tokens/);
  });
  it("throws on empty / whitespace-only input", () => {
    expect(() => evaluateFormula("", {})).toThrow(/formula_empty/);
    expect(() => evaluateFormula("   ", {})).toThrow(/formula_empty/);
  });
  it("throws on a non-finite input value", () => {
    expect(() => evaluateFormula("x + 1", { x: Infinity })).toThrow(/formula_bad_input:x/);
  });
  it("throws on an over-long formula", () => {
    expect(() => evaluateFormula("1+".repeat(400) + "1", {})).toThrow(/formula_too_long/);
  });
});

describe("formulaVariables", () => {
  it("returns the distinct identifiers a formula references", () => {
    expect(formulaVariables("tam * penetration + tam").sort()).toEqual(["penetration", "tam"]);
    expect(formulaVariables("2 + 3 * 4")).toEqual([]);
  });
});
