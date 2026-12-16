/**
 * A table cell's figure takes the measure its column states only when its own words state none (round 2, job
 * 5b46ad24: "109.1" under "2024 (US$ bn)" was drawn as 109,100,000,000.0 with no unit). Words always win.
 */
import { describe, expect, it } from "vitest";
import { designNumber, unitLine, unitsOf, type Resolved } from "./index.js";
import { labelOf } from "./charts.js";
import type { Measure } from "../report-numbers/index.js";

const usdBn: Measure = { unit: null, currency: "USD", percent: false, scale: "billion" };

describe("a bare cell is drawn in its column's measure", () => {
  it("job 5b46ad24: a bare 109.1 under '(US$ bn)' is USD 109.1 billion", () => {
    const n = designNumber({ fieldId: "A1:n1", value: 109.1e9, written: "109.1", stated: usdBn });
    expect(n.measure).toEqual(usdBn);
    // Standing alone (a tile) it says its unit; in a sentence it prints as written, the words around it say the unit.
    expect(n.alone).toBe("USD 109.1 billion");
    expect([n.shown, n.prefix, n.suffix, n.decimals, n.written]).toEqual([
      "109.1",
      "",
      "",
      1,
      "109.1",
    ]);
  });

  it("a per cent column and a column of a named unit", () => {
    const pct = designNumber({
      fieldId: "A1:n2",
      value: 41,
      written: "41",
      stated: { unit: null, currency: null, percent: true, scale: null },
    });
    expect([pct.measure.percent, pct.shown, pct.alone]).toEqual([true, "41", "41%"]);
    const twh = designNumber({
      fieldId: "A1:n3",
      value: 12,
      written: "12",
      stated: { unit: "TWh", currency: null, percent: false, scale: null },
    });
    expect([twh.measure.unit, twh.shown, twh.alone]).toEqual(["TWh", "12", "12 TWh"]);
  });

  it("a figure whose own words state a measure is exactly as it was without the column's", () => {
    for (const [written, value] of [
      ["US$109.1 billion", 109.1e9],
      ["12%", 12],
      ["5 million", 5e6],
      ["₹9,000 crore", 9e10],
      ["4.2x", 4.2],
    ] as const) {
      const plain = designNumber({ fieldId: "A1:n4", value, written });
      expect(designNumber({ fieldId: "A1:n4", value, written, stated: usdBn })).toEqual(plain);
    }
  });

  it("a cell whose own words state another measure keeps its own: the column's scale never overrides them", () => {
    const pct = designNumber({ fieldId: "A1:n5", value: 12, written: "12%", stated: usdBn });
    expect(pct.measure).toEqual({ unit: null, currency: null, percent: true, scale: null });
    expect(pct.shown).toBe("12%");
    const mn = designNumber({
      fieldId: "A1:n6",
      value: 780e6,
      written: "780 million",
      stated: usdBn,
    });
    expect([mn.measure.scale, mn.measure.currency, mn.shown]).toEqual([
      "million",
      null,
      "780 million",
    ]);
  });

  it("with no column measure, a bare figure is as before", () => {
    const n = designNumber({ fieldId: "A1:n7", value: 109.1, written: "109.1" });
    expect(n.measure).toEqual({ unit: null, currency: null, percent: false, scale: null });
    expect(n.shown).toBe("109.1");
  });

  it("PRD 3.5.17: '£120' under '(GBP m)' keeps its column's scale, so a chart's unit line reads 'GBP million'", () => {
    const gbpM: Measure = { unit: null, currency: "GBP", percent: false, scale: "million" };
    const n = designNumber({ fieldId: "A1:n8", value: 120e6, written: "£120", stated: gbpM });
    expect(n.measure).toEqual(gbpM);
    // Drawn on a chart (a waterfall's unit line takes no periods): "GBP million", its label "120".
    const v = {
      kind: "ref",
      text: n.written,
      value: n.value,
      measure: n.measure,
      period: null,
      check: false,
      rate: false,
      decimals: 0,
      key: n.key,
      refs: [n.key],
      prefix: "£",
    } as unknown as Resolved;
    const u = unitsOf([v]);
    expect(unitLine(u, [], [v])).toBe("GBP million");
    expect(labelOf(v, u)).toBe("120");
    // A column that states no currency gives its scale just the same.
    const m = designNumber({
      fieldId: "A1:n9",
      value: 3.4e9,
      written: "£3.4",
      stated: { unit: null, currency: null, percent: false, scale: "billion" },
    });
    expect([m.measure.currency, m.measure.scale]).toEqual(["GBP", "billion"]);
  });

  it("a money cell keeps no scale its value does not carry, nor one of another currency's column", () => {
    const gbpM: Measure = { unit: null, currency: "GBP", percent: false, scale: "million" };
    // The value is the figure as written: the column's scale was never applied to it.
    const bare = designNumber({ fieldId: "A1:n10", value: 120, written: "£120", stated: gbpM });
    expect(bare.measure.scale).toBeNull();
    const usd = designNumber({ fieldId: "A1:n11", value: 120e6, written: "£120", stated: usdBn });
    expect([usd.measure.currency, usd.measure.scale]).toEqual(["GBP", null]);
  });
});
