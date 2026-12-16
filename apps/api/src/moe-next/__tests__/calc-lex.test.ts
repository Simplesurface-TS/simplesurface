/** The calculator reads grouped numbers the way people write them, and keeps a call's commas (wave 1 batch 1, C7). */
import { describe, expect, it } from "vitest";
import { evaluate, parse } from "../calc.js";

describe("calculate's numbers", () => {
  it("a comma groups only inside a valid grouped number", () => {
    expect(evaluate("max(3,100)")).toBe(100);
    expect(evaluate("min(3, 100)")).toBe(3);
    expect(evaluate("sum(1,2,3)")).toBe(6);
    expect(evaluate("64,000 + 1")).toBe(64_001);
    expect(evaluate("sum(1,149,307)")).toBe(1_149_307);
  });

  it("Indian grouping evaluates: 11,49,307 / 83.5", () => {
    expect(evaluate("11,49,307 / 83.5")).toBeCloseTo(13_764.16, 1);
    expect(evaluate("1,149,307 / 83.5")).toBeCloseTo(13_764.16, 1);
    expect(evaluate("2,00,000 * 2")).toBe(400_000);
  });

  it("keeps the digits as written for the checks, grouping out", () => {
    const n = parse("11,49,307.5");
    expect(n).toMatchObject({ k: "num", v: 1_149_307.5, text: "1149307.5" });
  });

  it("an invalid grouping is not one number", () => {
    expect(() => evaluate("10,20,30")).toThrow();
  });
});
