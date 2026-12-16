import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { computeValues, normaliseForEngine } from "../index.js";
import { EXCEL, fixture, partsOf } from "./helpers.js";

const value = (values: Record<string, Record<string, unknown>>, at: string) => {
  const [sheet, cell] = at.split("!");
  return values[sheet]?.[cell];
};

describe("computeValues: IronCalc, headless, in a child process", () => {
  it("computes every formula of an openpyxl model exactly as Excel does (its note linked by an absolute path)", async () => {
    const got = await computeValues(fixture("model-openpyxl.xlsx"));
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    for (const [at, v] of Object.entries(EXCEL)) expect(value(got.values, at), at).toBe(v);
    expect(got.values.Model.B12).toBe("profit");
    expect(got.values.Model.C12).toBe(true);
    expect(got.formulas).toBe(28);
    expect(got.normalised).toEqual(["notes links dropped (1)"]);
  });

  it("computes an xlsxwriter model, whose file stores a 0 for every formula", async () => {
    const got = await computeValues(fixture("model-xlsxwriter.xlsx"));
    expect(got.ok).toBe(true);
    if (got.ok)
      for (const [at, v] of Object.entries(EXCEL)) expect(value(got.values, at), at).toBe(v);
  });

  it("opens a minimal workbook with no styles part, through its private copy", async () => {
    const parts = partsOf(fixture("model-openpyxl.xlsx"));
    delete parts["xl/styles.xml"];
    const got = await computeValues(zipSync(parts));
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.normalised).toContain("styles part added");
  });

  it("says why, and never throws or takes the caller down, when the engine panics on a malformed file", async () => {
    // IronCalc 0.9.1 panics (index out of bounds in its styles import) on a styles part with no fonts; in-process,
    // a panic aborts the whole Node process. The child takes the blow.
    const parts = partsOf(fixture("model-openpyxl.xlsx"));
    parts["xl/styles.xml"] = strToU8(
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
    );
    const got = await computeValues(zipSync(parts));
    expect(got.ok).toBe(false);
    if (!got.ok) expect(got.why).toMatch(/could not open the workbook/);
    // Still here, and the next file computes.
    expect((await computeValues(fixture("model-openpyxl.xlsx"))).ok).toBe(true);
  });

  it("says why for bytes that are not a workbook", async () => {
    const got = await computeValues(strToU8("not a zip"));
    expect(got.ok).toBe(false);
  });
});

describe("normaliseForEngine: the engine's private copy", () => {
  it("unlinks notes and adds a styles part in the copy only; a clean file is returned as it is", () => {
    const original = fixture("model-openpyxl.xlsx");
    const before = original.slice();
    const copy = normaliseForEngine(original);
    expect(copy.changes).toEqual(["notes links dropped (1)"]);
    expect(original).toEqual(before);
    const rels = new TextDecoder().decode(
      unzipSync(copy.bytes)["xl/worksheets/_rels/sheet1.xml.rels"]
    );
    expect(rels).not.toMatch(/relationships\/comments/);
    const clean = normaliseForEngine(copy.bytes);
    expect(clean.changes).toEqual([]);
    expect(clean.bytes).toBe(copy.bytes);
  });
});
