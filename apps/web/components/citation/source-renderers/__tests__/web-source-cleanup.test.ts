import { describe, expect, it } from "vitest";

import { cleanWebSourceMarkdown } from "../web-source-cleanup";

describe("cleanWebSourceMarkdown", () => {
  it("turns literal and encoded <br> artifacts into line breaks", () => {
    const input = "one<br>two&lt;br&gt;three%3Cbr%3Efour";
    expect(cleanWebSourceMarkdown(input)).toBe("one\ntwo\nthree\nfour");
  });

  it("omits data-image markdown blobs while preserving alt text", () => {
    const input =
      "Before\n\n![Nike brand value](data:image/svg+xml,%3Csvg%20width='1000'%3E%3C/svg%3E)\n\nAfter";
    expect(cleanWebSourceMarkdown(input)).toBe(
      "Before\n\n[image omitted: Nike brand value]\n\nAfter"
    );
  });

  it("omits detached data-image blobs", () => {
    const input = "chart data:image/svg+xml,%3Csvg%20viewBox='0'%3E%3C/svg%3E end";
    expect(cleanWebSourceMarkdown(input)).toBe("chart [image omitted] end");
  });

  it("unescapes common reader-noise punctuation without destroying markdown", () => {
    const input = "1\\. First \\[7\\]\n\n| A \\| B |";
    expect(cleanWebSourceMarkdown(input)).toBe("1. First [7]\n\n| A | B |");
  });

  it("keeps the raw input recoverable by not mutating the caller's string", () => {
    const raw = "A<br>B";
    const clean = cleanWebSourceMarkdown(raw);
    expect(raw).toBe("A<br>B");
    expect(clean).toBe("A\nB");
  });
});

describe("cleanWebSourceMarkdown — escaped ampersands", () => {
  it("takes one level off a doubly escaped ampersand, so a heading reads 'Growth & Trends'", () => {
    expect(cleanWebSourceMarkdown("## Market Size, Share, Growth &amp;amp; Trends")).toContain(
      "Growth &amp; Trends"
    );
  });

  it("leaves a plain ampersand entity and fenced code alone", () => {
    const out = cleanWebSourceMarkdown("Rates &amp; fees\n\n```\n&amp;amp; stays\n```\n");
    expect(out).toContain("Rates &amp; fees");
    expect(out).toContain("&amp;amp; stays");
  });
});
