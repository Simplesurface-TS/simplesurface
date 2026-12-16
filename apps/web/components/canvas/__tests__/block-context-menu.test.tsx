// @vitest-environment jsdom

/**
 * Sprint 9 — block-context-menu interaction tests.
 *
 * Covers the critical-path actions the audit identified: delete,
 * duplicate, lock/unlock, tag toggle. These drive the canvas store
 * directly; we assert the store's post-state + that the menu's
 * onClose callback fires on completion.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasBlock } from "@simplesurface/shared";
import { BlockContextMenu } from "../block-context-menu";
import { useCanvasStore } from "../../../lib/canvas-store";

function makeBlock(overrides: Partial<CanvasBlock> = {}): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id: "blk-1",
    type: "note",
    x: 100,
    y: 100,
    width: 240,
    height: 160,
    data: { type: "note", content: "preview text", category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: "ws-ctx",
    blocks: [makeBlock({ id: "blk-1" })],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BlockContextMenu", () => {
  it("Delete removes the block from the store + calls onClose", () => {
    const onClose = vi.fn();
    render(<BlockContextMenu x={50} y={50} nodeId="blk-1" onClose={onClose} />);
    // Multiple "Delete" mentions possible (menu + toast action) —
    // pick the menuitem one.
    const menuDelete = screen
      .getAllByText("Delete")
      .find((el) => el.getAttribute("role") === "menuitem");
    expect(menuDelete).toBeTruthy();
    fireEvent.click(menuDelete!);
    expect(useCanvasStore.getState().blocks).toHaveLength(0);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Duplicate adds a second block offset by 20px on both axes", () => {
    const onClose = vi.fn();
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={onClose} />);
    fireEvent.click(screen.getByText("Duplicate"));
    const blocks = useCanvasStore.getState().blocks;
    expect(blocks).toHaveLength(2);
    const original = blocks.find((b) => b.id === "blk-1")!;
    const dup = blocks.find((b) => b.id !== "blk-1")!;
    expect(dup.x).toBe(original.x + 20);
    expect(dup.y).toBe(original.y + 20);
    expect(dup.data).toEqual(original.data);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Lock toggles the block's locked flag", () => {
    const onClose = vi.fn();
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={onClose} />);
    fireEvent.click(screen.getByText(/Lock/));
    expect(useCanvasStore.getState().blocks[0].locked).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("toggling a tag adds it to the block's tags array", () => {
    const onClose = vi.fn();
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={onClose} />);
    fireEvent.click(screen.getByText("Verified"));
    expect(useCanvasStore.getState().blocks[0].tags).toEqual(["verified"]);
    // Toggling again removes it (menu is role=menuitemcheckbox).
    fireEvent.click(screen.getByText("Verified"));
    expect(useCanvasStore.getState().blocks[0].tags).toEqual([]);
    // Tag toggles deliberately don't close the menu — users pile on
    // multiple tags without reopening every time.
    expect(onClose).not.toHaveBeenCalled();
  });

  it("renders nothing when the target block no longer exists", () => {
    const { container } = render(
      <BlockContextMenu x={0} y={0} nodeId="does-not-exist" onClose={() => {}} />
    );
    expect(container.innerHTML).toBe("");
  });

  it("Escape closes the menu", () => {
    const onClose = vi.fn();
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // 2026-05-15 — Copy to clipboard entry was missing pre-fix
  // (audit identified the orphan `copyBlockToClipboard` helper).
  // Restored so the right-click menu has parity with the floating
  // panel's "copy" slot and the canvas-area Cmd/Ctrl+C shortcut.
  it("renders the 'Copy to clipboard' menu item", () => {
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={() => {}} />);
    expect(screen.getByTestId("block-context-menu-copy")).toBeTruthy();
  });

  it("no longer offers Send to Document", () => {
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={() => {}} />);
    expect(screen.queryByText("Send to Document")).toBeNull();
  });

  it("clicking Copy closes the menu", () => {
    // The copyBlockToClipboard helper invokes browser clipboard APIs
    // that jsdom doesn't fully implement; we don't assert clipboard
    // contents here (separate coverage in block-clipboard.test.ts),
    // only the menu's lifecycle — click → onClose.
    const onClose = vi.fn();
    render(<BlockContextMenu x={0} y={0} nodeId="blk-1" onClose={onClose} />);
    fireEvent.click(screen.getByTestId("block-context-menu-copy"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("K1 collaboration — the block menu", () => {
  afterEach(async () => {
    const { collabSwitch } = await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
  });

  it("is today's menu while the switch is off", async () => {
    const { collabIds, collabSwitch } =
      await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
    render(<BlockContextMenu x={50} y={50} nodeId="blk-1" onClose={() => {}} />);
    expect(collabIds()).toEqual([]);
    expect(screen.queryByText("Share")).toBeNull();
  });

  it("on your block, with the switch on: Share (to the Shared list), then Unshare, and Note", async () => {
    const { collabSwitch, ME } = await import("../../../lib/collab/__tests__/collab-test-utils");
    const { useSharedStore } = await import("../../../lib/collab/shared");
    collabSwitch(true);
    useCanvasStore.setState({ me: ME, foreignIds: [] });
    useSharedStore.setState({
      workspaceId: "ws-ctx",
      me: { id: ME, name: "Arjun", role: "editor" },
      blocks: [],
    });
    const share = vi.fn(async (_ids: string[]) => true);
    useSharedStore.setState({ share });
    const onClose = vi.fn();
    render(<BlockContextMenu x={50} y={50} nodeId="blk-1" onClose={onClose} />);
    expect(screen.getByTestId("collab-menu-note")).toBeTruthy();
    fireEvent.click(screen.getByTestId("collab-menu-share"));
    expect(share).toHaveBeenCalledWith(["blk-1"]);
    expect(onClose).toHaveBeenCalled();
    cleanup();
    const { entry } = await import("../../../lib/collab/__tests__/collab-test-utils");
    useSharedStore.setState({ blocks: [entry("blk-1", ME, "Arjun")] });
    render(<BlockContextMenu x={50} y={50} nodeId="blk-1" onClose={() => {}} />);
    expect(screen.getByTestId("collab-menu-unshare")).toBeTruthy();
    // The block itself is unchanged: sharing writes the Shared list, not my canvas.
    expect(useCanvasStore.getState().isDirty).toBe(false);
  });

  it("on someone else's shared block: Note, Make a copy, Remove from my canvas", async () => {
    const { collabSwitch, seedShared } =
      await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(true);
    seedShared();
    render(<BlockContextMenu x={50} y={50} nodeId="p-table" onClose={() => {}} />);
    expect(screen.getByTestId("collab-shared-block-menu")).toBeTruthy();
    expect(screen.getByTestId("collab-menu-copy")).toBeTruthy();
    expect(screen.getByTestId("collab-menu-remove")).toBeTruthy();
    // Nothing that changes it: no Delete, Lock or Duplicate.
    expect(screen.queryByText("Duplicate")).toBeNull();
  });

  it("a solo workspace's menu is today's", async () => {
    const { collabIds, collabSwitch } =
      await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(true, "solo");
    render(<BlockContextMenu x={50} y={50} nodeId="blk-1" onClose={() => {}} />);
    expect(collabIds()).toEqual([]);
  });
});
