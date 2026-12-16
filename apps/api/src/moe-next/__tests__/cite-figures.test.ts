/** The claim check compares a claim's figures with the records of the passages it cites (wave 1 batch 1, C6). */
import { describe, expect, it } from "vitest";
import { addPassage, calcSource, newEvidence, webSource } from "../evidence.js";
import { extractClaims } from "../cite.js";

function store(text: string) {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://example.com/report", title: "Report" });
  const p = addPassage(ev, s, text);
  return { ev, id: p.id };
}

describe("a claim's figures against the cited passage's records", () => {
  it("reads Indian grouping: Rs 11,49,307 crore is the passage's 1,149,307 crore", () => {
    const { ev, id } = store("Sales were Rs 1,149,307 crore in FY25.");
    const [c] = extractClaims(`Sales were Rs 11,49,307 crore in FY25 [${id}].`, ev);
    expect(c!.missingNumbers).toEqual([]);
    const [off] = extractClaims(`Sales were Rs 11,59,307 crore in FY25 [${id}].`, ev);
    expect(off!.missingNumbers).toEqual(["Rs 11,59,307 crore"]);
  });

  it("a range shares its unit: 44–46% is backed by 44% and 46%, not by 44% alone", () => {
    const { ev, id } = store("Margins were 44% in 2023 and 46% in 2024.");
    expect(extractClaims(`Margins were 44–46% [${id}].`, ev)[0]!.missingNumbers).toEqual([]);
    const only = store("Margins were 44% in 2023.");
    expect(extractClaims(`Margins were 44–46% [${only.id}].`, only.ev)[0]!.missingNumbers).toEqual([
      "46%",
    ]);
  });

  it("a figure of the passage's table is found in its record, with the column's unit", () => {
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://example.com/t", title: "T" });
    const p = addPassage(ev, s, "| Item | INR crore |\n| --- | --- |\n| Sales | 92,500 |", {
      keepLines: true,
    });
    const claim = extractClaims(`Sales were Rs 925 billion [${p.id}].`, ev)[0]!;
    expect(claim.missingNumbers).toEqual([]);
  });

  it("a figure of a cited calculation, or one it was worked from, is backed", () => {
    const ev = newEvidence();
    const c = calcSource(ev, {
      expression: "87.45 * 83",
      result: "7,258.4",
      label: "size",
      unit: "INR million",
    });
    const claim = extractClaims(`It is 7,258.4 INR million, from 87.45 [${c.id}].`, ev)[0]!;
    expect(claim.missingNumbers).toEqual([]);
    expect(extractClaims(`It is 9,999 INR million [${c.id}].`, ev)[0]!.missingNumbers).toEqual([
      "9,999 INR million",
    ]);
  });

  it("a signed figure and a figure with no citation", () => {
    const { ev, id } = store("Profit fell −5% on the year.");
    expect(extractClaims(`Profit fell −5% [${id}].`, ev)[0]!.missingNumbers).toEqual([]);
    expect(extractClaims("Sales were 12,500 units.", ev)[0]!.uncitedNumbers).toEqual(["12,500"]);
  });
});
