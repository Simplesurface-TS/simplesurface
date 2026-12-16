// @vitest-environment jsdom

/**
 * Sprint 38A — extracted `<CitationPill>` tests.
 *
 * The pill was lifted from `nodes/table-block-node.tsx:58-78`. Tests
 * pin the load-bearing stabilizations vs. the original:
 *   - `min-height: 16px` reserved
 *   - `align-items: baseline` so toggling pill presence/absence on a
 *     row doesn't shift the row's text baseline
 * plus the visual contract that existing `data-testid` selectors
 * continue to bind.
 *
 * Sources Phase 1 (2026-05-20):
 *   The pill flipped from `<a target="_blank" href={sourceUrl}>` to a
 *   `<button onClick={setActiveSourceId(citation.sourceId)}>`. The
 *   target-blank tests retire; new tests cover the click behavior +
 *   the workspace-store dispatch.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CitationCellData } from "@simplesurface/shared";
import { CitationPill } from "../citation-pill";
import { useWorkspaceStore } from "@/lib/workspace-store";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  // Reset the slice between tests so a stale activeSourceId from a
  // prior case doesn't leak into the next assertion.
  useWorkspaceStore.setState({ activeSourceId: null });
});

const fakeCitation = (overrides: Partial<CitationCellData> = {}): CitationCellData => ({
  sourceId: "src-1",
  sourceUrl: "https://example.com/report.pdf",
  sourceTitle: "Example report",
  rank: 1,
  ...overrides,
});

describe("<CitationPill>", () => {
  it("renders the rank in [N] form", () => {
    render(<CitationPill citation={fakeCitation({ rank: 1 })} />);
    expect(screen.getByTestId("result-citation-pill").textContent).toBe("[1]");
  });

  it("renders multi-digit ranks unchanged", () => {
    render(<CitationPill citation={fakeCitation({ rank: 12 })} />);
    expect(screen.getByTestId("result-citation-pill").textContent).toBe("[12]");
  });

  it("clicking the pill sets useWorkspaceStore.activeSourceId to citation.sourceId", () => {
    render(<CitationPill citation={fakeCitation({ sourceId: "src-42" })} />);
    fireEvent.click(screen.getByTestId("result-citation-pill"));
    expect(useWorkspaceStore.getState().activeSourceId).toBe("src-42");
  });

  it("re-clicking with a different source id updates the active id", () => {
    const { rerender } = render(<CitationPill citation={fakeCitation({ sourceId: "src-a" })} />);
    fireEvent.click(screen.getByTestId("result-citation-pill"));
    expect(useWorkspaceStore.getState().activeSourceId).toBe("src-a");
    rerender(<CitationPill citation={fakeCitation({ sourceId: "src-b" })} />);
    fireEvent.click(screen.getByTestId("result-citation-pill"));
    expect(useWorkspaceStore.getState().activeSourceId).toBe("src-b");
  });

  it("renders as a button (not an anchor) so clicks stay in-app", () => {
    render(<CitationPill citation={fakeCitation()} />);
    const pill = screen.getByTestId("result-citation-pill") as HTMLElement;
    expect(pill.tagName).toBe("BUTTON");
    expect(pill.getAttribute("type")).toBe("button");
  });

  it("carries the source id as a data attribute for browser-side test selectors", () => {
    render(<CitationPill citation={fakeCitation({ sourceId: "src-42" })} />);
    expect(screen.getByTestId("result-citation-pill").getAttribute("data-source-id")).toBe(
      "src-42"
    );
  });

  it("keeps the source URL as a data attribute so browser-side flows can read it", () => {
    render(<CitationPill citation={fakeCitation({ sourceUrl: "https://example.com/x" })} />);
    expect(screen.getByTestId("result-citation-pill").getAttribute("data-source-url")).toBe(
      "https://example.com/x"
    );
  });

  it("uses the source title plus URL as the hovercard tooltip", () => {
    render(
      <CitationPill
        citation={fakeCitation({ sourceTitle: "Q4 2025 deck", sourceUrl: "https://example.com/x" })}
      />
    );
    const title = screen.getByTestId("result-citation-pill").getAttribute("title") ?? "";
    expect(title).toContain("Q4 2025 deck");
    expect(title).toContain("https://example.com/x");
  });

  it("exposes a descriptive aria-label so screen readers announce the source", () => {
    render(<CitationPill citation={fakeCitation({ rank: 3, sourceTitle: "Q4 2025 deck" })} />);
    const aria = screen.getByTestId("result-citation-pill").getAttribute("aria-label") ?? "";
    expect(aria).toMatch(/\[3\]/);
    expect(aria).toContain("Q4 2025 deck");
  });

  it("applies min-height: 16 so the pill reserves a stable vertical slot", () => {
    render(<CitationPill citation={fakeCitation()} />);
    const pill = screen.getByTestId("result-citation-pill") as HTMLElement;
    expect(pill.style.minHeight).toBe("16px");
  });

  it("aligns items to the baseline so toggling presence does not shift the row baseline", () => {
    render(<CitationPill citation={fakeCitation()} />);
    const pill = screen.getByTestId("result-citation-pill") as HTMLElement;
    expect(pill.style.alignItems).toBe("baseline");
  });

  it("applies JetBrains Mono at 10px to keep the original visual contract", () => {
    render(<CitationPill citation={fakeCitation()} />);
    const pill = screen.getByTestId("result-citation-pill") as HTMLElement;
    expect(pill.style.fontFamily).toContain("JetBrains Mono");
    expect(pill.style.fontSize).toBe("10px");
  });

  it("merges a custom className after the standard pill classes", () => {
    render(<CitationPill citation={fakeCitation()} className="ml-2" />);
    const pill = screen.getByTestId("result-citation-pill");
    expect(pill.className).toContain("inline-flex");
    expect(pill.className).toContain("ml-2");
  });

  it("does not break baseline stability when rank is zero (defensive — should still mount)", () => {
    render(<CitationPill citation={fakeCitation({ rank: 0 })} />);
    const pill = screen.getByTestId("result-citation-pill") as HTMLElement;
    expect(pill.textContent).toBe("[0]");
    expect(pill.style.minHeight).toBe("16px");
  });

  describe("Redesign PR-10 — Found/Derived/Assumed provenance marker", () => {
    it("a plain (Found) cite shows no marker; data-provenance defaults to found", () => {
      render(<CitationPill citation={fakeCitation()} />);
      const pill = screen.getByTestId("result-citation-pill");
      expect(pill.getAttribute("data-provenance")).toBe("found");
      expect(screen.queryByTestId("citation-provenance-marker")).toBeNull();
    });

    it("a Derived cite shows ƒ with the formula on hover", () => {
      render(
        <CitationPill citation={fakeCitation({ provenance: "derived", formula: "tam * pen" })} />
      );
      const marker = screen.getByTestId("citation-provenance-marker");
      expect(marker.textContent).toBe("ƒ");
      expect(marker.getAttribute("title")).toContain("tam * pen");
      expect(screen.getByTestId("result-citation-pill").getAttribute("data-provenance")).toBe(
        "derived"
      );
    });

    it("an Assumed cite shows ≈ with the assumption note", () => {
      render(
        <CitationPill
          citation={fakeCitation({ provenance: "assumed", assumptionNote: "8% penetration" })}
        />
      );
      const marker = screen.getByTestId("citation-provenance-marker");
      expect(marker.textContent).toBe("≈");
      expect(marker.getAttribute("title")).toContain("8% penetration");
    });
  });
});
