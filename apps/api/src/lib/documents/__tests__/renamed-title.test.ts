import { describe, expect, it } from "vitest";
import { resolveRenamedTitle } from "../renamed-title.js";

const JUNK = "Sourcing intelligence report. Needs to be 70-100 slides in…";

describe("resolveRenamedTitle", () => {
  it("keeps a simple.doc title exactly as typed, whatever dots the old title held", () => {
    const doc = { title: JUNK, format: "simpledoc" };
    expect(resolveRenamedTitle(doc, "Sourci")).toBe("Sourci");
    expect(resolveRenamedTitle(doc, "  Sourcing Market Intelligence Report  ")).toBe(
      "Sourcing Market Intelligence Report"
    );
  });

  it("lets a simple.doc title shrink one character at a time without anything coming back", () => {
    const doc = { title: "Q4 2024 v1.5 review", format: "simpledoc" };
    let typed = doc.title;
    while (typed.length > 1) {
      typed = typed.slice(0, -1);
      expect(resolveRenamedTitle(doc, typed)).toBe(typed.trim());
    }
  });

  it("rejects a title that is empty after trimming", () => {
    expect(resolveRenamedTitle({ title: "A", format: "simpledoc" }, "   ")).toBeNull();
    expect(resolveRenamedTitle({ title: "a.pptx", format: "pptx" }, "")).toBeNull();
  });

  it("still locks the real extension on uploaded files", () => {
    const deck = { title: "Q4 deck.pptx", format: "pptx" };
    expect(resolveRenamedTitle(deck, "Board deck")).toBe("Board deck.pptx");
    expect(resolveRenamedTitle(deck, "Board deck.PPTX")).toBe("Board deck.pptx");
  });

  it("does not mistake an embedded dot for an extension on an upload", () => {
    expect(resolveRenamedTitle({ title: "Pricing Model 2.1", format: "xlsx" }, "Pricing")).toBe(
      "Pricing"
    );
    expect(resolveRenamedTitle({ title: JUNK, format: "docx" }, "Report")).toBe("Report");
  });
});
