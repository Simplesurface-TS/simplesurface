import { describe, expect, it } from "vitest";
import {
  computeConceptName,
  computeFamilyStem,
  computeUndottedFamilyStems,
  groupByFamily,
} from "../src/search/families.js";

describe("computeFamilyStem", () => {
  it("takes the first three dot-separated segments", () => {
    expect(computeFamilyStem("NY.GDP.MKTP.CD")).toBe("NY.GDP.MKTP");
    expect(computeFamilyStem("NY.GDP.MKTP.KD")).toBe("NY.GDP.MKTP");
    expect(computeFamilyStem("NY.GDP.MKTP.PP.CD")).toBe("NY.GDP.MKTP");
    expect(computeFamilyStem("NY.GDP.MKTP.CN")).toBe("NY.GDP.MKTP");
  });

  it("returns the whole code when it has 3 or fewer segments", () => {
    expect(computeFamilyStem("SP.POP.TOTL")).toBe("SP.POP.TOTL");
    expect(computeFamilyStem("AG.LND")).toBe("AG.LND");
  });
});

describe("computeUndottedFamilyStems", () => {
  it("groups the four GEM GDP unit variants into a single family (brief §3)", () => {
    const codes = ["NYGDPMKTPSACD", "NYGDPMKTPSACN", "NYGDPMKTPSAKD", "NYGDPMKTPSAKN"];
    const stems = computeUndottedFamilyStems(codes);
    const distinctStems = new Set(codes.map((c) => stems.get(c)));
    expect(distinctStems.size).toBe(1);
  });

  it("does not merge short unrelated codes that happen to share a small prefix", () => {
    const stems = computeUndottedFamilyStems(["TOT", "TOTRESV"]);
    expect(stems.get("TOT")).not.toBe(stems.get("TOTRESV"));
  });

  it("splits the UHC family: service-coverage sub-indices are not the same concept as out-of-pocket expenditure indicators (brief §1d/§2.4)", () => {
    // Real codes, verified live 2026-08-04 (source 2, family_stem "SH_UHC_" pre-fix).
    const sciCodes = [
      "SH_UHC_SCI",
      "SH_UHC_SCI_CAPACITY",
      "SH_UHC_SCI_ID",
      "SH_UHC_SCI_NCD",
      "SH_UHC_SCI_RMNCH",
    ];
    const fh40Codes = [
      "SH_UHC_FH40",
      "SH_UHC_FH40_FURTHER",
      "SH_UHC_FH40_IMPOV",
      "SH_UHC_FH40_LARGE",
      "SH_UHC_FH40_PUSHED",
    ];
    const stems = computeUndottedFamilyStems([...sciCodes, ...fh40Codes]);

    const sciStems = new Set(sciCodes.map((c) => stems.get(c)));
    const fh40Stems = new Set(fh40Codes.map((c) => stems.get(c)));
    expect(sciStems.size).toBe(1);
    expect(fh40Stems.size).toBe(1);
    expect([...sciStems][0]).not.toBe([...fh40Stems][0]);
  });

  it("splits the Human Capital Index Plus family by pillar (education/health/on-the-job-learning/overall), not just gender", () => {
    // Real codes, verified live 2026-08-04 (source 2, family_stem "HD_HCIP_" pre-fix).
    const stems = computeUndottedFamilyStems([
      "HD_HCIP_EDUC_FE",
      "HD_HCIP_EDUC_MA",
      "HD_HCIP_EDUC_TO",
      "HD_HCIP_HLTH_FE",
      "HD_HCIP_HLTH_MA",
      "HD_HCIP_HLTH_TO",
      "HD_HCIP_OTJL_FE",
      "HD_HCIP_OTJL_MA",
      "HD_HCIP_OTJL_TO",
      "HD_HCIP_OVRL_FE",
      "HD_HCIP_OVRL_MA",
      "HD_HCIP_OVRL_TO",
    ]);
    const healthStems = new Set(
      ["HD_HCIP_HLTH_FE", "HD_HCIP_HLTH_MA", "HD_HCIP_HLTH_TO"].map((c) => stems.get(c))
    );
    expect(healthStems.size).toBe(1);
    expect(stems.get("HD_HCIP_HLTH_MA")).not.toBe(stems.get("HD_HCIP_EDUC_MA"));
    expect(stems.get("HD_HCIP_HLTH_MA")).not.toBe(stems.get("HD_HCIP_OTJL_MA"));
    expect(stems.get("HD_HCIP_HLTH_MA")).not.toBe(stems.get("HD_HCIP_OVRL_MA"));
  });

  it("reproduces every real Global Economic Monitor grouping without over- or under-merging", () => {
    // The full GEM (source 15) code list, verified live 2026-08-04.
    const codes = [
      "CORENS",
      "CORESA",
      "CPTOTNSXN",
      "CPTOTSAXMZGY",
      "CPTOTSAXN",
      "CPTOTSAXNZGY",
      "DMGSRMRCHNSCD",
      "DMGSRMRCHNSKD",
      "DMGSRMRCHNSXD",
      "DMGSRMRCHSACD",
      "DMGSRMRCHSAKD",
      "DMGSRMRCHSAXD",
      "DPANUSLCU",
      "DPANUSSPB",
      "DPANUSSPF",
      "DSTKMKTXD",
      "DSTKMKTXN",
      "DXGSRMRCHNSCD",
      "DXGSRMRCHNSKD",
      "DXGSRMRCHNSXD",
      "DXGSRMRCHSACD",
      "DXGSRMRCHSAKD",
      "DXGSRMRCHSAXD",
      "IMPCOV",
      "IPTOTNSKD",
      "IPTOTSAKD",
      "NEER",
      "NYGDPMKTPSACD",
      "NYGDPMKTPSACN",
      "NYGDPMKTPSAKD",
      "NYGDPMKTPSAKN",
      "REER",
      "RETSALESSA",
      "TOT",
      "TOTRESV",
      "UNEMPSA_",
    ];
    const stems = computeUndottedFamilyStems(codes);

    const sameFamily = (a: string, b: string) => stems.get(a) === stems.get(b);

    // Real multi-variant concepts, grouped:
    expect(sameFamily("DMGSRMRCHNSCD", "DMGSRMRCHSAXD")).toBe(true);
    expect(sameFamily("DXGSRMRCHNSCD", "DXGSRMRCHSAXD")).toBe(true);
    expect(sameFamily("DPANUSLCU", "DPANUSSPF")).toBe(true);
    expect(sameFamily("DSTKMKTXD", "DSTKMKTXN")).toBe(true);
    expect(sameFamily("IPTOTNSKD", "IPTOTSAKD")).toBe(true);
    expect(sameFamily("CPTOTNSXN", "CPTOTSAXNZGY")).toBe(true);
    expect(sameFamily("NYGDPMKTPSACD", "NYGDPMKTPSAKN")).toBe(true);

    // Distinct concepts that must not bleed into each other:
    expect(sameFamily("TOT", "TOTRESV")).toBe(false);
    expect(sameFamily("DMGSRMRCHSAXD", "DPANUSLCU")).toBe(false);
    expect(sameFamily("DMGSRMRCHSAXD", "DXGSRMRCHNSCD")).toBe(false);
    expect(sameFamily("REER", "RETSALESSA")).toBe(false);
    expect(sameFamily("NEER", "NYGDPMKTPSACD")).toBe(false);
  });
});

describe("computeConceptName", () => {
  it("takes the shared prefix, snapped to a word boundary", () => {
    expect(
      computeConceptName([
        "GDP (current US$)",
        "GDP (constant 2015 US$)",
        "GDP, PPP (current international $)",
      ])
    ).toBe("GDP");
  });

  it("falls back to the unit-stripped name for a singleton family", () => {
    expect(computeConceptName(["Current health expenditure (% of GDP)"])).toBe(
      "Current health expenditure"
    );
  });

  it("does not cut mid-word", () => {
    expect(
      computeConceptName([
        "Current health expenditure (% of GDP)",
        "Current health expenditure per capita (current US$)",
      ])
    ).toBe("Current health expenditure");
  });
});

describe("groupByFamily", () => {
  it("groups rows by family stem, preserving first-seen order, and computes conceptName", () => {
    const rows = [
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        unit: "current US$",
        familyStem: "NY.GDP.MKTP",
        score: 10,
      },
      {
        datasetId: "2",
        code: "SP.POP.TOTL",
        name: "Population, total",
        unit: "",
        familyStem: "SP.POP.TOTL",
        score: 8,
      },
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.KD",
        name: "GDP (constant 2015 US$)",
        unit: "constant 2015 US$",
        familyStem: "NY.GDP.MKTP",
        score: 9,
      },
    ];
    const families = groupByFamily(rows);
    expect(families).toHaveLength(2);
    expect(families[0]!.familyStem).toBe("NY.GDP.MKTP");
    expect(families[0]!.conceptName).toBe("GDP");
    expect(families[0]!.variants).toHaveLength(2);
    expect(families[0]!.variants.map((v) => v.code)).toEqual(["NY.GDP.MKTP.CD", "NY.GDP.MKTP.KD"]);
    expect(families[1]!.familyStem).toBe("SP.POP.TOTL");
    expect(families[1]!.conceptName).toBe("Population, total");
  });

  it("keeps the same family stem from separate sources separate", () => {
    const families = groupByFamily([
      {
        datasetId: "2",
        code: "SP.POP.TOTL",
        name: "Population",
        unit: "",
        familyStem: "SP.POP.TOTL",
        score: 10,
      },
      {
        datasetId: "40",
        code: "SP.POP.TOTL",
        name: "Population estimate",
        unit: "",
        familyStem: "SP.POP.TOTL",
        score: 9,
      },
    ]);

    expect(families).toHaveLength(2);
    expect(families.map((family) => family.datasetId)).toEqual(["2", "40"]);
  });
});
