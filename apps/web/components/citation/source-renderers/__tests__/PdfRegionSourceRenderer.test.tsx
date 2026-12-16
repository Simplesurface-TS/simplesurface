// @vitest-environment jsdom

/**
 * PdfRegionSourceRenderer — Sprint 16 base + Sources Phase 1.6 tests.
 *
 * Phase 1.6 auto-fires onJumpToRegion on mount so PDF sources route
 * straight into the existing DocPanel PdfViewer rather than into a
 * stub preview inside the SourcePane. These tests pin:
 *   - onJumpToRegion called exactly once on first render with
 *     (documentId, page, bbox) from the reference shape
 *   - Re-render with the same source does NOT re-fire (the
 *     useRef guard)
 *   - No-callback mount renders the "no viewer available" copy
 *   - Malformed reference short-circuits to the error stub
 *   - The "Re-open in PDF" button calls the callback again
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PdfRegionSourceRenderer } from "../PdfRegionSourceRenderer";
import type { SourceData } from "../../hooks/useSourceById";

afterEach(() => {
  cleanup();
});

function mkPdfSource(overrides: Partial<SourceData> = {}): SourceData {
  return {
    id: "src-1",
    workspace_id: "ws-1",
    type: "pdf_region",
    reference: { documentId: "doc-42", page: 7, bbox: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } },
    title: "Q1 earnings PDF",
    content_hash: null,
    retrieved_at: "2026-05-13T10:00:00.000Z",
    created_at: "2026-05-13T10:00:00.000Z",
    saved_at: null,
    body_text: null,
    body_text_fetched_at: null,
    ...overrides,
  };
}

describe("<PdfRegionSourceRenderer>", () => {
  it("auto-fires onJumpToRegion on mount with (documentId, page, bbox)", () => {
    const onJump = vi.fn();
    render(<PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith("doc-42", 7, { x: 0.1, y: 0.2, w: 0.5, h: 0.3 });
  });

  it("does NOT re-fire onJumpToRegion on re-render of the same source", () => {
    const onJump = vi.fn();
    const { rerender } = render(
      <PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />
    );
    rerender(<PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />);
    expect(onJump).toHaveBeenCalledTimes(1);
  });

  it("renders the handoff caption while the parent transitions", () => {
    const onJump = vi.fn();
    render(<PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />);
    expect(screen.getByTestId("source-renderer-pdf-region-handoff").textContent).toContain(
      "Opening in PDF panel"
    );
  });

  it("renders the manual Re-open button when a callback is wired", () => {
    const onJump = vi.fn();
    render(<PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />);
    const reopen = screen.getByTestId("source-jump-to-region");
    fireEvent.click(reopen);
    // First call: the auto-fire on mount. Second call: manual click.
    expect(onJump).toHaveBeenCalledTimes(2);
  });

  it("does NOT fire onJumpToRegion when no callback is wired (read-only mode)", () => {
    // Mount without a callback. The renderer should surface the
    // "no viewer available" copy and not throw.
    const { container } = render(<PdfRegionSourceRenderer source={mkPdfSource()} />);
    expect(container.textContent).toContain("No PDF viewer available");
    expect(screen.queryByTestId("source-jump-to-region")).toBeNull();
  });

  it("renders the malformed-reference stub when reference is bad", () => {
    const bad = mkPdfSource({ reference: { documentId: 7, page: "x" } as unknown as object });
    const onJump = vi.fn();
    render(<PdfRegionSourceRenderer source={bad} onJumpToRegion={onJump} />);
    expect(screen.getByTestId("source-renderer-pdf-region").textContent).toBe(
      "Malformed PDF region reference."
    );
    expect(onJump).not.toHaveBeenCalled();
  });

  it("renders the title and page label", () => {
    const onJump = vi.fn();
    render(<PdfRegionSourceRenderer source={mkPdfSource()} onJumpToRegion={onJump} />);
    expect(screen.getByText("Q1 earnings PDF")).toBeTruthy();
    expect(screen.getByText(/Page 7/)).toBeTruthy();
  });
});
