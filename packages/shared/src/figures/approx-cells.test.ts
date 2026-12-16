/**
 * A table cell the strict reader leaves as text ("~3.3", "around 4.4") is read in its column's measure, as a bare cell
 * beside it is (UAE deck, 26 Nov: "3.47" under "(mn b/d)" read 3.47 million and "around 4.4" read 4.4 plain units, so a
 * chart drew October at 0.0000044). A bare number is in the column's unit; a figure that writes its own scale is never
 * scaled again; an approximation word never changes the value.
 */
import { describe, expect, it } from "vitest";
import { extractFigures, repairedCellRecord } from "./extract.js";
import type { Figure } from "./types.js";

const table = (header: string, a: string, b: string) =>
  `| Month | ${header} | Sources |\n| --- | --- | --- |\n| February | ${a} | [2] |\n| October | ${b} | [1] |\n`;

const read = (text: string) =>
  extractFigures(text, { sourceId: "s", how: "read" }).figures.map((f) => ({
    raw: f.raw,
    value: f.value,
    scale: f.scale,
    unit: f.unit,
    measure: f.measure,
  }));

describe("an approximate table cell takes its column's measure", () => {
  it("UAE: '3.47' and 'around 4.4' under '(mn b/d)' are both millions of b/d", () => {
    const f = read(table("Crude production (mn b/d)", "3.47", "around 4.4"));
    expect(f.map((x) => x.value)).toEqual([3_470_000, 4_400_000]);
    expect(f[1]!.measure).toMatchObject({ scale: "million", unit: "b/d" });
  });

  it("UAE: '~3.3' and '3.31' under '(mn b/d)' are both millions of b/d", () => {
    const f = read(table("Crude + condensate exports (mn b/d)", "~3.3", "3.31"));
    expect(f.map((x) => x.value)).toEqual([3_300_000, 3_310_000]);
  });

  it.each([
    ["Revenue (USD bn)", "~4.2", "4.5", 4.2e9, 4.5e9, { currency: "USD", scale: "billion" }],
    ["Share (%)", "~31.5", "33.2", 31.5, 33.2, { percent: true }],
    ["Sales (MSEK)", "~1,200", "1,250", 1200, 1250, { unit: "MSEK", scale: null }],
    ["Sales (thousand units)", "around 120", "135", 120e3, 135e3, { scale: "thousand" }],
    ["Output (b/d)", "around 4,400", "4,500", 4400, 4500, { unit: "b/d", scale: null }],
  ])("%s: %s and %s", (header, a, b, va, vb, measure) => {
    const f = read(table(header, a, b));
    expect(f.map((x) => x.value)).toEqual([va, vb]);
    expect(f[0]!.measure).toMatchObject(measure);
  });

  it("a figure that writes its own scale is not scaled again: '~3.3 million' under '(mn b/d)'", () => {
    const f = read(table("Exports (mn b/d)", "~3.3 million", "3.31"));
    expect(f.map((x) => x.value)).toEqual([3_300_000, 3_310_000]);
    expect(f[0]!.measure).toMatchObject({ scale: "million", unit: "b/d" });
  });

  it("a column that states nothing leaves the figure as written", () => {
    const f = read(table("Output", "around 4,400", "4,500"));
    expect(f.map((x) => x.value)).toEqual([4400, 4500]);
  });
});

describe("a stored record read before the fix is repaired in place (repairedCellRecord)", () => {
  const stale: Figure = {
    id: "s@120",
    sourceId: "s",
    how: "read",
    at: 120,
    end: 130,
    value: 4.4,
    shown: 4.4,
    scale: 1,
    unit: null,
    qualifier: "about",
    qualifierText: "around",
    raw: "around 4.4",
    tolerance: 0.05,
    measure: { unit: null, currency: null, percent: false, scale: null },
    period: null,
    sentence: "October · Crude production (mn b/d)",
    cell: { table: 0, row: "October", column: "Crude production (mn b/d)", unit: null },
    hints: {},
  };

  it("takes its column header's measure, its place and words unchanged", () => {
    const r = repairedCellRecord(stale);
    expect(r).toMatchObject({ at: 120, end: 130, raw: "around 4.4", value: 4_400_000 });
    expect(r.measure).toMatchObject({ scale: "million", unit: "b/d" });
  });

  it("leaves a record that already has a measure, or no cell, as it is", () => {
    const own: Figure = {
      ...stale,
      value: 3.47e6,
      scale: 1e6,
      measure: { unit: null, currency: null, percent: false, scale: "million" as const },
    };
    expect(repairedCellRecord(own)).toBe(own);
    const prose = { ...stale, cell: undefined };
    expect(repairedCellRecord(prose)).toBe(prose);
    const plain = { ...stale, cell: { ...stale.cell!, column: "Output" } };
    expect(repairedCellRecord(plain)).toBe(plain);
  });
});
