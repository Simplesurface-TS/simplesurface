import { describe, expect, it } from "vitest";
import {
  accumulate,
  classifyCaption,
  emptyHistogram,
  redactPii,
  SAMPLE_LIMIT,
} from "../caption-classifier.js";
import { DRY_RUN_FIXTURES } from "../caption-survey-fixtures.js";

describe("classifyCaption", () => {
  it("classifies the documented Sprint 15.5 shape as exact_match", () => {
    expect(classifyCaption("Page 3 · acme-10k.pdf")).toBe("exact_match");
    expect(classifyCaption("Page 12 · annual-report.docx")).toBe("exact_match");
    expect(classifyCaption("Page 1 · q1-deck.pptx")).toBe("exact_match");
  });

  it("classifies Page-prefixed strings without an extension as pageish", () => {
    expect(classifyCaption("Page 3 · acme-10k")).toBe("pageish");
    expect(classifyCaption("Page 7")).toBe("pageish");
    expect(classifyCaption("Page 42 — see appendix")).toBe("pageish");
  });

  it("classifies extension-suffixed strings without Page prefix as fileish", () => {
    expect(classifyCaption("acme-10k.pdf")).toBe("fileish");
    expect(classifyCaption("snapshot.png")).toBe("fileish");
    expect(classifyCaption("see notes.docx")).toBe("fileish");
  });

  it("classifies arbitrary user notes as free_text", () => {
    expect(classifyCaption("Quarterly revenue trend")).toBe("free_text");
    expect(classifyCaption("Investigate this!!")).toBe("free_text");
    expect(classifyCaption("ACME — meeting prep")).toBe("free_text");
  });

  it("classifies empty / whitespace / non-string as empty", () => {
    expect(classifyCaption("")).toBe("empty");
    expect(classifyCaption("   ")).toBe("empty");
    expect(classifyCaption("\n\t")).toBe("empty");
    expect(classifyCaption(null)).toBe("empty");
    expect(classifyCaption(undefined)).toBe("empty");
    expect(classifyCaption(42)).toBe("empty");
  });

  it("does NOT classify exact_match shapes as fileish (precedence guard)", () => {
    // Regression: both regexes match "Page 3 · file.pdf"; classifier must
    // return exact_match, never the looser fileish bucket.
    expect(classifyCaption("Page 3 · file.pdf")).toBe("exact_match");
  });
});

describe("redactPii", () => {
  it("redacts email addresses", () => {
    expect(redactPii("Contact joshua@example.com for details")).toBe("Contact [email] for details");
  });

  it("redacts phone-shaped digit runs", () => {
    expect(redactPii("Call +1 (555) 123-4567 today")).toContain("[phone]");
    expect(redactPii("9876543210 is the number")).toContain("[phone]");
  });

  it("does NOT redact short numeric runs (e.g. page numbers, years)", () => {
    expect(redactPii("Page 3 of report")).toBe("Page 3 of report");
    expect(redactPii("Q1 2025 results")).toBe("Q1 2025 results");
  });

  it("redacts capitalised name pairs", () => {
    expect(redactPii("Reviewed by Joshua Soans")).toBe("Reviewed by [name]");
  });

  it("preserves Page N and file extensions in the documented shape", () => {
    // The shape we care most about must survive redaction so survey
    // samples remain interpretable.
    expect(redactPii("Page 3 · acme-10k.pdf")).toBe("Page 3 · acme-10k.pdf");
  });
});

describe("accumulate", () => {
  it("counts categories and caps samples at SAMPLE_LIMIT", () => {
    const hist = emptyHistogram();
    for (let i = 0; i < SAMPLE_LIMIT + 3; i += 1) {
      accumulate(hist, `Page ${i + 1} · file-${i}.pdf`);
    }
    expect(hist.exact_match.count).toBe(SAMPLE_LIMIT + 3);
    expect(hist.exact_match.samples.length).toBe(SAMPLE_LIMIT);
  });

  it("redacts samples by default", () => {
    const hist = emptyHistogram();
    accumulate(hist, "Sent to joshua@example.com for review");
    expect(hist.free_text.samples[0]).toBe("Sent to [email] for review");
  });

  it("respects redact:false for fixture / test paths", () => {
    const hist = emptyHistogram();
    accumulate(hist, "Sent to joshua@example.com for review", {
      redact: false,
    });
    expect(hist.free_text.samples[0]).toBe("Sent to joshua@example.com for review");
  });

  it("does not store empty-string samples", () => {
    const hist = emptyHistogram();
    accumulate(hist, "");
    accumulate(hist, "   ");
    expect(hist.empty.count).toBe(2);
    expect(hist.empty.samples.length).toBe(0);
  });
});

describe("dry-run fixture coverage", () => {
  it("produces a non-empty histogram with all five categories represented", () => {
    const hist = emptyHistogram();
    for (const fixture of DRY_RUN_FIXTURES) {
      accumulate(hist, fixture, { redact: false });
    }
    expect(hist.exact_match.count).toBeGreaterThan(0);
    expect(hist.pageish.count).toBeGreaterThan(0);
    expect(hist.fileish.count).toBeGreaterThan(0);
    expect(hist.free_text.count).toBeGreaterThan(0);
    expect(hist.empty.count).toBeGreaterThan(0);
  });
});
