// @vitest-environment jsdom

/**
 * Sprint 1 / Item A (LAUNCH-CRITICAL) — external-link containment.
 *
 * Every markdown link rendered through the shared `moeMarkdownComponents`
 * map MUST open in a new tab with `rel="noopener noreferrer"`. A same-tab
 * navigation from a Moe message or web-source body tears down the SPA (run
 * + unsaved canvas state). These tests drive the override through the real
 * ReactMarkdown pipeline so the contract is exercised end-to-end, and guard
 * against a future refactor silently dropping the `a` override.
 *
 * Hyperlinks sprint — the left-click path no longer navigates at all: every
 * http(s) link routes through `openSourceInPane` (the in-app SourcePane
 * choke point, same as citation chips), and `target="_blank"` / `rel`
 * survive purely as the modified-click / no-JS fallback. PDF interception
 * is `openSourceInPane`'s own responsibility now (see open-source.test.ts);
 * this file only needs to confirm the override calls it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { moeMarkdownComponents } from "../moe-markdown-overrides";

const openSourceInPaneMock = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: openSourceInPaneMock,
}));

afterEach(() => {
  cleanup();
  openSourceInPaneMock.mockClear();
});

function renderMarkdown(md: string) {
  return render(
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={moeMarkdownComponents}>
      {md}
    </ReactMarkdown>
  );
}

describe("moeMarkdownComponents — external link containment", () => {
  it("renders inline links with target=_blank and rel=noopener noreferrer", () => {
    renderMarkdown("See [the source](https://example.com/report) for detail.");
    const link = screen.getByRole("link", { name: "the source" }) as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("https://example.com/report");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("applies the same containment to autolinked bare URLs (remark-gfm)", () => {
    renderMarkdown("Raw url https://example.org/page here.");
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("contains links nested inside list items and blockquotes", () => {
    const md = [
      "- item with [a link](https://example.com/a)",
      "",
      "> quoted [b link](https://example.com/b)",
    ].join("\n");
    renderMarkdown(md);
    const links = screen.getAllByRole("link") as HTMLAnchorElement[];
    expect(links.length).toBe(2);
    for (const link of links) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  it("exposes an `a` override so every call site that spreads the map inherits it", () => {
    // Guards the note-block call sites, which pull `a` off this map by key.
    expect(moeMarkdownComponents.a).toBeTypeOf("function");
  });
});

describe("moeMarkdownComponents — prose links open the in-app reader (Hyperlinks sprint)", () => {
  it("a left-click on an http(s) link calls openSourceInPane and does not navigate", () => {
    renderMarkdown("See [the source](https://example.com/report) for detail.");
    const link = screen.getByRole("link", { name: "the source" }) as HTMLAnchorElement;

    const event = fireEvent.click(link);

    // jsdom's fireEvent.click returns `false` when preventDefault() was
    // called during dispatch — confirms the anchor never navigates.
    expect(event).toBe(false);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/report");
  });

  it("a .pdf link still routes through openSourceInPane (which owns PDF-viewer interception)", () => {
    renderMarkdown("See [the report](https://example.com/files/report.pdf) for detail.");
    const link = screen.getByRole("link", { name: "the report" }) as HTMLAnchorElement;

    const event = fireEvent.click(link);

    expect(event).toBe(false);
    expect(openSourceInPaneMock).toHaveBeenCalledWith("https://example.com/files/report.pdf");
  });

  it("leaves a mailto: link completely untouched", () => {
    renderMarkdown("[Email us](mailto:hello@example.com)");
    const link = screen.getByRole("link") as HTMLAnchorElement;

    const event = fireEvent.click(link);

    expect(event).toBe(true); // preventDefault() was NOT called
    expect(openSourceInPaneMock).not.toHaveBeenCalled();
  });

  it("leaves an in-page anchor link completely untouched", () => {
    renderMarkdown("[Jump to section](#section-2)");
    const link = screen.getByRole("link") as HTMLAnchorElement;

    const event = fireEvent.click(link);

    expect(event).toBe(true);
    expect(openSourceInPaneMock).not.toHaveBeenCalled();
  });

  it("leaves a relative link completely untouched", () => {
    renderMarkdown("[Docs](/docs/getting-started)");
    const link = screen.getByRole("link") as HTMLAnchorElement;

    const event = fireEvent.click(link);

    expect(event).toBe(true);
    expect(openSourceInPaneMock).not.toHaveBeenCalled();
  });

  it("opens a help page Moe names (/help/<slug>) in a new tab, never the source pane", () => {
    renderMarkdown("See [People and roles](/help/people-and-roles).");
    const link = screen.getByRole("link", { name: "People and roles" }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/help/people-and-roles");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(fireEvent.click(link)).toBe(true);
    expect(openSourceInPaneMock).not.toHaveBeenCalled();
  });

  it("does not intercept a middle-click / ctrl-click — falls through to the target=_blank fallback", () => {
    renderMarkdown("[the source](https://example.com/report)");
    const link = screen.getByRole("link") as HTMLAnchorElement;

    const ctrlClick = fireEvent.click(link, { button: 0, ctrlKey: true });
    expect(ctrlClick).toBe(true);

    const middleClick = fireEvent.click(link, { button: 1 });
    expect(middleClick).toBe(true);

    expect(openSourceInPaneMock).not.toHaveBeenCalled();
    // Still safe regardless — target/rel are unaffected by click handling.
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("still renders target=_blank + rel=noopener noreferrer on an intercepted link (no-JS / fallback attributes)", () => {
    renderMarkdown("[the source](https://example.com/report)");
    const link = screen.getByRole("link") as HTMLAnchorElement;
    fireEvent.click(link);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
