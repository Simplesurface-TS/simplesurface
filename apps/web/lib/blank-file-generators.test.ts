/**
 * Tests for blank-file-generators (Pass 19a). The generator
 * functions themselves (createBlankXlsxFile, createBlankPptxFile)
 * are exercised indirectly at runtime — they dynamically import
 * heavy libs (xlsx, pptxgenjs) which inflate test startup and
 * aren't worth a Vitest integration. uniqueDefaultName is the only
 * pure logic worth locking in, and it handles the "don't clobber
 * the sidebar list with duplicate names" case so the tests guard
 * that explicitly.
 */

import { describe, expect, it } from "vitest";
import { defaultDocumentName, uniqueDefaultName } from "./blank-file-generators";

describe("uniqueDefaultName", () => {
  it("returns the base + ext when no conflict", () => {
    expect(uniqueDefaultName([], "Untitled Presentation", ".pptx")).toBe(
      "Untitled Presentation.pptx"
    );
  });

  it("returns base + ext when existing names don't match", () => {
    expect(uniqueDefaultName(["report.pdf", "notes.txt"], "Untitled Presentation", ".pptx")).toBe(
      "Untitled Presentation.pptx"
    );
  });

  it("appends ' 2' on first collision", () => {
    expect(
      uniqueDefaultName(["Untitled Presentation.pptx"], "Untitled Presentation", ".pptx")
    ).toBe("Untitled Presentation 2.pptx");
  });

  it("keeps incrementing until unused", () => {
    const existing = [
      "Untitled Presentation.pptx",
      "Untitled Presentation 2.pptx",
      "Untitled Presentation 3.pptx",
    ];
    expect(uniqueDefaultName(existing, "Untitled Presentation", ".pptx")).toBe(
      "Untitled Presentation 4.pptx"
    );
  });

  it("is case-sensitive (matches Set semantics)", () => {
    // Users who manually renamed a file to lowercase shouldn't be
    // blocked from creating "Untitled Presentation.pptx" — the two
    // are distinct names on the filesystem + in our sidebar, and
    // case-insensitive matching would be its own UX question.
    expect(
      uniqueDefaultName(["untitled presentation.pptx"], "Untitled Presentation", ".pptx")
    ).toBe("Untitled Presentation.pptx");
  });

  it("handles xlsx separately from pptx (different extensions don't collide)", () => {
    // "Untitled Presentation.pptx" doesn't block "Untitled Spreadsheet.xlsx"
    // — the caller passes the matching (base, ext) pair.
    expect(uniqueDefaultName(["Untitled Presentation.pptx"], "Untitled Spreadsheet", ".xlsx")).toBe(
      "Untitled Spreadsheet.xlsx"
    );
  });
});

/**
 * S4 (D19) — Word documents and simple.docs used to be created as the literal "Untitled", so a workspace with a few
 * of each showed several identical sidebar rows and several identical tabs.
 */
describe("defaultDocumentName", () => {
  it("names a Word document and a simple.doc distinctly", () => {
    expect(defaultDocumentName([], "docx")).toBe("Untitled Document.docx");
    expect(defaultDocumentName([], "simpledoc")).toBe("Untitled simpledoc");
  });

  it("numbers the next one, the way the blank Office files already are", () => {
    expect(defaultDocumentName(["Untitled Document.docx"], "docx")).toBe(
      "Untitled Document 2.docx"
    );
    expect(defaultDocumentName(["Untitled simpledoc", "Untitled simpledoc 2"], "simpledoc")).toBe(
      "Untitled simpledoc 3"
    );
  });

  it("counts only its own kind", () => {
    expect(defaultDocumentName(["Untitled simpledoc"], "docx")).toBe("Untitled Document.docx");
  });
});
