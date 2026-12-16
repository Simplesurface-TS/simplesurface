/**
 * Unit tests for parseMaxOrdinal (Q12). The DB wrapper getMaxSourceOrdinal is
 * exercised end-to-end by the debt-a lock cells in evals/matrix (db-tests
 * lane); here we pin the pure parsing the seed depends on.
 */
import { describe, expect, it } from "vitest";
import { parseMaxOrdinal } from "../moe-sources.js";

describe("parseMaxOrdinal", () => {
  it("returns 0 for an empty list", () => {
    expect(parseMaxOrdinal([])).toBe(0);
  });

  it("returns the highest trailing integer", () => {
    expect(parseMaxOrdinal(["s1", "s2", "s10"])).toBe(10);
  });

  it("is not fooled by lexical order (s10 > s9)", () => {
    expect(parseMaxOrdinal(["s9", "s10", "s3"])).toBe(10);
  });

  it("ignores ids that are not the sN format", () => {
    expect(parseMaxOrdinal(["x", "s3", "source-2", "s5x"])).toBe(3);
  });

  it("returns 0 when nothing matches", () => {
    expect(parseMaxOrdinal(["a", "b", "workspace-source-1"])).toBe(0);
  });
});
