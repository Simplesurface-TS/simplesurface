// @vitest-environment jsdom

/**
 * Sprint 29.C.4 — MarkdownCode renderer tests.
 *
 * Drives the wrapper component through the real ReactMarkdown +
 * remark-gfm pipeline so a regression in either layer (override-prop
 * wiring, fenced-block parsing, language-class extraction, copy
 * extraction) lands as a red test rather than a UI surprise.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";
import type { ReactElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownCode, extractLanguage } from "../MarkdownCode";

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
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Render a Moe-style fenced code block through the real GFM pipeline. */
function renderMarkdown(md: string) {
  return render(
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{ pre: ({ children }) => <MarkdownCode>{children}</MarkdownCode> }}
    >
      {md}
    </ReactMarkdown>
  );
}

const PYTHON_FENCE = ["```python", "print('hello world')", "x = 1 + 2", "```"].join("\n");
const NO_LANG_FENCE = ["```", "plain text body", "second line", "```"].join("\n");

describe("MarkdownCode — rendering", () => {
  it("renders a fenced python block with the language label", () => {
    renderMarkdown(PYTHON_FENCE);
    const pre = screen.getByTestId("markdown-code");
    expect(pre.tagName).toBe("PRE");
    expect(pre.textContent).toContain("print('hello world')");
    expect(pre.textContent).toContain("x = 1 + 2");
    const lang = screen.getByTestId("markdown-code-lang");
    expect(lang.textContent).toBe("python");
  });

  it("renders a fence without an info string with no language label", () => {
    renderMarkdown(NO_LANG_FENCE);
    expect(screen.getByTestId("markdown-code")).toBeTruthy();
    expect(screen.queryByTestId("markdown-code-lang")).toBeNull();
  });

  it("hides the Copy button by default and reveals on group hover (CSS class assertion)", () => {
    renderMarkdown(PYTHON_FENCE);
    const btn = screen.getByTestId("markdown-code-copy");
    expect(btn.className).toContain("opacity-0");
    expect(btn.className).toContain("group-hover:opacity-100");
  });

  it("applies overflow-x-auto on the <pre> so long lines scroll horizontally", () => {
    renderMarkdown(PYTHON_FENCE);
    const pre = screen.getByTestId("markdown-code");
    expect(pre.className).toContain("overflow-x-auto");
    expect(pre.className).toContain("font-mono");
  });
});

describe("MarkdownCode — copy raw code", () => {
  it("copies the raw code text (not the markdown source) on click", async () => {
    renderMarkdown(PYTHON_FENCE);
    const btn = screen.getByTestId("markdown-code-copy");
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]![0] as string;
    // The content should be the rendered code text — no fence
    // backticks, no `python` info string. The trailing newline is
    // emitted by the markdown parser on the final line of the block.
    expect(copied).toContain("print('hello world')");
    expect(copied).toContain("x = 1 + 2");
    expect(copied).not.toContain("```");
    expect(copied).not.toContain("python\n");
  });

  it("shows the Copied badge after a click and reverts after ~1.5s", async () => {
    vi.useFakeTimers();
    renderMarkdown(PYTHON_FENCE);
    const btn = screen.getByTestId("markdown-code-copy");
    await act(async () => {
      fireEvent.click(btn);
      await Promise.resolve();
    });
    expect(screen.getByTestId("markdown-code-copied")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByTestId("markdown-code-copied")).toBeNull();
  });
});

describe("extractLanguage — pure helper", () => {
  it("returns the language id from a `language-foo` className", () => {
    const child = { props: { className: "language-typescript hljs" } } as unknown as ReactElement;
    expect(extractLanguage(child)).toBe("typescript");
  });

  it("returns undefined when the child has no language class", () => {
    const child = { props: { className: "hljs" } } as unknown as ReactElement;
    expect(extractLanguage(child)).toBeUndefined();
  });

  it("returns undefined for a non-element child (defensive against malformed AST)", () => {
    expect(extractLanguage("plain text")).toBeUndefined();
    expect(extractLanguage(null)).toBeUndefined();
    expect(extractLanguage(undefined)).toBeUndefined();
  });
});
