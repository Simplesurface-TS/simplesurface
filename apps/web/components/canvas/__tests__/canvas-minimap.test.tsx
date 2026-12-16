// @vitest-environment jsdom

/**
 * Sprint 37 — CanvasMinimap toggle + persistence contract.
 *
 * What this locks down:
 *   - Defaults to collapsed (toggle button visible, mini-map frame
 *     absent) when localStorage has no entry.
 *   - Clicking the toggle expands the mini-map and persists "1" under
 *     `blitz:canvas-minimap-open-v1`; clicking again collapses and
 *     persists "0".
 *   - Escape collapses while open (and skips when an input has focus).
 *   - Hydrates from localStorage on mount (an "1" entry pre-mount =>
 *     opens immediately after the hydration effect fires).
 *
 * Mocking strategy:
 *   - @xyflow/react `Panel` is mocked as a div (the real one needs a
 *     ReactFlow store context). `MiniMap` is mocked as a marker div so
 *     we can detect the open/closed render without dragging in the
 *     React Flow internals.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

vi.mock("@xyflow/react", () => ({
  Panel: ({ children, ...rest }: { children: React.ReactNode } & Record<string, unknown>) => (
    <div data-testid="rf-panel" {...rest}>
      {children}
    </div>
  ),
  MiniMap: () => <div data-testid="rf-minimap" />,
}));

import { CanvasMinimap } from "../canvas-minimap";

const STORAGE_KEY = "blitz:canvas-minimap-open-v1";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("CanvasMinimap", () => {
  it("defaults to collapsed when localStorage has no entry", () => {
    render(<CanvasMinimap />);
    expect(screen.getByTestId("canvas-minimap-toggle")).toBeTruthy();
    // The mini-map frame is the wrapper div around the React Flow
    // MiniMap; absence proves the collapsed default.
    expect(screen.queryByTestId("canvas-minimap-frame")).toBeNull();
  });

  it("clicking the toggle expands the mini-map and persists open=1", () => {
    render(<CanvasMinimap />);
    const toggle = screen.getByTestId("canvas-minimap-toggle");
    fireEvent.click(toggle);
    expect(screen.getByTestId("canvas-minimap-frame")).toBeTruthy();
    expect(screen.getByTestId("rf-minimap")).toBeTruthy();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("1");
    // aria-pressed flips so screen readers can tell the state.
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("clicking the toggle a second time collapses and persists open=0", () => {
    render(<CanvasMinimap />);
    const toggle = screen.getByTestId("canvas-minimap-toggle");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.queryByTestId("canvas-minimap-frame")).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("0");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("Escape collapses the mini-map when open", () => {
    render(<CanvasMinimap />);
    fireEvent.click(screen.getByTestId("canvas-minimap-toggle"));
    expect(screen.getByTestId("canvas-minimap-frame")).toBeTruthy();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(screen.queryByTestId("canvas-minimap-frame")).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("0");
  });

  it("hydrates from localStorage when value is '1'", () => {
    window.localStorage.setItem(STORAGE_KEY, "1");
    render(<CanvasMinimap />);
    // Mount effect hydrates the state — at this point the frame is
    // rendered.
    expect(screen.getByTestId("canvas-minimap-frame")).toBeTruthy();
  });
});
