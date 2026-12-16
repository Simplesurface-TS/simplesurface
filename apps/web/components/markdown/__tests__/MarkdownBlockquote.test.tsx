// @vitest-environment jsdom

/**
 * Sprint 29.C.4 — MarkdownBlockquote renderer tests.
 *
 * Drives the wrapper through the real ReactMarkdown pipeline so the
 * override wiring + the editorial-italic styling contract are both
 * exercised end-to-end.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownBlockquote } from "../MarkdownBlockquote";

afterEach(() => {
  cleanup();
});

function renderMarkdown(md: string) {
  return render(
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        blockquote: ({ children }) => <MarkdownBlockquote>{children}</MarkdownBlockquote>,
      }}
    >
      {md}
    </ReactMarkdown>
  );
}

describe("MarkdownBlockquote — rendering", () => {
  it("renders a single-line blockquote with the left border + italic font classes", () => {
    renderMarkdown("> This is a quoted aside.");
    const bq = screen.getByTestId("markdown-blockquote");
    expect(bq.tagName).toBe("BLOCKQUOTE");
    expect(bq.textContent).toContain("This is a quoted aside.");
    // The 3px left rule + paper-sand border-block-border + 16px pad.
    expect(bq.className).toContain("border-l-[3px]");
    expect(bq.className).toContain("border-block-border");
    expect(bq.className).toContain("pl-4");
    // Newsreader Italic + muted ink.
    expect(bq.className).toContain("font-italic");
    expect(bq.className).toContain("italic");
    expect(bq.className).toContain("text-ink-medium");
  });

  it("preserves multi-line structure inside a multi-paragraph blockquote", () => {
    const md = ["> First paragraph of the quote.", ">", "> Second paragraph follows."].join("\n");
    renderMarkdown(md);
    const bq = screen.getByTestId("markdown-blockquote");
    const paragraphs = bq.querySelectorAll("p");
    expect(paragraphs.length).toBe(2);
    expect(paragraphs[0]!.textContent).toContain("First paragraph");
    expect(paragraphs[1]!.textContent).toContain("Second paragraph");
  });

  it("collapses paragraph margins inside the blockquote so multi-line quotes read as one block", () => {
    renderMarkdown("> Text with no extra spacing inside.");
    const bq = screen.getByTestId("markdown-blockquote");
    // Tailwind arbitrary-variant selectors target the inner <p>; we
    // assert on the parent className since computed-style isn't
    // jsdom-reliable. The selector strings ensure the contract.
    expect(bq.className).toContain("[&_p]:my-1");
    expect(bq.className).toContain("[&_p:first-child]:mt-0");
    expect(bq.className).toContain("[&_p:last-child]:mb-0");
  });

  it("renders inside a larger markdown body without disturbing surrounding paragraphs", () => {
    const md = ["Intro line.", "", "> Quoted aside.", "", "Outro line."].join("\n");
    renderMarkdown(md);
    expect(screen.getByText(/Intro line/)).toBeTruthy();
    expect(screen.getByTestId("markdown-blockquote").textContent).toContain("Quoted aside.");
    expect(screen.getByText(/Outro line/)).toBeTruthy();
  });
});
