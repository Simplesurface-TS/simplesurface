import { describe, expect, it } from "vitest";
import { preferCanonicalSource } from "../src/search/index.js";

interface Row {
  code: string;
  datasetId: string;
  score: number;
  label: string;
}

function row(code: string, datasetId: string, score: number, label = `${code}:${datasetId}`): Row {
  return { code, datasetId, score, label };
}

describe("preferCanonicalSource (closeout brief item 5)", () => {
  it("collapses a code duplicated across WDI and another source to the WDI copy", () => {
    const result = preferCanonicalSource([
      row("BN.CAB.XOKA.CD", "6", 100, "ids-copy"),
      row("BN.CAB.XOKA.CD", "2", 50, "wdi-copy"),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.label).toBe("wdi-copy");
  });

  it("keeps the WDI copy regardless of candidate order", () => {
    const result = preferCanonicalSource([
      row("BN.CAB.XOKA.CD", "2", 50, "wdi-copy"),
      row("BN.CAB.XOKA.CD", "6", 100, "ids-copy"),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.label).toBe("wdi-copy");
  });

  it("keeps the higher-scoring copy when neither is WDI", () => {
    const result = preferCanonicalSource([
      row("X.CODE", "6", 10, "low"),
      row("X.CODE", "15", 90, "high"),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.label).toBe("high");
  });

  it("leaves codes that appear under only one source untouched", () => {
    const result = preferCanonicalSource([row("A.CODE", "2", 10), row("B.CODE", "6", 20)]);
    expect(result).toHaveLength(2);
  });
});
