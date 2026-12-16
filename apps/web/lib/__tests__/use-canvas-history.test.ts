// @vitest-environment jsdom

/**
 * Sprint 9 — canvas undo/redo stack tests.
 *
 * The undo/redo stacks are module-level singletons so the workspace
 * page + topbar + keyboard shortcuts share one timeline. We exercise
 * the behaviour via `renderHook` → act → read. Each test manages its
 * own cleanup by undoing exactly the snapshots it pushed; there's no
 * shared-module reset hook (the product doesn't need one because
 * resetCanvas on unmount is enough in-app).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import { useCanvasHistory } from "../use-canvas-history";

function makeBlock(overrides: Partial<CanvasBlock> = {}): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? "b1",
    type: "text",
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    data: { type: "text", content: "" },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: "ws-hist",
    blocks: [],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 0,
  });
});

describe("useCanvasHistory", () => {
  it("takeSnapshot + undo restores the prior canvas state", () => {
    const { result } = renderHook(() => useCanvasHistory());

    // State A: one block.
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "a" }));
    });
    // Snapshot captures the current state BEFORE the next mutation.
    act(() => result.current.takeSnapshot());

    // State B: two blocks.
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b" }));
    });
    expect(useCanvasStore.getState().blocks).toHaveLength(2);

    act(() => result.current.undo());
    // Back to state A.
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["a"]);
    expect(result.current.canRedo).toBe(true);

    // Clean up: redo so the stack is empty for the next test.
    act(() => result.current.redo());
  });

  it("redo replays the undone change", () => {
    const { result } = renderHook(() => useCanvasHistory());
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "a" }));
    });
    act(() => result.current.takeSnapshot());
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b" }));
    });

    act(() => result.current.undo());
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["a"]);

    act(() => result.current.redo());
    expect(
      useCanvasStore
        .getState()
        .blocks.map((b) => b.id)
        .sort()
    ).toEqual(["a", "b"]);
    expect(result.current.canRedo).toBe(false);
  });

  it("clears both stacks when the active workspace changes (no cross-workspace undo)", () => {
    const { result } = renderHook(() => useCanvasHistory());

    // Workspace A: one snapshot taken.
    act(() => {
      useCanvasStore.setState({ workspaceId: "ws-A" });
    });
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "a" }));
    });
    act(() => result.current.takeSnapshot());
    expect(result.current.canUndo).toBe(true);

    // Navigate to workspace B (loadCanvas swaps workspaceId). The
    // stale snapshot must NOT survive — applying ws-A's blocks to ws-B
    // would corrupt B and the autosave would persist that.
    act(() => {
      useCanvasStore.setState({ workspaceId: "ws-B", blocks: [] });
    });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);

    // Undo is now a no-op — there is nothing from B to revert, and A's
    // snapshot is gone. B's canvas is untouched.
    act(() => result.current.undo());
    expect(useCanvasStore.getState().blocks).toEqual([]);
  });

  it("a fresh takeSnapshot invalidates the redo path", () => {
    const { result } = renderHook(() => useCanvasHistory());
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "a" }));
    });
    act(() => result.current.takeSnapshot());
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b" }));
    });
    act(() => result.current.undo());
    expect(result.current.canRedo).toBe(true);

    // New action + snapshot → redo stack cleared.
    act(() => result.current.takeSnapshot());
    act(() => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "c" }));
    });
    expect(result.current.canRedo).toBe(false);

    // Clean up.
    act(() => result.current.undo());
    act(() => result.current.undo());
  });
});
