// @vitest-environment jsdom

/**
 * Sprint 29.C.3 — MarkdownTable renderer tests.
 *
 * Drives the wrapper component directly and (more importantly) the
 * end-to-end ReactMarkdown → MarkdownTable path via remark-gfm so a
 * regression in either layer (override-prop wiring, gfm pipeline,
 * TSV extraction) lands as a red test rather than a UI surprise.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownTable, tableToHtml, tableToTsv } from "../MarkdownTable";

// Sonner's `toast` calls outside a Toaster are no-ops, but the import
// chain still needs to load without exploding under jsdom.
vi.mock("@simplesurface/ui", () => ({
  toast: vi.fn(),
}));

const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);

beforeEach(() => {
  writeText.mockClear();
  vi.stubGlobal("navigator", {
    ...globalThis.navigator,
    clipboard: { writeText },
  });
  // Use real timers by default; specific tests opt into fake timers
  // for the "Copied" badge revert assertion.
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Render a Moe-style markdown table through the real GFM pipeline so
 *  the override wiring is exercised end-to-end. */
function renderMarkdown(md: string) {
  return render(
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{ table: ({ children }) => <MarkdownTable>{children}</MarkdownTable> }}
    >
      {md}
    </ReactMarkdown>
  );
}

const SIMPLE_TABLE = [
  "| Metric | Value |",
  "| --- | --- |",
  "| CAGR | 12.5% |",
  "| Market size | $4.2B |",
].join("\n");

describe("MarkdownTable — rendering", () => {
  it("renders a 2-column 3-row table from GFM markdown with proper structure", () => {
    renderMarkdown(SIMPLE_TABLE);
    const table = screen.getByTestId("markdown-table");
    expect(table.tagName).toBe("TABLE");
    // 1 header + 2 body rows = 3 <tr>.
    expect(table.querySelectorAll("tr").length).toBe(3);
    expect(table.querySelectorAll("th").length).toBe(2);
    expect(table.querySelectorAll("tbody td").length).toBe(4);
    expect(table.textContent).toContain("Metric");
    expect(table.textContent).toContain("CAGR");
    expect(table.textContent).toContain("$4.2B");
  });

  it("keeps the Copy button on screen at rest and lifts it on hover or focus (CSS class assertion)", () => {
    renderMarkdown(SIMPLE_TABLE);
    const btn = screen.getByTestId("markdown-table-copy");
    // Pasting a table into a spreadsheet is a frequent action, so this control is no longer hidden until
    // hover — it sits at a quiet opacity and comes to full strength on hover or keyboard focus. jsdom does
    // not compute hover state, so the contract is asserted on the className string.
    expect(btn.className).toContain("opacity-60");
    expect(btn.className).not.toContain("opacity-0 ");
    expect(btn.className).toContain("group-hover:opacity-100");
    expect(btn.className).toContain("focus-visible:opacity-100");
  });

  it("puts the Copy button in its own row above the table, never over a column heading", () => {
    // 20 Nov: laid over the table's top right corner, it covered the last heading ("Source" on a research table).
    renderMarkdown(SIMPLE_TABLE);
    const btn = screen.getByTestId("markdown-table-copy");
    const box = screen.getByTestId("markdown-table-scroll");
    const tools = screen.getByTestId("markdown-table-tools");
    // In the flow, in a row of its own that comes before the table's box: no width can put it on the table.
    expect(btn.className).not.toMatch(/\babsolute\b/);
    expect(tools.contains(btn)).toBe(true);
    expect(box.contains(btn)).toBe(false);
    expect(tools.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The table's box is the one that scrolls sideways; the button stays where it is.
    expect(box.className).toContain("overflow-x-auto");
    expect(box.contains(screen.getByTestId("markdown-table"))).toBe(true);
  });

  it("names the Copy button in plain words for both the tooltip and screen readers", () => {
    renderMarkdown(SIMPLE_TABLE);
    const btn = screen.getByTestId("markdown-table-copy");
    expect(btn.getAttribute("aria-label")).toBe("Copy table");
    expect(btn.getAttribute("title")).toBe("Copy table");
  });
});

describe("MarkdownTable — copy as TSV", () => {
  it("copies the table to clipboard as TSV on click", async () => {
    renderMarkdown(SIMPLE_TABLE);
    const btn = screen.getByTestId("markdown-table-copy");
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("Metric\tValue\nCAGR\t12.5%\nMarket size\t$4.2B");
  });

  it("preserves em-dashes, mixed numeric/text content, and trims whitespace", async () => {
    const md = [
      "| Source | CAGR | Notes |",
      "| --- | --- | --- |",
      "| BCG  | ~8.5% | range — 2024–2029 |",
      "| McKinsey | 16.2% | post-2026 surge |",
    ].join("\n");
    renderMarkdown(md);
    await act(async () => {
      fireEvent.click(screen.getByTestId("markdown-table-copy"));
    });
    const tsv = writeText.mock.calls[0]![0] as string;
    const lines = tsv.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("Source\tCAGR\tNotes");
    expect(lines[1]).toBe("BCG\t~8.5%\trange — 2024–2029");
    expect(lines[2]).toBe("McKinsey\t16.2%\tpost-2026 surge");
  });

  it("shows the Copied badge after a click and reverts after ~1.5s", async () => {
    vi.useFakeTimers();
    renderMarkdown(SIMPLE_TABLE);
    const btn = screen.getByTestId("markdown-table-copy");
    await act(async () => {
      fireEvent.click(btn);
      // Resolve the awaited writeText microtask before assertions.
      await Promise.resolve();
    });
    expect(screen.getByTestId("markdown-table-copied")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByTestId("markdown-table-copied")).toBeNull();
  });
});

describe("MarkdownTable — copy as a real table", () => {
  /** A minimal ClipboardItem stand-in (jsdom has none) that keeps the blobs it was given. */
  class FakeClipboardItem {
    constructor(readonly items: Record<string, Blob>) {}
    get types() {
      return Object.keys(this.items);
    }
    async getType(type: string) {
      return this.items[type]!;
    }
  }

  it("writes text/html (a bordered <table>) and the TSV as text/plain in one clipboard item", async () => {
    const write = vi.fn<(items: FakeClipboardItem[]) => Promise<void>>(async () => undefined);
    vi.stubGlobal("navigator", { ...globalThis.navigator, clipboard: { writeText, write } });
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);

    renderMarkdown(SIMPLE_TABLE);
    await act(async () => {
      fireEvent.click(screen.getByTestId("markdown-table-copy"));
    });

    expect(write).toHaveBeenCalledTimes(1);
    expect(writeText).not.toHaveBeenCalled();
    const item = write.mock.calls[0]![0][0]!;
    expect([...item.types].sort()).toEqual(["text/html", "text/plain"]);
    expect(await (await item.getType("text/plain")).text()).toBe(
      "Metric\tValue\nCAGR\t12.5%\nMarket size\t$4.2B"
    );
    const html = await (await item.getType("text/html")).text();
    expect(html).toContain('<table border="1"');
    expect(html).toContain("<th>Metric</th><th>Value</th>");
    expect(html).toContain("<td>Market size</td><td>$4.2B</td>");
    // Clean markup only — no app classes, no copy button.
    expect(html).not.toContain("class=");
    expect(html).not.toContain("button");
  });
});

describe("tableToHtml — pure helper", () => {
  it("emits th/td per cell, escapes text, and collapses embedded whitespace", () => {
    const table = document.createElement("table");
    table.innerHTML =
      "<thead><tr><th>A &amp; B</th><th>C</th></tr></thead>" +
      "<tbody><tr><td>&lt;x&gt;</td><td>l1\nl2</td></tr></tbody>";
    const html = tableToHtml(table);
    expect(html).toContain("<tr><th>A &amp; B</th><th>C</th></tr>");
    expect(html).toContain("<tr><td>&lt;x&gt;</td><td>l1 l2</td></tr>");
  });
});

describe("tableToTsv — pure helper", () => {
  it("collapses embedded tabs/newlines inside cells to single spaces", () => {
    const table = document.createElement("table");
    table.innerHTML =
      "<thead><tr><th>A</th><th>B</th></tr></thead>" +
      "<tbody><tr><td>foo\tbar</td><td>line1\nline2</td></tr></tbody>";
    expect(tableToTsv(table)).toBe("A\tB\nfoo bar\tline1 line2");
  });

  it("emits exactly one row per <tr> regardless of thead/tbody nesting", () => {
    const table = document.createElement("table");
    table.innerHTML =
      "<thead><tr><th>h1</th></tr></thead>" +
      "<tbody><tr><td>a</td></tr><tr><td>b</td></tr><tr><td>c</td></tr></tbody>";
    expect(tableToTsv(table)).toBe("h1\na\nb\nc");
  });
});
