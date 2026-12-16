// Step 5 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 5, §7 P4 cut.ts).
import { describe, expect, it } from "vitest";
import { cutPage, sentencesOf, windowSentences } from "../cut.js";

describe("probe0 cut: markdown tables become one passage per data row", () => {
  const page = [
    "Some intro text about the market.",
    "",
    "Share of converting cost by component, %, 2025.",
    "",
    "| Component | Europe | North America |",
    "|---|---|---|",
    "| fibre | 38.0 | 36.5 |",
    "| energy | 21.5 | 16.0 |",
    "",
    "The rest of the page is placeholder text too.",
  ].join("\n");

  it("emits one passage per data row, kind table_row", () => {
    const passages = cutPage("S1", page);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.rowLabel)).toEqual(["fibre", "energy"]);
  });

  it("carries the caption (the line above the table)", () => {
    const passages = cutPage("S1", page);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows[0]!.caption).toBe("Share of converting cost by component, %, 2025.");
  });

  it("carries the header row", () => {
    const passages = cutPage("S1", page);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows[0]!.headers).toEqual(["Component", "Europe", "North America"]);
  });

  it("locator names the table and row", () => {
    const passages = cutPage("S1", page);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows[0]!.locator).toBe("table 1, row fibre");
    expect(rows[1]!.locator).toBe("table 1, row energy");
  });

  it("row text is the row's own line, not the header or separator", () => {
    const passages = cutPage("S1", page);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows[0]!.text).toBe("| fibre | 38.0 | 36.5 |");
  });

  it("two tables on one page get distinct table indices", () => {
    const twoTables = [
      "| A | B |",
      "|---|---|",
      "| a1 | b1 |",
      "",
      "Some prose in between.",
      "",
      "| C | D |",
      "|---|---|",
      "| c1 | d1 |",
    ].join("\n");
    const passages = cutPage("S1", twoTables);
    const rows = passages.filter((p) => p.kind === "table_row");
    expect(rows.map((r) => r.locator)).toEqual(["table 1, row a1", "table 2, row c1"]);
  });
});

describe("probe0 cut: sentence splitting follows cite.ts's rule", () => {
  it("splits on '. ' followed by a capital letter", () => {
    expect(sentencesOf("Demand grew 2%. The market stayed firm.")).toEqual([
      "Demand grew 2%.",
      "The market stayed firm.",
    ]);
  });

  it("does not split a decimal number", () => {
    expect(sentencesOf("Demand reached 42.1 Mt in the period.")).toEqual([
      "Demand reached 42.1 Mt in the period.",
    ]);
  });

  it("does not split after a common abbreviation (Dr., Inc., approx.)", () => {
    expect(sentencesOf("Dr. Smith reported the figures. The board approved them.")).toEqual([
      "Dr. Smith reported the figures.",
      "The board approved them.",
    ]);
    expect(sentencesOf("Northgate Board Inc. released results today.")).toEqual([
      "Northgate Board Inc. released results today.",
    ]);
  });

  it("splits on '!' and '?' too", () => {
    expect(sentencesOf("Prices jumped! Demand fell? The market is volatile.")).toEqual([
      "Prices jumped!",
      "Demand fell?",
      "The market is volatile.",
    ]);
  });
});

describe("probe0 cut: sentence windows of at most ~600 characters", () => {
  it("keeps a short paragraph as one window", () => {
    const sentences = ["Demand grew 2%.", "The market stayed firm.", "Prices were flat."];
    expect(windowSentences(sentences)).toHaveLength(1);
  });

  it("splits into multiple windows once ~600 characters would be exceeded, never splitting a sentence", () => {
    const longSentence = `Demand grew across every region this year. ${"x".repeat(580)}.`;
    const sentences = [longSentence, "A short final sentence."];
    const windows = windowSentences(sentences, 600);
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows[0]).toBe(longSentence);
    expect(windows.join(" ")).toContain("A short final sentence.");
  });

  it("prose outside tables is cut into paragraph passages", () => {
    const page = "Demand grew 2% this year. The market stayed firm. Prices were flat overall.";
    const passages = cutPage("S1", page);
    expect(passages).toHaveLength(1);
    expect(passages[0]!.kind).toBe("sentence");
    expect(passages[0]!.locator).toBe("paragraph 1");
    expect(passages[0]!.text).toContain("Demand grew 2%");
  });

  it("assigns S<n>-p<k> ids in reading order across tables and prose", () => {
    const page = [
      "Intro sentence here.",
      "",
      "| A | B |",
      "|---|---|",
      "| a1 | b1 |",
      "",
      "Closing sentence here.",
    ].join("\n");
    const passages = cutPage("S3", page);
    expect(passages.map((p) => p.id)).toEqual(["S3-p1", "S3-p2", "S3-p3"]);
    expect(passages.every((p) => p.sourceId === "S3")).toBe(true);
  });
});
