import { describe, expect, it } from "vitest";
import {
  computeVariantLabels,
  disambiguateDuplicateLabels,
  extractUnit,
  splitTrailingParenthetical,
  type LabelDisambiguationCandidate,
} from "../src/sync/labels.js";

describe("splitTrailingParenthetical / extractUnit", () => {
  it("extracts the trailing parenthetical as the unit", () => {
    expect(extractUnit("GDP (current US$)")).toBe("current US$");
    expect(extractUnit("Current health expenditure (% of GDP)")).toBe("% of GDP");
  });

  it("returns empty when there is no trailing parenthetical", () => {
    expect(extractUnit("Population, total")).toBe("");
    expect(extractUnit("GDP,current US$,millions,seas. adj.,")).toBe("");
  });

  it("ignores a parenthetical that isn't at the very end", () => {
    expect(splitTrailingParenthetical("GDP: linked series (current LCU)").parenthetical).toBe(
      "current LCU"
    );
  });
});

describe("computeVariantLabels", () => {
  it("rule 6: a singleton family's label is its unit, else its name", () => {
    const withUnit = computeVariantLabels([{ code: "A", name: "GDP (current US$)" }]);
    expect(withUnit.get("A")).toBe("current US$");

    const withoutUnit = computeVariantLabels([{ code: "B", name: "Population, total" }]);
    expect(withoutUnit.get("B")).toBe("Population, total");
  });

  it("rule 1: distinct trailing parentheticals differentiate directly (NY.GDP.MKTP.CD case)", () => {
    const labels = computeVariantLabels([
      { code: "NY.GDP.MKTP.CD", name: "GDP (current US$)" },
      { code: "NY.GDP.MKTP.CN", name: "GDP (current LCU)" },
      { code: "NY.GDP.MKTP.KD", name: "GDP (constant 2015 US$)" },
      { code: "NY.GDP.MKTP.KD.ZG", name: "GDP growth (annual %)" },
      { code: "NY.GDP.MKTP.KN", name: "GDP (constant LCU)" },
      { code: "NY.GDP.MKTP.PP.CD", name: "GDP, PPP (current international $)" },
      { code: "NY.GDP.MKTP.PP.KD", name: "GDP, PPP (constant 2021 international $)" },
    ]);
    expect(labels.get("NY.GDP.MKTP.CD")).toBe("current US$");
  });

  it("rule 2: identical parentheticals are not the differentiator — diffs the remaining name (HCI+ case)", () => {
    const labels = computeVariantLabels([
      {
        code: "HD_HCIP_HLTH_MA",
        name: "Human capital index plus (HCI+): health pillar score, male (scale 0–50)",
      },
      {
        code: "HD_HCIP_HLTH_FE",
        name: "Human capital index plus (HCI+): health pillar score, female (scale 0–50)",
      },
      {
        code: "HD_HCIP_HLTH_TO",
        name: "Human capital index plus (HCI+): health pillar score, total (scale 0–50)",
      },
    ]);
    expect(labels.get("HD_HCIP_HLTH_MA")).toBe("male");
    expect(labels.get("HD_HCIP_HLTH_FE")).toBe("female");
    expect(labels.get("HD_HCIP_HLTH_TO")).toBe("total");
    // Never the identical trailing parenthetical, and never mid-word.
    for (const label of labels.values()) {
      expect(label).not.toContain("scale");
      expect(label).not.toMatch(/^emale|^otal/);
    }
  });

  it("rule 3: comma-delimited GEM names drop shared segments, never cutting mid-word", () => {
    const labels = computeVariantLabels([
      { code: "NYGDPMKTPSACD", name: "GDP,current US$,millions,seas. adj.," },
      { code: "NYGDPMKTPSACN", name: "GDP,current LCU,millions,seas. adj.," },
      { code: "NYGDPMKTPSAKD", name: "GDP,constant 2010 US$,millions,seas. adj.," },
      { code: "NYGDPMKTPSAKN", name: "GDP,constant 2010 LCU,millions,seas. adj.," },
    ]);
    expect(labels.get("NYGDPMKTPSACD")).toBe("current US$");
    expect(labels.get("NYGDPMKTPSACN")).toBe("current LCU");
    expect(labels.get("NYGDPMKTPSAKD")).toBe("constant 2010 US$");
    expect(labels.get("NYGDPMKTPSAKN")).toBe("constant 2010 LCU");
    for (const label of labels.values()) {
      expect(label).not.toMatch(/^urrent/);
      expect(label).not.toMatch(/^onstant/);
    }
  });

  it("rule 5: falls back to the full name when no clean differentiator survives", () => {
    const labels = computeVariantLabels([
      { code: "A", name: "Same name" },
      { code: "B", name: "Same name" },
    ]);
    expect(labels.get("A")).toBe("Same name");
    expect(labels.get("B")).toBe("Same name");
  });
});

describe("disambiguateDuplicateLabels", () => {
  function row(
    datasetId: string,
    code: string,
    name: string,
    familyStem: string,
    variantLabel: string
  ): LabelDisambiguationCandidate {
    return { datasetId, code, name, familyStem, variantLabel };
  }

  it('brief §2 case: NY.GDP.MKTP.CN and .CN.AD both land on "current LCU" — the linked-series variant gets qualified, the plain one doesn\'t', () => {
    const rows = [
      row("2", "NY.GDP.MKTP.CN", "GDP (current LCU)", "NY.GDP.MKTP", "current LCU"),
      row(
        "2",
        "NY.GDP.MKTP.CN.AD",
        "GDP: linked series (current LCU)",
        "NY.GDP.MKTP",
        "current LCU"
      ),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).toBe("current LCU");
    expect(rows[1]!.variantLabel).toBe("current LCU (linked series)");
    expect(rows[0]!.variantLabel).not.toBe(rows[1]!.variantLabel);
  });

  it('brief §2 case: the NY.GDP.DEFL "annual %" trio — only the same-source pair collides; the other source is a separate row on screen', () => {
    const rows = [
      row(
        "2",
        "NY.GDP.DEFL.KD.ZG",
        "Inflation, GDP deflator (annual %)",
        "NY.GDP.DEFL",
        "annual %"
      ),
      row(
        "2",
        "NY.GDP.DEFL.KD.ZG.AD",
        "Inflation, GDP deflator: linked series (annual %)",
        "NY.GDP.DEFL",
        "annual %"
      ),
      // Byte-identical name to KD.ZG, but from a DIFFERENT (archive) source,
      // so it is never a chip beside the other two — it is its own result row,
      // told apart by its dataset name. Nothing to disambiguate against.
      row(
        "57",
        "NY.GDP.DEFL.87.ZG",
        "Inflation, GDP deflator (annual %)",
        "NY.GDP.DEFL",
        "annual %"
      ),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).toBe("annual %");
    expect(rows[1]!.variantLabel).toBe("annual % (linked series)");
    expect(rows[2]!.variantLabel).toBe("annual %");
  });

  it("falls back to sourceId:code when two byte-identical names collide WITHIN one source", () => {
    // The fallback's real job. Same source, same family, same name — no
    // qualifier can tell them apart, so the primary key goes in the label.
    const rows = [
      row("2", "X.DUP.A", "Gross savings (current US$)", "X.DUP", "current US$"),
      row("2", "X.DUP.B", "Gross savings (current US$)", "X.DUP", "current US$"),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).not.toBe(rows[1]!.variantLabel);
    expect(rows[0]!.variantLabel).toContain("2:X.DUP.A");
    expect(rows[1]!.variantLabel).toContain("2:X.DUP.B");
  });

  it("does NOT suffix a label just because another SOURCE has the same familyStem and label", () => {
    // Regression: the real catalog lists 139 codes under two sources at once
    // (e.g. BN.CAB.XOKA.CD under both WDI and IDS). Scoping uniqueness by
    // familyStem alone put a raw "(2:BN.CAB.XOKA.CD)" into 812 visible chips,
    // 804 of which had no sibling to be confused with. These two rows render
    // as separate results under different dataset names.
    const rows = [
      row(
        "2",
        "BN.CAB.XOKA.CD",
        "Current account balance (BoP, current US$)",
        "BN.CAB.XOKA",
        "BoP, current US$"
      ),
      row(
        "6",
        "BN.CAB.XOKA.CD",
        "Current account balance (BoP, current US$)",
        "BN.CAB.XOKA",
        "BoP, current US$"
      ),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).toBe("BoP, current US$");
    expect(rows[1]!.variantLabel).toBe("BoP, current US$");
  });

  it("leaves already-unique labels untouched", () => {
    const rows = [
      row("2", "A", "GDP (current US$)", "NY.GDP.MKTP", "current US$"),
      row("2", "B", "GDP (constant LCU)", "NY.GDP.MKTP", "constant LCU"),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).toBe("current US$");
    expect(rows[1]!.variantLabel).toBe("constant LCU");
  });

  it("does not cross family_stem boundaries", () => {
    const rows = [
      row("2", "A", "GDP (current US$)", "NY.GDP.MKTP", "current US$"),
      row("2", "B", "Trade (current US$)", "NE.TRD.GNFS", "current US$"),
    ];
    disambiguateDuplicateLabels(rows);
    expect(rows[0]!.variantLabel).toBe("current US$");
    expect(rows[1]!.variantLabel).toBe("current US$");
  });
});
