import { describe, expect, it } from "vitest";
import { computeValues, stampValues, type SheetValues } from "../index.js";
import { EXCEL, SHEET, cellXml, fixture, formulaCells, partText, partsOf } from "./helpers.js";

async function valuesOf(bytes: Uint8Array): Promise<SheetValues> {
  const got = await computeValues(bytes);
  if (!got.ok) throw new Error(got.why);
  return got.values;
}

/** Every part of `a` that is byte-identical in `b`, and the ones that are not. */
function compareParts(a: Uint8Array, b: Uint8Array) {
  const pa = partsOf(a);
  const pb = partsOf(b);
  const same: string[] = [];
  const changed: string[] = [];
  for (const name of Object.keys(pa))
    (pb[name] && Buffer.compare(Buffer.from(pa[name]), Buffer.from(pb[name])) === 0
      ? same
      : changed
    ).push(name);
  return { same, changed, added: Object.keys(pb).filter((n) => !pa[n]) };
}

describe.each(["model-openpyxl.xlsx", "model-xlsxwriter.xlsx"])(
  "stampValues on %s (built as Moe's skill builds a model)",
  (name) => {
    it("gives every formula cell its true value, as Excel computes it", async () => {
      const original = fixture(name);
      const before = formulaCells(partText(original, SHEET.Model));
      // The faults the study reproduced: openpyxl stores an empty value, xlsxwriter a 0, for every formula.
      expect(before.every((c) => !c.v || c.v === "0")).toBe(true);
      const s = stampValues(original, await valuesOf(original));
      expect(s.left).toBe(0);
      expect(s.stamped).toBeGreaterThanOrEqual(28);
      const model = partText(s.bytes, SHEET.Model);
      for (const [at, v] of Object.entries(EXCEL)) {
        const cell = cellXml(model, at.split("!")[1])!;
        expect(cell, at).toMatch(/<f>/);
        expect(Number(/<v>([^<]*)<\/v>/.exec(cell)![1]), at).toBe(v);
      }
      expect(cellXml(model, "B12")).toMatch(/t="str"[^>]*>.*<v>profit<\/v>/);
      expect(cellXml(model, "C12")).toMatch(/t="b"[^>]*>.*<v>1<\/v>/);
      expect(formulaCells(model).every((c) => c.v !== undefined && c.v !== "")).toBe(true);
    });

    it("keeps everything else byte for byte: the chart, the dropdown, the note, the formulas", async () => {
      const original = fixture(name);
      const s = stampValues(original, await valuesOf(original));
      const { same, changed, added } = compareParts(original, s.bytes);
      // Only the sheets with formulas, and workbook.xml (its recalculate-on-open flag), change.
      expect(changed.sort()).toEqual([SHEET.Model, "xl/workbook.xml"].sort());
      expect(s.changed.sort()).toEqual(changed.sort());
      expect(added).toEqual([]);
      expect(same).toContain(SHEET.Inputs); // the dropdown (dataValidation) and the note's anchor live here
      expect(same.some((n) => /^xl\/charts\/chart\d+\.xml$/.test(n))).toBe(true);
      expect(same.some((n) => /^xl\/comments/.test(n))).toBe(true);
      expect(same.some((n) => /^xl\/drawings\/.*\.vml$/.test(n))).toBe(true); // the note's shape
      expect(partText(s.bytes, SHEET.Inputs)).toMatch(/<dataValidation\b/);
      // Formulas are untouched; only values are added.
      const f = (b: Uint8Array) =>
        [...partText(b, SHEET.Model).matchAll(/<f\b[^>]*>[\s\S]*?<\/f>/g)].map((m) => m[0]);
      expect(f(s.bytes)).toEqual(f(original));
      // The file no longer asks to be recalculated (its values are true); everything else in workbook.xml stays.
      expect(partText(original, "xl/workbook.xml")).toMatch(/fullCalcOnLoad="1"/);
      expect(partText(s.bytes, "xl/workbook.xml")).toBe(
        partText(original, "xl/workbook.xml").replace(/\sfullCalcOnLoad="1"/, "")
      );
    });
  }
);

describe("stampValues: cells with no trusted value", () => {
  it("leaves a held-back cell with its formula and no stored result, never xlsxwriter's 0", async () => {
    const original = fixture("model-xlsxwriter.xlsx");
    const s = stampValues(original, await valuesOf(original), new Set(["Model!B9"]));
    expect(s.left).toBe(1);
    const cell = cellXml(partText(s.bytes, SHEET.Model), "B9")!;
    expect(cell).toMatch(/<f>B7-B8<\/f>/);
    expect(cell).not.toMatch(/<v>/);
    // A cell left without its value keeps the file's recalculate-on-open flag, so Excel computes it on open.
    expect(partText(s.bytes, "xl/workbook.xml")).toMatch(/fullCalcOnLoad="1"/);
  });

  it("changes nothing when there are no values to stamp", () => {
    const original = fixture("model-openpyxl.xlsx");
    const s = stampValues(original, {});
    expect(s.stamped).toBe(0);
    expect(s.bytes).toBe(original);
  });

  it("writes an error value as an error", () => {
    const original = fixture("model-openpyxl.xlsx");
    const s = stampValues(original, { Model: { B9: { error: "#DIV/0!" } } });
    expect(s.errors).toBe(1);
    expect(cellXml(partText(s.bytes, SHEET.Model), "B9")).toMatch(/t="e"[^>]*>.*<v>#DIV\/0!<\/v>/);
  });
});
