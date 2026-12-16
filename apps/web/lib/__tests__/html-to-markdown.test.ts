/**
 * Sprint M2 / PR M2-A leg 1 — unit tests for the chat-text HTML->markdown
 * sanitizer. Pins the three fixtures the brief requires:
 *   - a valid text segment carrying raw `<ul><li><p>…</strong>` renders as clean
 *     markdown, never literal tags;
 *   - plain markdown / plain text passes through byte-identical;
 *   - code examples containing HTML are never rewritten.
 * Plus leg-3 head-strip coverage via `sanitizeChatMarkdown`.
 */

import { describe, expect, it } from "vitest";
import { containsHtmlMarkup, htmlToMarkdown, sanitizeChatMarkdown } from "../html-to-markdown";

describe("containsHtmlMarkup", () => {
  it("detects real HTML element tags", () => {
    expect(containsHtmlMarkup("<ul><li>a</li></ul>")).toBe(true);
    expect(containsHtmlMarkup("intro <strong>bold</strong>")).toBe(true);
    expect(containsHtmlMarkup("<p>hi</p>")).toBe(true);
  });

  it("does NOT trip on prose comparisons, autolinks, or generics", () => {
    expect(containsHtmlMarkup("5 < 10 and 3 > 2")).toBe(false);
    expect(containsHtmlMarkup("visit <https://example.com>")).toBe(false);
    expect(containsHtmlMarkup("a Map<string, number> type")).toBe(false);
    expect(containsHtmlMarkup("## Heading\n\n- item **bold**")).toBe(false);
  });
});

describe("htmlToMarkdown — the raw-HTML-in-chat fix (fixture 1)", () => {
  it("converts a leaked <ul><li><p><strong> block to clean markdown, never literal tags", () => {
    const raw =
      "<ul><li><p><strong>EU Organic</strong> and <strong>USDA Organic</strong> certified.</p></li></ul>";
    const out = htmlToMarkdown(raw);
    expect(out).not.toMatch(/<\/?[a-z]/i); // no literal tags survive
    expect(out).toContain("- ");
    expect(out).toContain("**EU Organic**");
    expect(out).toContain("**USDA Organic**");
  });

  it("converts headings, links, line breaks, and ordered lists", () => {
    expect(htmlToMarkdown("<h2>Findings</h2>")).toContain("## Findings");
    expect(htmlToMarkdown('<a href="https://x.com">X</a>')).toBe("[X](https://x.com)");
    expect(htmlToMarkdown("a<br/>b")).toBe("a\nb");
    const ol = htmlToMarkdown("<ol><li>first</li><li>second</li></ol>");
    expect(ol).toContain("1. first");
    expect(ol).toContain("2. second");
  });

  it("decodes entities and strips residual/unknown tags", () => {
    expect(htmlToMarkdown("<p>AT&amp;T &lt;filing&gt;</p>")).toContain("AT&T <filing>");
    // an unknown/unmodelled tag is stripped, its text kept — never rendered raw
    const out = htmlToMarkdown("<section><p>kept</p></section>");
    expect(out).not.toContain("<section");
    expect(out).toContain("kept");
  });
});

describe("htmlToMarkdown — byte-identical passthrough (fixture 2)", () => {
  it("returns pure-markdown segments unchanged", () => {
    const md =
      "## Heading\n\n- item one **bold**\n- item two [link](https://x.com)\n\n| a | b |\n| - | - |\n| 1 | 2 |";
    expect(htmlToMarkdown(md)).toBe(md);
  });

  it("returns plain text with < / > comparisons unchanged", () => {
    const txt = "Revenue grew when x < y and margin > 10%.";
    expect(htmlToMarkdown(txt)).toBe(txt);
  });

  it("returns empty / whitespace unchanged", () => {
    expect(htmlToMarkdown("")).toBe("");
    expect(htmlToMarkdown("  ")).toBe("  ");
  });
});

describe("htmlToMarkdown — code protection (fixture 3)", () => {
  it("never rewrites HTML inside inline code", () => {
    const raw = "Use `<strong>bold</strong>` for emphasis.";
    // The only HTML is inside backticks -> byte-identical passthrough is NOT
    // guaranteed (the outer string has a tag), but the code span must survive.
    const out = htmlToMarkdown(raw);
    expect(out).toContain("`<strong>bold</strong>`");
  });

  it("never rewrites HTML inside a fenced code block", () => {
    const raw = "Example:\n```html\n<ul><li>x</li></ul>\n```\ndone";
    const out = htmlToMarkdown(raw);
    expect(out).toContain("```html\n<ul><li>x</li></ul>\n```");
    expect(out).toContain("done");
  });
});

describe("sanitizeChatMarkdown — legs 1 + 3 combined", () => {
  it("strips a leaked `table:` directive lead-in at the message head", () => {
    expect(
      sanitizeChatMarkdown("table:Now let me add a supplementary table.", { isMessageHead: true })
    ).toBe("Now let me add a supplementary table.");
  });

  it("does NOT strip a legitimate capitalized/spaced label", () => {
    expect(sanitizeChatMarkdown("Note: this figure is approximate.", { isMessageHead: true })).toBe(
      "Note: this figure is approximate."
    );
    expect(sanitizeChatMarkdown("Table: Q4 revenue", { isMessageHead: true })).toBe(
      "Table: Q4 revenue"
    );
  });

  it("does NOT strip a directive when not at the message head", () => {
    expect(sanitizeChatMarkdown("table:Now", { isMessageHead: false })).toBe("table:Now");
  });

  it("applies both the strip and the HTML conversion together", () => {
    const out = sanitizeChatMarkdown("table:<strong>Added</strong> the block.", {
      isMessageHead: true,
    });
    expect(out).not.toMatch(/^table:/);
    expect(out).toContain("**Added**");
  });
});
