import { describe, expect, it } from "vitest";
import { toFiniteNumber } from "../num";

describe("toFiniteNumber", () => {
  it("passes through finite numbers unchanged", () => {
    expect(toFiniteNumber(0)).toBe(0);
    expect(toFiniteNumber(0.0184)).toBe(0.0184);
    expect(toFiniteNumber(-12.5)).toBe(-12.5);
    expect(toFiniteNumber(1_000_000)).toBe(1_000_000);
  });

  it("falls back for null / undefined (the empty SQL-aggregate case)", () => {
    expect(toFiniteNumber(null)).toBe(0);
    expect(toFiniteNumber(undefined)).toBe(0);
  });

  it("falls back for NaN and ±Infinity (e.g. AVG over zero rows)", () => {
    expect(toFiniteNumber(NaN)).toBe(0);
    expect(toFiniteNumber(Infinity)).toBe(0);
    expect(toFiniteNumber(-Infinity)).toBe(0);
  });

  it("parses numeric strings (Postgres numeric columns serialize as strings)", () => {
    expect(toFiniteNumber("0.0184")).toBe(0.0184);
    expect(toFiniteNumber("42")).toBe(42);
  });

  it("falls back for non-numeric or empty strings", () => {
    expect(toFiniteNumber("")).toBe(0);
    expect(toFiniteNumber("   ")).toBe(0);
    expect(toFiniteNumber("abc")).toBe(0);
  });

  it("honours a custom fallback", () => {
    expect(toFiniteNumber(null, -1)).toBe(-1);
    expect(toFiniteNumber("nope", 99)).toBe(99);
  });
});
