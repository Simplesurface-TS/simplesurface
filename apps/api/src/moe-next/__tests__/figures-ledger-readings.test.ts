/**
 * A table cell's other reading (figures-ledger asWritten), for matching only. 18 Nov curation, round 1: the filing
 * writer's "### By country (thousands of units)" table stated Germany's 356 and 193; the BDH page says 356.000 and
 * 193.000. The cell's record keeps no unit from the heading (PR 1071 review 3); its other reading is in the heading's
 * scale, so the source bears it out.
 */
import { describe, expect, it } from "vitest";
import { asWritten, figuresInUnits, readingsOf } from "../figures-ledger.js";
import { backs, extractFigures } from "../numbers.js";

const ROUND_1 = [
  "### By country (thousands of units)",
  "",
  "| Country | 2023 | 2024 | Source |",
  "| --- | --- | --- | --- |",
  "| Germany | 356 | 193 | [5, 6, 7] |",
].join("\n");
const BDH =
  "Wurden 2023 noch 356.000 Wärmepumpen verkauft, waren es 2024 nur noch 193.000. Das Ziel ist, dass pro Jahr mindestens 500.000 Wärmepumpen eingebaut werden.";

describe("asWritten: a table cell's other reading", () => {
  it("reads a bare cell under a heading's bracketed scale in that scale, and the page bears it out", () => {
    const cells = figuresInUnits(ROUND_1);
    expect(cells.map((f) => f.value)).toEqual([356, 193]);
    expect(cells.map((f) => asWritten(f)?.value)).toEqual([356_000, 193_000]);
    const page = extractFigures(BDH, { sourceId: "s35", how: "read" }).figures;
    for (const cell of cells)
      expect(readingsOf(cell).some((r) => page.some((s) => backs(r, s)))).toBe(true);
  });

  it("gives no other reading under a heading with no bracketed scale", () => {
    for (const heading of ["### By country", "### A $5 billion market"]) {
      const [cell] = figuresInUnits(
        `${heading}\n\n| Country | 2023 |\n| --- | --- |\n| Germany | 356 |`
      ).filter((f) => f.cell);
      expect(asWritten(cell!), heading).toBeNull();
    }
  });

  it("still gives a cell with its own unit its digits as written", () => {
    const [cell] = figuresInUnits("| Firm | Sales (INR crore) |\n| --- | --- |\n| A | 925 |");
    expect(cell!.value).toBe(9_250_000_000);
    expect(asWritten(cell!)).toMatchObject({ value: 925, unit: null, scale: 1 });
  });
});
