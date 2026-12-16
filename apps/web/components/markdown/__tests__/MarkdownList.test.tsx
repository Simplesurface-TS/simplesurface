// @vitest-environment jsdom

/**
 * Sprint 29.C.4 — MarkdownList renderer tests.
 *
 * Drives both the ordered and unordered branches through the real
 * ReactMarkdown pipeline so a regression in either the override-prop
 * wiring or the disc/decimal class assertion lands as a red test.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownList } from "../MarkdownList";
import { moeMarkdownComponents } from "../moe-markdown-overrides";

afterEach(() => {
  cleanup();
});

/** Render a Moe-style markdown list through the real GFM pipeline. */
function renderMarkdown(md: string) {
  return render(
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        ul: ({ children }) => <MarkdownList ordered={false}>{children}</MarkdownList>,
        ol: ({ children }) => <MarkdownList ordered={true}>{children}</MarkdownList>,
      }}
    >
      {md}
    </ReactMarkdown>
  );
}

describe("MarkdownList — rendering", () => {
  it("renders an unordered list with list-disc and the data-ordered=false flag", () => {
    renderMarkdown(["- alpha", "- beta", "- gamma"].join("\n"));
    const list = screen.getByTestId("markdown-list");
    expect(list.tagName).toBe("UL");
    expect(list.dataset.ordered).toBe("false");
    expect(list.className).toContain("list-disc");
    expect(list.querySelectorAll("li").length).toBe(3);
    expect(list.textContent).toContain("alpha");
    expect(list.textContent).toContain("gamma");
  });

  it("renders an ordered list with list-decimal and the data-ordered=true flag", () => {
    renderMarkdown(["1. first", "2. second", "3. third"].join("\n"));
    const list = screen.getByTestId("markdown-list");
    expect(list.tagName).toBe("OL");
    expect(list.dataset.ordered).toBe("true");
    expect(list.className).toContain("list-decimal");
    expect(list.querySelectorAll("li").length).toBe(3);
  });

  it("handles a nested list inside an <li> (nested ul renders with its own list-disc)", () => {
    const md = ["- outer one", "  - nested-a", "  - nested-b", "- outer two"].join("\n");
    renderMarkdown(md);
    const lists = screen.getAllByTestId("markdown-list");
    // Outer ul + one nested ul = 2 markdown-list nodes.
    expect(lists.length).toBe(2);
    expect(lists[0]!.tagName).toBe("UL");
    expect(lists[1]!.tagName).toBe("UL");
    // The nested list should sit inside the first <li> of the outer.
    const outer = lists[0]!;
    const firstLi = outer.querySelector(":scope > li");
    expect(firstLi?.querySelector("ul")).toBeTruthy();
    expect(firstLi?.textContent).toContain("nested-a");
  });

  it("renders mixed text + list (paragraph followed by list) without collapsing", () => {
    const md = ["Here are the metrics:", "", "- CAGR: 12.5%", "- TAM: $4.2B"].join("\n");
    renderMarkdown(md);
    expect(screen.getByText(/Here are the metrics:/)).toBeTruthy();
    const list = screen.getByTestId("markdown-list");
    expect(list.querySelectorAll("li").length).toBe(2);
  });

  it("applies marker:text-ink-medium for muted bullet/number color", () => {
    renderMarkdown(["- a", "- b"].join("\n"));
    const list = screen.getByTestId("markdown-list");
    expect(list.className).toContain("marker:text-ink-medium");
    expect(list.className).toContain("pl-6");
  });
});

describe("MarkdownList — numbering across a break", () => {
  it("keeps the numbers when a paragraph splits a numbered list (25 Nov: every point read 1.)", () => {
    render(
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={moeMarkdownComponents}>
        {[
          "1. **The thesis** first",
          "",
          "A paragraph between.",
          "",
          "2. **The mechanism** second",
          "",
          "Another.",
          "",
          "3. third",
        ].join("\n")}
      </ReactMarkdown>
    );
    const lists = screen.getAllByTestId("markdown-list");
    expect(lists).toHaveLength(3);
    expect(lists[0].getAttribute("start")).toBeNull();
    expect(lists[1].getAttribute("start")).toBe("2");
    expect(lists[2].getAttribute("start")).toBe("3");
  });
});
