import { describe, expect, it } from "vitest";
import { formatCompactNumber } from "../number-format";

describe("formatCompactNumber", () => {
  it("formats zero as plain 0", () => {
    expect(formatCompactNumber(0)).toBe("0");
  });

  it("leaves sub-1000 values as plain numbers (below the K threshold)", () => {
    expect(formatCompactNumber(999)).toBe("999");
  });

  it("compacts the K threshold at exactly 1,000", () => {
    expect(formatCompactNumber(1_000)).toBe("1.0K");
  });

  it("compacts millions", () => {
    expect(formatCompactNumber(1_000_000)).toBe("1.00M");
  });

  it("compacts billions", () => {
    expect(formatCompactNumber(1_000_000_000)).toBe("1.00B");
  });

  it("compacts trillions", () => {
    expect(formatCompactNumber(1_000_000_000_000)).toBe("1.00T");
  });

  it("compacts a large real-world value into a short suffixed string", () => {
    // Regression case from the brief: raw 474183401146 rendering unformatted.
    expect(formatCompactNumber(474_183_401_146)).toBe("474.18B");
  });

  it("handles negative values symmetrically with positive ones", () => {
    expect(formatCompactNumber(-1_000)).toBe("-1.0K");
    expect(formatCompactNumber(-1_000_000_000)).toBe("-1.00B");
  });

  it("keeps negative sub-1000 values as plain numbers", () => {
    expect(formatCompactNumber(-999)).toBe("-999");
  });

  it("appends % for percent units without inserting a suffix", () => {
    expect(formatCompactNumber(42, "%")).toBe("42%");
    expect(formatCompactNumber(1_500_000, "%")).toBe("1.50M%");
  });

  it("does not append anything for a non-percent unit", () => {
    expect(formatCompactNumber(1_000, "current US$")).toBe("1.0K");
  });

  it("treats a missing/null unit the same as no unit", () => {
    expect(formatCompactNumber(1_000)).toBe(formatCompactNumber(1_000, null));
  });
});
