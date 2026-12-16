import { describe, expect, it } from "vitest";
import { extractFigures, readFigures } from "./index.js";
import { joinSpacedGroups } from "./spaced.js";
import { readCell, readHeader } from "../report-numbers/read.js";

const values = (text: string) => readFigures(text).map((f) => f.value);

/**
 * Digits grouped with a plain space, as the Atlas Copco annual report writes them (staging 12 Nov, thread 8fbc4efa,
 * source s9): "Revenues: MSEK 78 259" was read as "259" alone, so no filing could find the 78,259 it cited.
 */
describe("digits grouped with a plain space are one number", () => {
  it("reads the report's own lines as written there", () => {
    expect(values("Revenues: MSEK 78 259")).toEqual([78_259]);
    expect(values("Revenues: MSEK 29 622")).toEqual([29_622]);
    expect(
      values("Compressor Technique   78 259   75 552   19 716   18 488   25.2   24.5")
    ).toEqual([78_259, 75_552, 19_716, 18_488, 25.2, 24.5]);
    expect(values("Taxes for the year amounted to MSEK 8 006 (8 390), corresponding")).toEqual([
      8_006, 8_390,
    ]);
    expect(values("Revenues reached MSEK 78 259 (75 552), an")).toEqual([78_259, 75_552]);
  });

  it("keeps the length, so offsets still point at the text as given", () => {
    const text = "Revenues: MSEK 78 259 in 2024";
    const joined = joinSpacedGroups(text);
    expect(joined).toHaveLength(text.length);
    expect(joined).toBe("Revenues: MSEK 78\u00a0259 in 2024");
    const [f] = readFigures(text);
    expect(text.slice(f!.start, f!.end)).toBe("78 259");
  });

  it("reads millions and decimals", () => {
    expect(values("1 234 567 users")).toEqual([1_234_567]);
    expect(values("MSEK 247 930.5")).toEqual([247_930.5]);
    expect(values("a base of 176 771")).toEqual([176_771]);
  });

  it("reads a no-break, narrow or thin space as before", () => {
    expect(values("78\u00a0259 units")).toEqual([78_259]);
    expect(values("78\u202f259 units")).toEqual([78_259]);
    expect(values("78\u2009259 units")).toEqual([78_259]);
  });

  it("never joins years, or a year to the amount after it", () => {
    expect(values("2024 2025 2026")).toEqual([]);
    expect(values("In 2024 78 259 units were sold")).toEqual([78_259]);
  });

  it("never joins page, note or table references", () => {
    expect(values("see p. 120 121")).toEqual([120, 121]);
    expect(values("Note 12 345")).toEqual([345]);
    expect(values("pages 104 105")).toEqual([104, 105]);
  });

  it("leaves a list that holds a lone short number alone", () => {
    expect(values("sizes 5 10 100")).toEqual([100]);
    // Columns one space apart with a lone count among them: nothing joined (the old reading).
    expect(values("18 22 2 940 2 089")).toEqual([940, 89]);
    expect(values("85 85 1 760 1 091")).toEqual([760, 91]);
  });

  it("reads three-digit values pasted side by side as columns", () => {
    expect(values("Revenue 120 340 560")).toEqual([120, 340, 560]);
  });

  it("never joins across a page label, a code or a glued letter", () => {
    expect(values("36 62\nPage 16: 9   40 441")).toEqual([40_441]);
    expect(values("call 020 123 456")).toEqual([20, 123, 456]);
    expect(values("A4 100 sheets")).toEqual([100]);
  });

  it("reads a dash with a space only before it as a sign, not a range", () => {
    // Page 21: "Revenues   40 441   42 812   –6%" is a 6% fall, never a range from 42,812 to 6%.
    const fs = readFigures("Revenues   40 441   42 812   –6%");
    expect(fs.map((f) => [f.value, f.unit, !!f.range])).toEqual([
      [40_441, null, false],
      [42_812, null, false],
      [-6, "%", false],
    ]);
    // A range keeps its dash however it is spaced on both sides.
    expect(readFigures("15–30%").every((f) => f.range)).toBe(true);
    expect(readFigures("15 – 30%").every((f) => f.range)).toBe(true);
  });

  it("reads a spaced cell under its column, and in a page's table", () => {
    const cell = readCell("78 259", readHeader("Revenue (MSEK)"));
    expect(cell).toMatchObject({ kind: "number" });
    const md = "| Year | Revenue (MSEK) |\n| --- | ---: |\n| 2024 | 78 259 |";
    const f = extractFigures(md, { sourceId: "s9", how: "read" }).figures.find((x) => x.cell);
    expect(f?.shown).toBe(78_259);
  });
});
