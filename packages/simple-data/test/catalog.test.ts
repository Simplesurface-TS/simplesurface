import { describe, expect, it } from "vitest";
import {
  applyUndottedFamilyClustering,
  applyVariantLabels,
  buildCountryRow,
  buildIndicatorRow,
} from "../src/sync/catalog.js";

const syncedAt = new Date("2026-07-30T00:00:00.000Z");

describe("buildIndicatorRow", () => {
  it("takes default-corpus membership from source configuration rather than source id", () => {
    const wdi = buildIndicatorRow(
      {
        id: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        unit: "",
        source: { id: "2", value: "World Development Indicators" },
        topics: [],
      },
      syncedAt,
      true
    );
    expect(wdi.inDefaultCorpus).toBe(true);

    const other = buildIndicatorRow(
      {
        id: "6.0.GDP_current",
        name: "GDP (current $)",
        unit: "",
        source: { id: "37", value: "LAC Equity Lab" },
        topics: [],
      },
      syncedAt
    );
    expect(other.inDefaultCorpus).toBe(false);
  });

  it('flags is_archived when the source name contains "Archive"', () => {
    const archived = buildIndicatorRow(
      {
        id: "EG.GDP.PUSE.KO.87",
        name: "GDP per unit of energy use (1987)",
        unit: "",
        source: { id: "57", value: "WDI Database Archives" },
        topics: [],
      },
      syncedAt
    );
    expect(archived.isArchived).toBe(true);

    const notArchived = buildIndicatorRow(
      {
        id: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        unit: "",
        source: { id: "2", value: "World Development Indicators" },
        topics: [],
      },
      syncedAt
    );
    expect(notArchived.isArchived).toBe(false);
  });

  it("computes family_stem as the first three dot-separated segments", () => {
    const row = buildIndicatorRow(
      {
        id: "NY.GDP.MKTP.PP.CD",
        name: "GDP, PPP (current international $)",
        unit: "",
        source: { id: "2", value: "World Development Indicators" },
        topics: [],
      },
      syncedAt
    );
    expect(row.familyStem).toBe("NY.GDP.MKTP");
  });

  it("extracts unit from name rather than WB's (empty) unit field", () => {
    const row = buildIndicatorRow(
      {
        id: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        unit: "",
        source: { id: "2", value: "World Development Indicators" },
        topics: [],
      },
      syncedAt
    );
    expect(row.unit).toBe("current US$");
  });
});

describe("applyUndottedFamilyClustering", () => {
  it("groups undotted GEM unit variants into one family, scoped per source", () => {
    const rows = [
      {
        datasetId: "15",
        code: "NYGDPMKTPSACD",
        name: "GDP,current US$,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSACD",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSACN",
        name: "GDP,current LCU,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSACN",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSAKD",
        name: "GDP,constant 2010 US$,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSAKD",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSAKN",
        name: "GDP,constant 2010 LCU,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSAKN",
      },
      // Same code text under a different source must cluster independently.
      {
        datasetId: "20",
        code: "NYGDPMKTPSACD",
        name: "GDP,current US$,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSACD",
      },
    ];
    applyUndottedFamilyClustering(rows);

    const source15Stems = new Set(
      rows.filter((r) => r.datasetId === "15").map((r) => r.familyStem)
    );
    expect(source15Stems.size).toBe(1);
    expect(rows.find((r) => r.datasetId === "20")!.familyStem).toBe("NYGDPMKTPSACD");
  });

  it("leaves dotted-code family stems exactly as buildIndicatorRow computed them", () => {
    const rows = [
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        familyStem: "NY.GDP.MKTP",
      },
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.KD",
        name: "GDP (constant 2015 US$)",
        familyStem: "NY.GDP.MKTP",
      },
    ];
    applyUndottedFamilyClustering(rows);
    expect(rows[0]!.familyStem).toBe("NY.GDP.MKTP");
    expect(rows[1]!.familyStem).toBe("NY.GDP.MKTP");
  });

  it("splits the UHC family into service-coverage and out-of-pocket-expenditure clusters (brief §2.4)", () => {
    const rows = [
      {
        datasetId: "2",
        code: "SH_UHC_SCI",
        name: "UHC service coverage index",
        familyStem: "SH_UHC_SCI",
      },
      {
        datasetId: "2",
        code: "SH_UHC_SCI_RMNCH",
        name: "UHC service coverage sub-index on reproductive, maternal, newborn and child health",
        familyStem: "SH_UHC_SCI_RMNCH",
      },
      {
        datasetId: "2",
        code: "SH_UHC_FH40",
        name: "Proportion of population facing financial hardship due to out-of-pocket health expenditure (%)",
        familyStem: "SH_UHC_FH40",
      },
      {
        datasetId: "2",
        code: "SH_UHC_FH40_PUSHED",
        name: "Proportion of population pushed into poverty (based on the societal poverty line) due to out-of-pocket health expenditure (%)",
        familyStem: "SH_UHC_FH40_PUSHED",
      },
    ];
    applyUndottedFamilyClustering(rows);
    const sci = rows.find((r) => r.code === "SH_UHC_SCI")!.familyStem;
    const rmnch = rows.find((r) => r.code === "SH_UHC_SCI_RMNCH")!.familyStem;
    const fh40 = rows.find((r) => r.code === "SH_UHC_FH40")!.familyStem;
    const fh40Pushed = rows.find((r) => r.code === "SH_UHC_FH40_PUSHED")!.familyStem;
    expect(sci).toBe(rmnch);
    expect(fh40).toBe(fh40Pushed);
    expect(sci).not.toBe(fh40);
  });
});

describe("applyVariantLabels", () => {
  it("computes variant_label per family, grouped by (datasetId, familyStem)", () => {
    const rows = [
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.CD",
        name: "GDP (current US$)",
        familyStem: "NY.GDP.MKTP",
        variantLabel: "",
      },
      {
        datasetId: "2",
        code: "NY.GDP.MKTP.KD",
        name: "GDP (constant 2015 US$)",
        familyStem: "NY.GDP.MKTP",
        variantLabel: "",
      },
      {
        datasetId: "2",
        code: "SP.POP.TOTL",
        name: "Population, total",
        familyStem: "SP.POP.TOTL",
        variantLabel: "",
      },
    ];
    applyVariantLabels(rows);
    expect(rows.find((r) => r.code === "NY.GDP.MKTP.CD")!.variantLabel).toBe("current US$");
    expect(rows.find((r) => r.code === "NY.GDP.MKTP.KD")!.variantLabel).toBe("constant 2015 US$");
    expect(rows.find((r) => r.code === "SP.POP.TOTL")!.variantLabel).toBe("Population, total");
  });

  it("diffs identical-parenthetical siblings by the remaining name, word-boundary safe (HCI+ case)", () => {
    const rows = [
      {
        datasetId: "2",
        code: "HD_HCIP_HLTH_MA",
        name: "Human capital index plus (HCI+): health pillar score, male (scale 0–50)",
        familyStem: "HD_HCIP_",
        variantLabel: "",
      },
      {
        datasetId: "2",
        code: "HD_HCIP_HLTH_FE",
        name: "Human capital index plus (HCI+): health pillar score, female (scale 0–50)",
        familyStem: "HD_HCIP_",
        variantLabel: "",
      },
      {
        datasetId: "2",
        code: "HD_HCIP_HLTH_TO",
        name: "Human capital index plus (HCI+): health pillar score, total (scale 0–50)",
        familyStem: "HD_HCIP_",
        variantLabel: "",
      },
    ];
    applyVariantLabels(rows);
    expect(rows.find((r) => r.code === "HD_HCIP_HLTH_MA")!.variantLabel).toBe("male");
    expect(rows.find((r) => r.code === "HD_HCIP_HLTH_FE")!.variantLabel).toBe("female");
    expect(rows.find((r) => r.code === "HD_HCIP_HLTH_TO")!.variantLabel).toBe("total");
  });

  it("never begins a label mid-word for comma-delimited GEM names", () => {
    const rows = [
      {
        datasetId: "15",
        code: "NYGDPMKTPSACD",
        name: "GDP,current US$,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSA",
        variantLabel: "",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSACN",
        name: "GDP,current LCU,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSA",
        variantLabel: "",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSAKD",
        name: "GDP,constant 2010 US$,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSA",
        variantLabel: "",
      },
      {
        datasetId: "15",
        code: "NYGDPMKTPSAKN",
        name: "GDP,constant 2010 LCU,millions,seas. adj.,",
        familyStem: "NYGDPMKTPSA",
        variantLabel: "",
      },
    ];
    applyVariantLabels(rows);
    for (const row of rows) {
      expect(row.variantLabel).not.toMatch(/^urrent/);
      expect(row.variantLabel).not.toMatch(/^onstant/);
    }
    expect(rows.find((r) => r.code === "NYGDPMKTPSACD")!.variantLabel).toBe("current US$");
    expect(rows.find((r) => r.code === "NYGDPMKTPSAKD")!.variantLabel).toBe("constant 2010 US$");
  });
});

describe("buildCountryRow", () => {
  it('flags is_aggregate when region.id is "NA"', () => {
    const aggregate = buildCountryRow(
      {
        id: "ARB",
        iso2Code: "1A",
        name: "Arab World",
        region: { id: "NA", value: "Aggregates" },
      },
      syncedAt
    );
    expect(aggregate.isAggregate).toBe(true);

    const realCountry = buildCountryRow(
      {
        id: "IND",
        iso2Code: "IN",
        name: "India",
        region: { id: "SAS", value: "South Asia" },
      },
      syncedAt
    );
    expect(realCountry.isAggregate).toBe(false);
  });
});
