// @vitest-environment jsdom

/**
 * Phase 8 / Inc 8.3 — the single delete path.
 *
 * Every canvas delete surface (block-shell button, right-click menu,
 * multi-select toolbar, keyboard Delete) routes through this hook so
 * the snapshot + store removal + undo affordance are identical. These
 * tests pin: removal happens, an undo toast fires with an Undo action,
 * that Undo restores the blocks, and an empty id list is a no-op (no
 * stray snapshot / toast).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "../canvas-store";
import { useDeleteBlocks } from "../use-delete-blocks";

// The toast is a UI side effect; capture its args so we can assert the
// wording + the Undo action without mounting a Toaster. Preserve the
// rest of the package (importActual + override) per the repo pattern.
const toastSpy = vi.fn();
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@simplesurface/ui");
  return { ...actual, toast: (...args: unknown[]) => toastSpy(...args) };
});

function makeBlock(id: string): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id,
    type: "text",
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    data: { type: "text", content: id },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
}

function makeGroup(id: string, x: number, y: number): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id,
    type: "group",
    x,
    y,
    width: 400,
    height: 300,
    data: { type: "group", label: "Group", collapsed: false, childIds: ["child"] },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
}

beforeEach(() => {
  toastSpy.mockClear();
  useCanvasStore.setState({
    workspaceId: "ws-del",
    blocks: [makeBlock("a"), makeBlock("b"), makeBlock("c")],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 3,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useDeleteBlocks", () => {
  it("removes the blocks and fires a single undo toast", () => {
    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.deleteBlocks(["a", "c"]));

    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["b"]);
    expect(toastSpy).toHaveBeenCalledTimes(1);
    const [message, opts] = toastSpy.mock.calls[0] as [string, { action?: { label: string } }];
    expect(message).toBe("Deleted 2 blocks");
    expect(opts.action?.label).toBe("Undo");
  });

  it("singular copy + custom label for a single block", () => {
    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.deleteBlocks(["a"]));
    expect((toastSpy.mock.calls[0] as [string])[0]).toBe("Deleted block");

    toastSpy.mockClear();
    act(() => result.current.deleteBlocks(["b"], { label: '"Q3 forecast"' }));
    expect((toastSpy.mock.calls[0] as [string])[0]).toBe('Deleted "Q3 forecast"');
  });

  it("the Undo action restores the deleted blocks", () => {
    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.deleteBlocks(["a", "b"]));
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["c"]);

    const opts = (toastSpy.mock.calls[0] as [string, { action: { onClick: () => void } }])[1];
    act(() => opts.action.onClick());
    expect(
      useCanvasStore
        .getState()
        .blocks.map((b) => b.id)
        .sort()
    ).toEqual(["a", "b", "c"]);
  });

  it("a colleague's shared block is counted as back on the Shared list, and Undo is only for deleted ones", () => {
    useCanvasStore.setState({ foreignIds: ["c"] });
    const { result } = renderHook(() => useDeleteBlocks());

    act(() => result.current.deleteBlocks(["a", "c"]));
    const [mixed, mixedOpts] = toastSpy.mock.calls[0] as [string, { action?: { label: string } }];
    expect(mixed).toBe("Deleted block · 1 back on the Shared list");
    expect(mixedOpts.action?.label).toBe("Undo");

    toastSpy.mockClear();
    useCanvasStore.setState({ blocks: [makeBlock("x")], foreignIds: ["x"], blockCount: 1 });
    act(() => result.current.deleteBlocks(["x"]));
    const [only, onlyOpts] = toastSpy.mock.calls[0] as [string, { action?: unknown }];
    expect(only).toBe("1 back on the Shared list");
    expect(onlyOpts.action).toBeUndefined();
  });

  it("deleting a group releases children back to absolute canvas coordinates", () => {
    useCanvasStore.setState({
      blocks: [
        makeGroup("group", 100, 200),
        { ...makeBlock("child"), parentId: "group", x: 20, y: 64 },
      ],
      blockCount: 2,
    });

    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.deleteBlocks(["group"]));

    const [child] = useCanvasStore.getState().blocks;
    expect(child).toMatchObject({ id: "child", x: 120, y: 264 });
    expect(child?.parentId).toBeUndefined();
  });

  it("an empty id list is a no-op (no removal, no toast)", () => {
    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.deleteBlocks([]));
    expect(useCanvasStore.getState().blocks).toHaveLength(3);
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("notifyDeleted toasts without removing (keyboard path already removed)", () => {
    const { result } = renderHook(() => useDeleteBlocks());
    act(() => result.current.notifyDeleted(3));
    expect(useCanvasStore.getState().blocks).toHaveLength(3);
    expect((toastSpy.mock.calls[0] as [string])[0]).toBe("Deleted 3 blocks");
  });
});
