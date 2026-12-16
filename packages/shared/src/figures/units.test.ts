/**
 * F2 (18 Nov): one unit table (`rule:units`), the union of the lists the readers kept apart, read by the report
 * reader. The lists below are copied from where they live today (they switch to the table in a follow-up).
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  UNITS_DEFAULT,
  UNITS_KEY,
  VALUE_KINDS,
  __clearBenchTablesForTests,
  sameUnitIn,
  unitOf,
  unitSpellings,
  useBenchTable,
} from "./index.js";
import { readCell, readHeader, sameMeasure } from "../report-numbers/read.js";

afterEach(() => __clearBenchTablesForTests());

/** apps/api/src/slide-maker/repair.ts UNIT_WORDS (18 Nov). */
const REPAIR = [
  ...["W", "kW", "MW", "GW", "TW", "kWp", "MWp", "GWp", "Wh", "kWh", "MWh", "GWh", "TWh", "PWh"],
  ...["J", "kJ", "MJ", "GJ", "TJ", "PJ", "EJ", "Btu", "MMBtu", "toe", "ktoe", "Mtoe", "boe"],
  ...["t", "kt", "Mt", "Gt", "kg", "g", "tonnes", "tonne", "tons", "ton"],
  ...["tCO2", "ktCO2", "MtCO2", "GtCO2", "tCO2e", "ktCO2e", "MtCO2e", "GtCO2e"],
  ...["bbl", "bpd", "bcm", "bcf", "tcf", "m3", "L", "litres", "liters", "gallons"],
  ...["km", "m", "cm", "mm", "miles", "km2", "ha", "hectares", "acres"],
  ...["KB", "MB", "GB", "TB", "PB", "Mbps", "Gbps", "TEU", "MHz", "GHz"],
];
/** apps/api/src/simpleslides/assemble.ts UNIT (18 Nov), its spellings written out. */
const ASSEMBLE = [
  ...[
    "kilowatt-hours",
    "megawatt hours",
    "gigawatthours",
    "terawatt-hour",
    "kilowatts",
    "gigawatt",
  ],
  ...[
    "kW",
    "MWh",
    "GWp",
    "TWe",
    "TWp",
    "kWe",
    "kVA",
    "MVA",
    "GVA",
    "kt",
    "MtCO2",
    "GtCO2e",
    "tCO2",
    "tCO2e",
  ],
  ...[
    "tonnes",
    "tonne",
    "tons",
    "ton",
    "kg",
    "bcm",
    "tcf",
    "bbl",
    "barrels",
    "barrel",
    "mb/d",
    "b/d",
  ],
  ...["bpd", "km", "hectares", "hectare", "ha"],
];
/** apps/api/src/slide-maker/claims.ts VALUE_UNITS (18 Nov). */
const CLAIMS = [
  ...[
    "%",
    "percent",
    "pp",
    "$",
    "usd",
    "€",
    "eur",
    "£",
    "gbp",
    "₹",
    "inr",
    "rs",
    "¥",
    "yuan",
    "rmb",
  ],
  ...[
    "cny",
    "jpy",
    "thousand",
    "million",
    "billion",
    "trillion",
    "bn",
    "mn",
    "tn",
    "crore",
    "lakh",
    "x",
  ],
];
/** packages/shared/src/design/units.ts MEASURE (18 Nov). */
const MEASURE = ["units", "unit", "tons", "ton", "tonnes", "tonne", "kg", "kt", "mt", "mw", "gw"];
const MEASURE_ENERGY = ["kwh", "mwh", "gwh", "twh"];

describe("the one unit table (F2)", () => {
  it("knows every unit of the lists it replaces, and the gaps they shared", () => {
    for (const u of [...REPAIR, ...ASSEMBLE, ...MEASURE, ...MEASURE_ENERGY])
      expect(unitOf(u), u).not.toBeNull();
    for (const u of CLAIMS) {
      expect(unitOf(u), u).not.toBeNull();
      expect(VALUE_KINDS).toContain(unitOf(u)!.kind);
    }
    for (const u of ["EJ", "Mtoe", "MMBtu", "m²", "km²", "m³", "litres", "°C", "°F"])
      expect(unitOf(u), u).not.toBeNull();
  });

  it("reads a spelling as written first, without case only when one unit has it", () => {
    expect(unitOf("Mt")!.unit).toBe("Mt");
    expect(unitOf("mt")!.unit).toBe("Mt");
    expect(unitOf("gigawatts")!.unit).toBe("GW");
    expect(unitOf("gw")!.unit).toBe("GW");
    expect(unitOf("MB")!.kind).toBe("data");
    // One letter is read as written only: "M" is no metre.
    expect(unitOf("M")).toBeNull();
    expect(unitOf("m")!.unit).toBe("m");
    expect(sameUnitIn("GW", "gigawatts")).toBe(true);
    expect(sameUnitIn("tonnes", "t")).toBe(true);
    expect(sameUnitIn("GW", "GWh")).toBe(false);
    expect(sameUnitIn("outlets", "stores")).toBeNull();
    expect(unitSpellings(["temperature"])).toContain("°C");
  });

  it("lets the report reader read a table unit with digits and marks, and know two spellings of one unit", () => {
    expect(readHeader("Floor area (m²)").measure.unit).toBe("m²");
    expect(readHeader("Emissions, 2024 (MtCO2e)").measure.unit).toBe("MtCO2e");
    expect(readHeader("Average temperature (°C)").measure.unit).toBe("°C");
    // Unchanged: a word names what is counted, a currency and a scale are read as before.
    expect(readHeader("E2W sales (lakh units)").measure).toMatchObject({
      unit: "units",
      scale: "lakh",
    });
    expect(readHeader("UK QSR sales (GBP bn)").measure).toMatchObject({
      unit: null,
      currency: "GBP",
    });

    const gw = readHeader("Capacity (GW)");
    expect(readCell("126", gw)).toMatchObject({ kind: "number", value: 126 });
    expect(readCell("126 gigawatts", gw)).toMatchObject({ kind: "number", value: 126 });
    expect(readCell("126 GWh", gw)).toMatchObject({ kind: "text" });
    expect(readCell("4.1 MtCO2e", readHeader("Emissions"))).toMatchObject({
      kind: "number",
      measure: { unit: "MtCO2e" },
    });
    expect(readCell("890GW", readHeader("Capacity"))).toMatchObject({
      kind: "number",
      value: 890,
      measure: { unit: "GW" },
    });
    // A glued "m" is still a million, never metres.
    expect(readCell("12m", readHeader("Sales"))).toMatchObject({ kind: "number", value: 12e6 });
    const m = (unit: string) => ({ unit, currency: null, percent: false, scale: null });
    expect(sameMeasure(m("GW"), m("gigawatts"))).toBe(true);
    expect(sameMeasure(m("units"), m("Unit"))).toBe(true);
    expect(sameMeasure(m("GW"), m("GWh"))).toBe(false);
  });

  it("reads the Bench's table when one is handed in", () => {
    expect(unitOf("Mcf")).toBeNull();
    useBenchTable(UNITS_KEY, () => ({
      units: [...UNITS_DEFAULT.units, { unit: "Mcf", kind: "volume", also: [] }],
    }));
    expect(unitOf("Mcf")!.kind).toBe("volume");
    expect(readHeader("Gas (Mcf)").measure.unit).toBe("Mcf");
  });
});
