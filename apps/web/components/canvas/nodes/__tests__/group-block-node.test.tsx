// @vitest-environment jsdom

/**
 * Phase 3 — GroupBlockNode render contract.
 *
 * Pins the BlockShell migration:
 *   - Floating-panel slots: drag / expand / Moe / delete (no per-block
 *     extras).
 *   - Body is `nodrag nopan` end-to-end so the Grip is the only drag
 *     entry.
 *   - Collapsed state shows the child count chip in the title row.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { CanvasBlock, GroupBlockData } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";

vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  NodeResizer: () => null,
}));

import { GroupBlockNode } from "../group-block-node";

const NOW = new Date().toISOString();

function seedCanvas(blocks: CanvasBlock[]) {
  useCanvasStore.setState({
    workspaceId: "ws-test",
    blocks,
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: blocks.length,
    pendingFocusBlockId: null,
  });
}

function renderGroup(
  blockData: GroupBlockData,
  opts?: { selected?: boolean; locked?: boolean; children?: CanvasBlock[] }
) {
  const group: CanvasBlock = {
    id: "grp-1",
    type: "group",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    data: blockData,
    tags: [],
    locked: opts?.locked ?? false,
    createdAt: NOW,
    updatedAt: NOW,
  };
  seedCanvas([group, ...(opts?.children ?? [])]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = {
    id: "grp-1",
    selected: opts?.selected ?? false,
    data: {
      blockData,
      tags: [],
      locked: opts?.locked ?? false,
      width: 400,
      height: 300,
    },
  };
  return render(<GroupBlockNode {...props} />);
}

beforeEach(() => {
  // Reset is per-render via seedCanvas; nothing else to do.
});

afterEach(() => cleanup());

describe("GroupBlockNode — Phase 3 BlockShell migration", () => {
  it("renders the four universal slots", () => {
    renderGroup({ type: "group", label: "Brand audit", collapsed: false, childIds: [] });
    expect(screen.getByTestId("block-shell-slot-drag")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-expand")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-moe")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-delete")).toBeTruthy();
  });

  it("body is nodrag nopan (only Grip drags)", () => {
    renderGroup({ type: "group", label: "Brand audit", collapsed: false, childIds: [] });
    const body = screen.getByTestId("group-block-node");
    expect(body.className).toContain("nodrag");
    expect(body.className).toContain("nopan");
  });

  it("renders the label in the body", () => {
    renderGroup({ type: "group", label: "Brand audit", collapsed: false, childIds: [] });
    expect(screen.getByText("Brand audit")).toBeTruthy();
  });

  it("shows the child count chip when collapsed", () => {
    const child: CanvasBlock = {
      id: "child-1",
      type: "text",
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      data: { type: "text", content: "" },
      tags: [],
      locked: false,
      parentId: "grp-1",
      createdAt: NOW,
      updatedAt: NOW,
    };
    renderGroup(
      { type: "group", label: "G", collapsed: true, childIds: [] },
      { children: [child] }
    );
    const count = screen.getByTestId("group-block-child-count");
    expect(count.textContent).toContain("1 block");
  });
});
