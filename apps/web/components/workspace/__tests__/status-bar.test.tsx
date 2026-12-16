// @vitest-environment jsdom

/**
 * Sprint 36B → Sprint 41 — StatusBar.
 *
 * Sprint 36B Cleanup 2 had relocated the workspace-name + rename
 * affordance from the global header into the StatusBar's left side.
 * Sprint 41 lifted that slot again — into the sidebar's top row
 * (SidebarWorkspaceTitle) — so identity sits with workspace
 * navigation. The StatusBar is back to just save status + block count
 * + the keyboard-shortcut crumbs at the right edge.
 *
 * These tests pin the post-41 contract:
 *   - No workspace-name slot (the data-testid is gone).
 *   - Save status text reflects canvas store state.
 *   - Block-count pluralization works.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

type FakeCanvasState = {
  isDirty: boolean;
  isSaving: boolean;
  blocks: unknown[];
  saveError: string | null;
  saveCanvas: () => Promise<void>;
};
const saveCanvasSpy = vi.fn(() => Promise.resolve());
const fakeCanvasStoreState: FakeCanvasState = {
  isDirty: false,
  isSaving: false,
  blocks: [],
  saveError: null,
  saveCanvas: saveCanvasSpy,
};
vi.mock("@/lib/canvas-store", () => ({
  useCanvasStore: (selector?: (s: FakeCanvasState) => unknown) =>
    selector ? selector(fakeCanvasStoreState) : fakeCanvasStoreState,
}));

// 2026-05-15 — StatusBar now reads canvasVisible to gate the canvas
// save/block-count badges. Mock the workspace-store selector with a
// fake state mirroring the real shape for the slice the bar reads.
type FakeWorkspaceState = { canvasVisible: boolean };
const fakeWorkspaceStoreState: FakeWorkspaceState = { canvasVisible: true };
vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector?: (s: FakeWorkspaceState) => unknown) =>
    selector ? selector(fakeWorkspaceStoreState) : fakeWorkspaceStoreState,
}));

import { StatusBar } from "../status-bar";

beforeEach(() => {
  fakeCanvasStoreState.isDirty = false;
  fakeCanvasStoreState.isSaving = false;
  fakeCanvasStoreState.blocks = [];
  fakeCanvasStoreState.saveError = null;
  fakeWorkspaceStoreState.canvasVisible = true;
  saveCanvasSpy.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("StatusBar — Sprint 41", () => {
  it("renders no keyboard-shortcut chips (the header buttons carry them)", () => {
    render(<StatusBar />);
    expect(screen.queryByText("Ctrl K")).toBeNull();
    expect(screen.queryByText("Ctrl M")).toBeNull();
    expect(screen.queryByText("Ctrl \\")).toBeNull();
  });

  it("does NOT render a workspace-name slot (relocated to sidebar)", () => {
    render(<StatusBar />);
    expect(screen.queryByTestId("status-bar-workspace-name")).toBeNull();
  });

  it("renders save status reflecting the canvas store", () => {
    render(<StatusBar />);
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("shows 'Saving...' when isSaving is true", () => {
    fakeCanvasStoreState.isSaving = true;
    render(<StatusBar />);
    expect(screen.getByText("Saving...")).toBeTruthy();
  });

  it("shows 'Unsaved changes' when isDirty is true and not saving", () => {
    fakeCanvasStoreState.isDirty = true;
    render(<StatusBar />);
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
  });

  // Go-live hardening — a persistent save failure must be visible and
  // recoverable. Pre-fix the bar ignored saveError, so a failed save
  // looked identical to "Unsaved changes" with no way to retry.
  it("shows 'Save failed' + a Retry button when saveError is set (takes precedence over dirty)", () => {
    fakeCanvasStoreState.isDirty = true;
    fakeCanvasStoreState.saveError = "HTTP 500";
    render(<StatusBar />);
    expect(screen.getByText("Save failed")).toBeTruthy();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(screen.getByTestId("status-bar-save-retry")).toBeTruthy();
  });

  it("Retry button calls saveCanvas", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    fakeCanvasStoreState.saveError = "HTTP 500";
    render(<StatusBar />);
    await userEvent.click(screen.getByTestId("status-bar-save-retry"));
    expect(saveCanvasSpy).toHaveBeenCalledTimes(1);
  });

  it("does NOT render a Retry button when there is no save error", () => {
    render(<StatusBar />);
    expect(screen.queryByTestId("status-bar-save-retry")).toBeNull();
  });

  it("singular block count: '1 block'", () => {
    fakeCanvasStoreState.blocks = [{}];
    render(<StatusBar />);
    expect(screen.getByTestId("status-bar-block-count").textContent).toBe("1 block");
  });

  it("plural block count: '0 blocks' / '3 blocks'", () => {
    render(<StatusBar />);
    expect(screen.getByTestId("status-bar-block-count").textContent).toBe("0 blocks");
    cleanup();
    fakeCanvasStoreState.blocks = [{}, {}, {}];
    render(<StatusBar />);
    expect(screen.getByTestId("status-bar-block-count").textContent).toBe("3 blocks");
  });

  // 2026-05-15 — context-aware left rail. When the canvas is hidden,
  // surfacing its save state + block count is just noise (the user
  // isn't looking at the canvas). Both badges suppress; the keyboard-
  // shortcut hints on the right stay because they're workspace-level.
  describe("when canvas is hidden", () => {
    it("does NOT render the canvas save badge", () => {
      fakeWorkspaceStoreState.canvasVisible = false;
      render(<StatusBar />);
      expect(screen.queryByTestId("status-bar-canvas-save")).toBeNull();
      expect(screen.queryByText("Saved")).toBeNull();
    });

    it("does NOT render the block count", () => {
      fakeWorkspaceStoreState.canvasVisible = false;
      fakeCanvasStoreState.blocks = [{}, {}, {}];
      render(<StatusBar />);
      expect(screen.queryByTestId("status-bar-block-count")).toBeNull();
    });

    it("renders no footer at all", () => {
      fakeWorkspaceStoreState.canvasVisible = false;
      const { container } = render(<StatusBar />);
      expect(container.firstChild).toBeNull();
    });
  });
});
