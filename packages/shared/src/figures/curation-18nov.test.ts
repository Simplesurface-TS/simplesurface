/**
 * Regression set from the 17 Nov "Heat pumps board pre-read" walk (curation investigation, 18 Nov): the eleven adds'
 * own texts (the filing writer's tables and sentences) and the source passages they cited, read by the one number
 * reader. Each case is a misread the investigation confirmed: header and heading scales, a "%" in a column label,
 * German numbers, "went up to", "from … in 2022 to …", counts of countries, and a calculation's scale.
 */
import { describe, expect, it } from "vitest";
import {
  backs,
  continentalAsEnglish,
  extractFigures,
  isContinental,
  readFigures,
  readUnit,
  unitText,
  withUnit,
  type Figure,
} from "./index.js";
import { readHeader } from "../report-numbers/read.js";

const ex = (text: string): Figure[] => extractFigures(text, { sourceId: "s", how: "read" }).figures;
const show = (fs: readonly { raw: string; value: number; unit: string | null }[]) =>
  fs.map((f) => `${f.raw}=${f.value}${f.unit ? ` ${f.unit}` : ""}`);

describe("header and heading scales (round 1, the EHPA table)", () => {
  const EHPA = [
    "| Year | Units sold (millions) | Coverage | Source |",
    "| --- | --- | --- | --- |",
    "| 2022 | 2.8 | 14 countries | EHPA, 2025 [1] |",
    "| 2023 | 2.6 | 14 countries | EHPA, 2025 [1] |",
    "| 2024 | 2.0 | 14 countries | EHPA, 2025 [1] |",
    "| 2025 (H1) | 0.98 | 13 countries | EHPA, Oct 2025 [2] |",
  ].join("\n");

  it('reads a bare cell under "(millions)" in millions, and "13 countries" as no figure', () => {
    expect(show(ex(EHPA))).toEqual(["2.8=2800000", "2.6=2600000", "2.0=2000000", "0.98=980000"]);
  });

  it("so the EHPA page's 980,000 backs the 0.98 cell", () => {
    const page = ex(
      "In the first half of 2024, 898,000 heat pumps were sold. This went up to 980,000 in the first half of 2025."
    );
    const cell = ex(EHPA).find((f) => f.raw === "0.98")!;
    expect(page.some((s) => backs(cell, s))).toBe(true);
  });

  it('reads the full-year row ("2.9" under "(millions)", "21 countries")', () => {
    const t =
      "| Year | Units sold (millions) | Coverage | Source |\n| --- | --- | --- | --- |\n| 2025 (full year) | 2.9 | 21 countries | EHPA, 2026 [1] [2] |";
    expect(show(ex(t))).toEqual(["2.9=2900000"]);
  });

  it('reads a "(thousands of units)" column header in thousands', () => {
    const t = [
      "| Country | 2023 (thousands of units) | 2024 (thousands of units) | Source |",
      "| --- | --- | --- | --- |",
      "| Germany | 356 | 193 | [5, 6, 7] |",
      "| France | 610.8 | 546 | [8, 4] |",
    ].join("\n");
    expect(show(ex(t))).toEqual(["356=356000", "193=193000", "610.8=610800", "546=546000"]);
  });

  it("never takes a unit from the heading above a table (PR 1071 review 3), so the round-1 table stays unscaled", () => {
    // "### By country (thousands of units)" was the filing writer's: the unit belongs in each value column's header.
    const t = [
      "### By country (thousands of units)",
      "",
      "| Country | 2023 | 2024 | Source |",
      "| --- | --- | --- | --- |",
      "| Germany | 356 | 193 | [5, 6, 7] |",
    ].join("\n");
    expect(show(ex(t))).toEqual(["356=356", "193=193"]);
  });

  it("reads the header forms: (millions), (thousands of units), (in millions), (bn), (€bn)", () => {
    expect(readHeader("Units sold (millions)").measure).toMatchObject({
      scale: "million",
      unit: null,
    });
    expect(readHeader("Sales (thousands of units)").measure).toMatchObject({
      scale: "thousand",
      unit: "units",
    });
    expect(readHeader("Revenue (in millions)").measure).toMatchObject({
      scale: "million",
      unit: null,
    });
    expect(readHeader("Capex (bn)").measure.scale).toBe("billion");
    expect(show(ex("| Firm | Revenue (€bn) |\n| --- | --- |\n| Daikin | 4.2 |"))).toEqual([
      "4.2=4200000000 €",
    ]);
    // "(ms)" is not millions: only a scale word may be plural.
    expect(readHeader("Latency (ms)").measure.scale).toBeNull();
  });
});

describe('a "%" in a column label (round 8, the worked forecast table)', () => {
  const FORECAST = [
    "| Year | LCP Delta (+10%/yr) | MarkSpark (4.8% CAGR) |",
    "| --- | --- | --- |",
    "| 2026 | 3.19m | 2.76m |",
    "| 2030 | 4.67m | 3.32m |",
  ].join("\n");

  it("reads the cells as millions of units, not per cents", () => {
    expect(show(ex(FORECAST))).toEqual([
      "3.19m=3190000",
      "2.76m=2760000",
      "4.67m=4670000",
      "3.32m=3320000",
    ]);
  });

  it("keeps a header that declares the unit as a per cent", () => {
    for (const h of [
      "Share (%)",
      "Growth (% y/y)",
      "CAGR (2024–30, %)",
      "Margin (per cent)",
      "Share (FY25 %)",
    ])
      expect(readHeader(h).measure.percent, h).toBe(true);
    for (const h of [
      "LCP Delta (+10%/yr)",
      "MarkSpark (4.8% CAGR)",
      "Scenario (50 per cent uptake)",
    ])
      expect(readHeader(h).measure.percent, h).toBe(false);
    expect(show(ex("| Year | Share (%) |\n| --- | --- |\n| 2026 | 31 |"))).toEqual(["31=31 %"]);
  });
});

describe("German numbers (the BWP and BDH pages Moe cited)", () => {
  it("reads 139.500 as 139,500 on a German page, and the raw text as written", () => {
    const page =
      "Die erste Zahl, dass die Gerätehersteller im 1. Halbjahr 2025 rund 139.500 Heizungs-Wärmepumpen abgesetzt haben (der BWP rundet gröber und kommt so auf 139.000 Geräte), wurde inzwischen offiziell bestätigt.";
    expect(show(ex(page))).toEqual(["139.500=139500", "139.000=139000"]);
  });

  it("reads 356.000 and 193.000 as thousands", () => {
    const page =
      "Wurden 2023 noch 356.000 Wärmepumpen verkauft, waren es 2024 nur noch 193.000. Zum Vergleich: Das Ziel der Bundesregierung ist, dass pro Jahr mindestens 500.000 Wärmepumpen eingebaut werden sollen.";
    expect(show(ex(page)).slice(0, 3)).toEqual([
      "356.000=356000",
      "193.000=193000",
      "500.000=500000",
    ]);
  });

  it('reads "46 Prozent" as a per cent, and "1,2 Mio." as 1.2 million', () => {
    expect(
      show(
        ex(
          "Berlin, 21. Januar 2025: Der Wärmepumpenabsatz ist im Jahr 2024 um 46 Prozent gegenüber dem Vorjahr zurückgegangen."
        )
      )
    ).toEqual(["46 Prozent=46 %"]);
    expect(
      show(ex("Im Jahr 2023 wurden 1,2 Mio. Wärmepumpen und 3,5 Mrd. Euro Umsatz gemeldet."))
    ).toEqual(["1,2 Mio.=1200000", "3,5 Mrd. Euro=3500000000 €"]);
  });

  it("leaves dates and English decimals alone", () => {
    const de = "Am 24.07.2025 wurden rund 2.5 Prozent mehr Geräte und 1,234 Anlagen gemeldet.";
    expect(isContinental(de)).toBe(true);
    // A date's two-digit groups and a lone "2.5" are not thousands; "1,234" stays as written (either reading is possible).
    expect(continentalAsEnglish(de)).toBe(de);
    const en =
      "Sales grew 2.5% to 139.500 units in Germany, and 1,234 more were sold in the Müller region.";
    expect(isContinental(en)).toBe(false);
    expect(show(readFigures(en))).toEqual(["2.5%=2.5 %", "139.500=139.5", "1,234=1234"]);
    expect(show(readFigures("The rate is 0.125 and revenue was 1.250 billion."))).toEqual([
      "0.125=0.125",
      "1.250 billion=1250000000",
    ]);
  });
});

describe('"up to" as a level, and "from … to …" as a change (rounds 1 and 2)', () => {
  it('reads "went up to 980,000" and "rose to up to 980,000" as the level reached', () => {
    const page = ex(
      "In the first half of 2024, 898,000 heat pumps were sold. This went up to 980,000 in the first half of 2025."
    );
    expect(page.map((f) => [f.raw, f.qualifier])).toEqual([
      ["898,000", null],
      ["980,000", null],
    ]);
    expect(readFigures("H1 2025 sales rose to up to 980,000 units.")[0]).toMatchObject({
      value: 980_000,
      qualifier: null,
      raw: "980,000",
    });
  });

  it('keeps a real "up to" as a bound', () => {
    for (const t of [
      "The scheme pays up to €21,000 per home.",
      "Prices fell by up to 23% in 2024.",
      "Sales could rise up to 4.7m by 2030.",
    ])
      expect(readFigures(t)[0]!.qualifier, t).toBe("under");
  });

  it('reads "from 2.8 million units in 2022 to 2.6 million in 2023" as two values, not a range', () => {
    const t =
      "Across 14 countries covering about 90% of the market, sales fell from 2.8 million units in 2022 to 2.6 million in 2023 and 2.0 million in 2024 [1].";
    const fs = ex(t);
    expect(show(fs)).toEqual([
      "about 90%=90 %",
      "2.8 million=2800000",
      "2.6 million=2600000",
      "2.0 million=2000000",
    ]);
    expect(fs.some((f) => f.range)).toBe(false);
  });

  it('reads "from 2.5% at the start of 2023 to 4%" as two values', () => {
    const fs = ex("The main refinancing rate went from 2.5% at the start of 2023 to 4% [7].");
    expect(show(fs)).toEqual(["2.5%=2.5 %", "4%=4 %"]);
    expect(fs.some((f) => f.range)).toBe(false);
  });

  it("keeps real ranges", () => {
    expect(readFigures("3.3–4.7 million units by 2030").every((f) => f.range)).toBe(true);
    expect(readFigures("costs 1999 to $2,100").every((f) => f.range)).toBe(true);
    expect(readFigures("a total of 2000 to 3000 tonnes").every((f) => f.range)).toBe(true);
    for (const t of ["sells for 2000 to 2500 euros", "costs of 1900 to 2100 dollars"]) {
      const fs = readFigures(t);
      expect(fs.length, t).toBe(2);
      expect(fs.every((f) => f.range)).toBe(true);
    }
  });
});

describe("counts of countries (rounds 1 and 2)", () => {
  it('reads "in 13 countries" and "21-country" in prose as no figure', () => {
    expect(
      show(
        ex(
          "In the first half of 2025, sales in 13 countries rose 9% year on year to 980,000 units [2]."
        )
      )
    ).toEqual(["9%=9 %", "980,000=980000"]);
    expect(show(ex("On that 21-country count, 2024 was 2.6 million units [1] [2]."))).toEqual([
      "2.6 million=2600000",
    ]);
  });

  it('still reads a measured quantity in a cell ("45 GW", "12 months")', () => {
    const t = "| Plant | Capacity | Build |\n| --- | --- | --- |\n| A | 45 GW | 12 months |";
    expect(ex(t).map((f) => f.raw)).toEqual(["45 GW", "12 months"]);
  });

  it("still reads a count with a unit, a scale or decimals in a cell", () => {
    const t =
      "| Firm | Plants | Staff |\n| --- | --- | --- |\n| Bosch | 140 plants | 2.5 thousand |";
    expect(show(ex(t))).toEqual(["140 plants=140", "2.5 thousand=2500"]);
  });
});

describe("a calculation's result keeps its scale (round 8)", () => {
  it('writes "3.19 million units", which reads as 3.19 million', () => {
    const stated = withUnit("3.19", readUnit("million units"));
    expect(stated).toBe("3.19 million units");
    expect(readFigures(stated)[0]).toMatchObject({ value: 3_190_000, scale: 1e6 });
  });

  it('keeps a currency before its scale ("7,258.4 INR million")', () => {
    expect(withUnit("7,258.4", readUnit("INR million"))).toBe("7,258.4 INR million");
    expect(unitText(readUnit("tonnes"))).toBe("tonnes");
    expect(unitText(readUnit("%"))).toBe("%");
  });
});
