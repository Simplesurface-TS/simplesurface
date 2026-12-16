import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  citationNumbers,
  fileNameFor,
  isWrittenFormat,
  parseReport,
  tablesOf,
  textOf,
  writerFor,
} from "../index.js";

const REPORT = readFileSync(
  fileURLToPath(new URL("./fixtures/report.md", import.meta.url)),
  "utf8"
);

describe("parseReport", () => {
  const doc = parseReport(REPORT);

  it("keeps the title, headings, lists, quote and both tables", () => {
    const types = (doc.content ?? []).map((n) => n.type);
    expect(types[0]).toBe("heading");
    expect(textOf(doc.content![0]!)).toBe("Harbor Freight Co and Pinecrest Foods: 2025 summary");
    expect(types).toEqual(
      expect.arrayContaining(["paragraph", "bulletList", "orderedList", "blockquote", "table"])
    );
  });

  it("finds citation numbers in reading order, once each", () => {
    expect(citationNumbers(doc).slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("finds both tables with their header row and the heading above them", () => {
    const tables = tablesOf(doc);
    expect(tables).toHaveLength(2);
    expect(tables[0]!.heading).toBe("Regional sales");
    expect(tables[0]!.header!.map(textOf)).toEqual([
      "Region",
      "Q1 sales (units)",
      "Q2 sales (units)",
      "Change",
    ]);
    expect(tables[0]!.rows).toHaveLength(4);
    expect(textOf(tables[0]!.rows[0]![2]!)).toBe("2,115 [4]");
    expect(citationNumbers({ type: "row", content: tables[0]!.rows[0] })).toEqual([4]);
    expect(tables[1]!.heading).toBe("Price list");
  });

  it("keeps non-Latin text and currency signs exactly", () => {
    const all = textOf(doc);
    for (const s of ["₹1,200 crore", "Zürich", "東京", "EUR 38 million", "$1,099"])
      expect(all).toContain(s);
  });
});

describe("fileNameFor", () => {
  it("makes a safe name with the extension", () => {
    expect(fileNameFor('Q2: "North" vs South / West?', "docx")).toBe("Q2 North vs South West.docx");
    expect(fileNameFor("   ", "docx")).toBe("Report.docx");
    expect(fileNameFor("A".repeat(200), "docx")).toMatch(/^A{120}\.docx$/);
    expect(fileNameFor(`${"word ".repeat(40)}end`, "docx").length).toBeLessThanOrEqual(125);
  });
});

describe("writerFor", () => {
  it("has a writer for every format, and each answers ok or a plain reason", async () => {
    // Excel is made by the file maker (apps/api/src/file-maker), not by a writer.
    expect(isWrittenFormat("xlsx")).toBe(false);
    for (const f of ["docx"] as const) {
      expect(isWrittenFormat(f)).toBe(true);
      const r = await writerFor(f)({ title: "T", markdown: "# T\n\nx" });
      expect(r).toHaveProperty("ok");
    }
    expect(isWrittenFormat("pptx")).toBe(false);
    // PDF is not made here: the document server converts only stored documents (see writers/index.ts).
    expect(isWrittenFormat("pdf")).toBe(false);
  });
});
