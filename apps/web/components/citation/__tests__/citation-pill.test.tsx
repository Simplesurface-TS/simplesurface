// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { CitationPill } from "../CitationPill";

afterEach(() => {
  cleanup();
});

describe("CitationPill", () => {
  it("renders the [N] number", () => {
    render(<CitationPill n={3} confidence="high" sourceId="src-1" onSelect={() => {}} />);
    expect(screen.getByTestId("citation-pill").textContent).toBe("[3]");
  });

  it("renders as a button when onSelect is provided", () => {
    render(<CitationPill n={1} confidence="high" sourceId="src-1" onSelect={() => {}} />);
    const el = screen.getByTestId("citation-pill");
    expect(el.tagName).toBe("BUTTON");
  });

  it("renders as a span (read-only) when onSelect is omitted", () => {
    render(<CitationPill n={1} confidence="high" sourceId="src-1" />);
    const el = screen.getByTestId("citation-pill");
    expect(el.tagName).toBe("SPAN");
  });

  it("calls onSelect with the source id when clicked", () => {
    const onSelect = vi.fn();
    render(<CitationPill n={1} confidence="high" sourceId="src-42" onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId("citation-pill"));
    expect(onSelect).toHaveBeenCalledWith("src-42");
  });

  it("exposes confidence + sourceId via data attributes", () => {
    render(<CitationPill n={1} confidence="med" sourceId="src-1" onSelect={() => {}} />);
    const el = screen.getByTestId("citation-pill");
    expect(el.getAttribute("data-confidence")).toBe("med");
    expect(el.getAttribute("data-source-id")).toBe("src-1");
  });

  it("includes confidence label in aria-label for screen readers", () => {
    const cases = [
      { conf: "high" as const, label: /high confidence/ },
      { conf: "med" as const, label: /medium confidence/ },
      { conf: "low" as const, label: /low confidence/ },
      { conf: "unknown" as const, label: /confidence not stated/ },
    ];
    for (const c of cases) {
      const { unmount } = render(
        <CitationPill n={1} confidence={c.conf} sourceId="x" onSelect={() => {}} />
      );
      const el = screen.getByTestId("citation-pill");
      expect(el.getAttribute("aria-label")).toMatch(c.label);
      unmount();
    }
  });

  it("includes the title in the aria-label when provided", () => {
    render(
      <CitationPill
        n={1}
        confidence="high"
        sourceId="x"
        title="Acme 10-K FY24 page 47"
        onSelect={() => {}}
      />
    );
    const el = screen.getByTestId("citation-pill");
    expect(el.getAttribute("aria-label")).toMatch(/Acme 10-K FY24 page 47/);
  });

  it("does not call onSelect when interaction-disabled (no onSelect prop)", () => {
    // The span variant has no onClick; just verify it renders without
    // throwing and is not focusable as a button.
    render(<CitationPill n={1} confidence="high" sourceId="x" />);
    const el = screen.getByTestId("citation-pill");
    fireEvent.click(el);
    // No assertion needed; the absence of throw + the SPAN tag is the
    // contract. (Span has no onClick handler; click is a no-op.)
    expect(el.tagName).toBe("SPAN");
  });

  it("applies different visual classes per confidence tier (smoke)", () => {
    const { rerender } = render(
      <CitationPill n={1} confidence="high" sourceId="x" onSelect={() => {}} />
    );
    const high = screen.getByTestId("citation-pill").className;

    rerender(<CitationPill n={1} confidence="low" sourceId="x" onSelect={() => {}} />);
    const low = screen.getByTestId("citation-pill").className;

    expect(high).not.toBe(low);
  });
});
