/**
 * Issue #30 — structural cleanup for scraped web source markdown.
 *
 * The debris finding had three distinct causes: literal "Trace Id"-style
 * text that is genuinely the SOURCE PAGE's own content (must survive
 * untouched — this cleaner is structural only, never a content judgment),
 * duplicated content blocks, and runs of repeated image-omitted
 * placeholder lines. These tests pin the two new structural behaviors
 * (dedupe blocks, collapse placeholder runs) plus the pre-existing
 * data-image/whitespace behavior this module absorbed from
 * apps/web's former inline cleaner.
 */

import { describe, expect, it } from "vitest";
import { cleanScrapedSourceMarkdown } from "./markdown-source-cleanup.js";

describe("cleanScrapedSourceMarkdown", () => {
  it("never touches ordinary page content, however debris-looking (Trace Id text is real content)", () => {
    const input =
      "Sign-in error.\n\nThis is Trace Id: 4f2a9c1e-88b0-4e3a-9c77-1a2b3c4d5e6f. Please contact support.";
    expect(cleanScrapedSourceMarkdown(input)).toBe(input);
  });

  it("collapses a run of 2+ identical image-omitted lines to one, but keeps a lone one untouched", () => {
    const input = "Header\n\n[image omitted]\n[image omitted]\n[image omitted]\n\nFooter";
    expect(cleanScrapedSourceMarkdown(input)).toBe("Header\n\n[image omitted]\n\nFooter");

    const lone = "Header\n\n[image omitted]\n\nFooter";
    expect(cleanScrapedSourceMarkdown(lone)).toBe(lone);
  });

  it("collapses a run of identical labeled image-omitted lines, keyed on the exact label", () => {
    const input = "[image omitted: icon]\n[image omitted: icon]\n[image omitted: icon]";
    expect(cleanScrapedSourceMarkdown(input)).toBe("[image omitted: icon]");

    // Different labels are NOT the same line — never collapsed together.
    const mixed = "[image omitted: a]\n[image omitted: b]";
    expect(cleanScrapedSourceMarkdown(mixed)).toBe(mixed);
  });

  it("dedupes a whole repeated block (paragraph) that appears more than once, keeping the first occurrence", () => {
    const paragraph = "This is a long enough paragraph to clear the dedupe length floor for sure.";
    const input = `${paragraph}\n\nSome other real content in between.\n\n${paragraph}`;
    const result = cleanScrapedSourceMarkdown(input);
    expect(
      (result.match(new RegExp(paragraph.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length
    ).toBe(1);
    expect(result).toContain("Some other real content in between.");
  });

  it("does NOT dedupe short blocks — a brief repeated fragment is not provably a scraper artifact", () => {
    const input = "TBD\n\nSome real content here.\n\nTBD";
    expect(cleanScrapedSourceMarkdown(input)).toBe(input);
  });

  it("does not dedupe two DIFFERENT long blocks, only byte-identical ones", () => {
    const a = "This is the first long paragraph, well over the dedupe length floor threshold.";
    const b = "This is a completely different second paragraph, also over the length floor.";
    const input = `${a}\n\n${b}`;
    expect(cleanScrapedSourceMarkdown(input)).toBe(input);
  });

  // Parity with the pre-existing web-source-cleanup.ts behavior this module
  // absorbed — same fixtures as apps/web's web-source-cleanup.test.ts.
  it("turns literal and encoded <br> artifacts into line breaks", () => {
    const input = "one<br>two&lt;br&gt;three%3Cbr%3Efour";
    expect(cleanScrapedSourceMarkdown(input)).toBe("one\ntwo\nthree\nfour");
  });

  it("omits data-image markdown blobs while preserving alt text", () => {
    const input =
      "Before\n\n![Nike brand value](data:image/svg+xml,%3Csvg%20width='1000'%3E%3C/svg%3E)\n\nAfter";
    expect(cleanScrapedSourceMarkdown(input)).toBe(
      "Before\n\n[image omitted: Nike brand value]\n\nAfter"
    );
  });

  it("omits detached data-image blobs", () => {
    const input = "chart data:image/svg+xml,%3Csvg%20viewBox='0'%3E%3C/svg%3E end";
    expect(cleanScrapedSourceMarkdown(input)).toBe("chart [image omitted] end");
  });

  it("unescapes common reader-noise punctuation without destroying markdown", () => {
    const input = "1\\. First \\[7\\]\n\n| A \\| B |";
    expect(cleanScrapedSourceMarkdown(input)).toBe("1. First [7]\n\n| A | B |");
  });

  it("is idempotent — applying it to already-clean output is a no-op", () => {
    const input =
      "Header\n\n[image omitted]\n[image omitted]\n\nSome real content that stays as-is.";
    const once = cleanScrapedSourceMarkdown(input);
    const twice = cleanScrapedSourceMarkdown(once);
    expect(twice).toBe(once);
  });

  it("keeps the raw input recoverable by not mutating the caller's string", () => {
    const raw = "A<br>B";
    const clean = cleanScrapedSourceMarkdown(raw);
    expect(raw).toBe("A<br>B");
    expect(clean).toBe("A\nB");
  });
});
