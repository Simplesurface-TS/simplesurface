// Step 6 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 6, §8). Lower-level coverage of bind.ts's
// own exported helpers; the full trap suite (exact dimension states + outcome, per field) lives
// in check.test.ts, which exercises bindCandidate() through checkCandidate() end to end.
import { describe, expect, it } from "vitest";
import {
  splitClauses,
  isValidTableRow,
  regionCanonical,
  classifyPeriodToken,
  findTokens,
} from "../bind.js";
import { loadRegistry } from "../plan.js";
import type { Passage } from "../types.js";

const registry = loadRegistry();

describe("probe0 bind: splitClauses (§8.1)", () => {
  it("splits on a semicolon", () => {
    const c = splitClauses("Prices rose; volumes fell.");
    expect(c.map((x) => x.text)).toEqual(["Prices rose;", " volumes fell."]);
  });

  it("splits on comma+space, never a thousands comma (no space after it)", () => {
    const c = splitClauses("Demand reached 1,234 Mt, up from last year.");
    expect(c.map((x) => x.text)).toEqual(["Demand reached 1,234 Mt, ", "up from last year."]);
  });

  it("splits before 'while', 'unlike' and the other listed conjunctions", () => {
    const c1 = splitClauses("Prices fell 3% while volumes rose 2%.");
    expect(c1.map((x) => x.text)).toEqual(["Prices fell 3% ", "while volumes rose 2%."]);
    const c2 = splitClauses("Unlike Europe, North America grew.");
    expect(c2.map((x) => x.text)).toEqual(["Unlike Europe, ", "North America grew."]);
  });

  it("returns the whole text as one clause when there is nothing to split on", () => {
    const c = splitClauses("Demand grew steadily this year.");
    expect(c).toHaveLength(1);
    expect(c[0]!.text).toBe("Demand grew steadily this year.");
  });
});

describe("probe0 bind: isValidTableRow (§8.4)", () => {
  const headers = ["Component", "Europe", "North America"];

  it("valid when the row has exactly as many cells as the header and none are empty/dash/n-a", () => {
    const p: Passage = {
      id: "p",
      sourceId: "S1",
      kind: "table_row",
      text: "| fibre | 38.0 | 36.5 |",
      start: 0,
      end: 0,
      locator: "l",
      headers,
      rowLabel: "fibre",
    };
    expect(isValidTableRow(p)).toBe(true);
  });

  it("invalid when the cell count does not match the header", () => {
    const p: Passage = {
      id: "p",
      sourceId: "S1",
      kind: "table_row",
      text: "| fibre | 36.5 |",
      start: 0,
      end: 0,
      locator: "l",
      headers,
      rowLabel: "fibre",
    };
    expect(isValidTableRow(p)).toBe(false);
  });

  it("R1: invalid only for a candidate whose OWN cell is a dash, en dash, em dash, 'n/a' or empty", () => {
    for (const dash of ["-", "–", "—", "n/a", "N/A", ""]) {
      const text = `| fibre | ${dash} | 36.5 |`;
      const p: Passage = {
        id: "p",
        sourceId: "S1",
        kind: "table_row",
        text,
        start: 0,
        end: 0,
        locator: "l",
        headers,
        rowLabel: "fibre",
      };
      expect(
        isValidTableRow(p, text.indexOf(dash === "" ? "|  |" : dash) + (dash === "" ? 1 : 0))
      ).toBe(false);
    }
  });

  it("R1: a dash in ANOTHER cell no longer voids this cell's header (cell count still matches)", () => {
    const text = "| fibre | - | 36.5 |";
    const p: Passage = {
      id: "p",
      sourceId: "S1",
      kind: "table_row",
      text,
      start: 0,
      end: 0,
      locator: "l",
      headers,
      rowLabel: "fibre",
    };
    expect(isValidTableRow(p, text.indexOf("36.5"))).toBe(true);
  });

  it("a sentence passage is never a valid table row", () => {
    const p: Passage = {
      id: "p",
      sourceId: "S1",
      kind: "sentence",
      text: "Demand grew.",
      start: 0,
      end: 0,
      locator: "l",
    };
    expect(isValidTableRow(p)).toBe(false);
  });
});

describe("probe0 bind: regionCanonical", () => {
  it("maps a region's own words to its canonical key", () => {
    expect(regionCanonical("Europe", registry)).toBe("europe");
    expect(regionCanonical("European", registry)).toBe("europe");
    expect(regionCanonical("North America", registry)).toBe("north_america");
    expect(regionCanonical("global", registry)).toBe("global");
    expect(regionCanonical("worldwide", registry)).toBe("global");
  });

  it("maps a listed 'other region' to a distinct other:<word> key (never equal to a real region)", () => {
    expect(regionCanonical("EU-27", registry)).toBe("other:EU-27");
    expect(regionCanonical("EU-27", registry)).not.toBe("europe");
    // S1 (2026-09-25): the US spellings are one region group of their own, never a field region.
    expect(regionCanonical("USA", registry)).toBe("united_states");
    expect(regionCanonical("U.S.", registry)).toBe("united_states");
  });

  it("is case-insensitive", () => {
    expect(regionCanonical("europe", registry)).toBe("europe");
    expect(regionCanonical("EUROPE", registry)).toBe("europe");
  });
});

describe("probe0 bind: classifyPeriodToken", () => {
  it("classifies a bare year", () => {
    expect(classifyPeriodToken("2025")).toBe("year");
  });
  it("classifies a quarter token", () => {
    expect(classifyPeriodToken("Q3 2026")).toBe("quarter");
  });
  it("classifies H1/YTD/LTM/month/month-range as 'other'", () => {
    expect(classifyPeriodToken("H1 2026")).toBe("other");
    expect(classifyPeriodToken("YTD")).toBe("other");
    expect(classifyPeriodToken("LTM")).toBe("other");
    expect(classifyPeriodToken("September 2026")).toBe("other");
    expect(classifyPeriodToken("Jan-Aug 2026")).toBe("other");
  });
});

describe("probe0 bind: findTokens (word boundaries, longest match)", () => {
  it("matches a symbol-only token like '%' with no adjacent word character on either side", () => {
    expect(findTokens("Prices fell 3,5 % on the year.", ["%", "per cent"])).toEqual(["%"]);
  });

  it("does not let a short token double-count inside a longer one that also matched ('t' inside 'Mio. t')", () => {
    expect(findTokens("Volume reached 1,234 Mio. t overall.", ["t", "Mio. t", "kt"])).toEqual([
      "Mio. t",
    ]);
  });

  it("does not let 't' double-count inside 'EUR/t'", () => {
    expect(findTokens("Price stood at 92.0 EUR/t today.", ["t", "EUR/t"])).toEqual(["EUR/t"]);
  });

  it("two or more genuinely distinct tokens are all returned", () => {
    expect(findTokens("Europe's exports to Asia grew.", ["Europe", "Asia"])).toEqual([
      "Europe",
      "Asia",
    ]);
  });
});
