// @vitest-environment jsdom

/**
 * C4 — the small source marker on a table figure: click it and the quote the figure stands on opens beside it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CitationCellData } from "@simplesurface/shared";

const openSourceInPane = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/components/citation/open-source", () => ({
  openSourceInPane: (...args: unknown[]) => openSourceInPane(...args),
}));

import { CellSourceMarker } from "../cell-source-marker";

afterEach(() => {
  cleanup();
  openSourceInPane.mockClear();
});

const cited = (over: Partial<CitationCellData> = {}): CitationCellData => ({
  sourceId: "src-1",
  sourceUrl: "https://www.zepto.com/annual-report",
  sourceTitle: "Zepto annual report",
  rank: 2,
  excerpt: "## Results\n\nZepto **GOV** reached $3.5 billion in FY25.",
  ...over,
});

describe("<CellSourceMarker>", () => {
  it("shows a small marker and no card until it is clicked", () => {
    render(<CellSourceMarker citation={cited()} />);
    expect(screen.getByTestId("cell-source-marker").textContent).toBe("2");
    expect(screen.queryByTestId("cell-source-card")).toBeNull();
  });

  it("opens the quote in plain words, and where it comes from", () => {
    render(<CellSourceMarker citation={cited()} />);
    fireEvent.click(screen.getByTestId("cell-source-marker"));
    const quote = screen.getByTestId("cell-source-quote").textContent ?? "";
    expect(quote).toContain("Zepto GOV reached $3.5 billion in FY25.");
    expect(quote).not.toContain("##");
    expect(quote).not.toContain("**");
    expect(screen.getByTestId("cell-source-card").textContent).toContain(
      "zepto.com · Zepto annual report"
    );
  });

  it("closes on a second click, Escape, or a click elsewhere", () => {
    render(<CellSourceMarker citation={cited()} />);
    const marker = screen.getByTestId("cell-source-marker");
    fireEvent.click(marker);
    fireEvent.click(marker);
    expect(screen.queryByTestId("cell-source-card")).toBeNull();
    fireEvent.click(marker);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("cell-source-card")).toBeNull();
    fireEvent.click(marker);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("cell-source-card")).toBeNull();
  });

  it("opens the source with the quote marked, then closes", () => {
    render(<CellSourceMarker citation={cited()} />);
    fireEvent.click(screen.getByTestId("cell-source-marker"));
    fireEvent.click(screen.getByTestId("cell-source-open"));
    expect(openSourceInPane).toHaveBeenCalledWith("https://www.zepto.com/annual-report", {
      excerpt: cited().excerpt,
    });
    expect(screen.queryByTestId("cell-source-card")).toBeNull();
  });

  it("says plainly when no quote was saved, and still opens the source", () => {
    render(<CellSourceMarker citation={cited({ excerpt: undefined })} />);
    fireEvent.click(screen.getByTestId("cell-source-marker"));
    expect(screen.getByTestId("cell-source-quote").textContent).toBe(
      "No quote was saved with this source."
    );
    fireEvent.click(screen.getByTestId("cell-source-open"));
    expect(openSourceInPane).toHaveBeenCalledWith("https://www.zepto.com/annual-report", {});
  });
});
