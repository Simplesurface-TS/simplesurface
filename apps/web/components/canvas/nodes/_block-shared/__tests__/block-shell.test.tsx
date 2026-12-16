// @vitest-environment jsdom

/**
 * Phase 2 (BlockShell) — shell component contract.
 *
 * Pins: floating-panel slot rendering, click handlers wired to store
 * actions, Expand routes to canvas focus (NOT a modal — Sprint 39E),
 * drag-handle is the only element without nodrag, dispatch bus for
 * keyboard shortcuts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@xyflow/react");
  return {
    ...actual,
    NodeResizer: ({
      isVisible,
      onResizeStart,
      onResizeEnd,
    }: {
      isVisible?: boolean;
      onResizeStart?: (event: unknown) => void;
      onResizeEnd?: (
        event: unknown,
        params: { x: number; y: number; width: number; height: number }
      ) => void;
    }) => (
      <div data-testid="mock-node-resizer" data-visible={isVisible || undefined}>
        <button data-testid="mock-resize-start" onClick={() => onResizeStart?.({})} />
        <button
          data-testid="mock-resize-end"
          onClick={() => onResizeEnd?.({}, { x: -40, y: -20, width: 720, height: 340 })}
        />
      </div>
    ),
  };
});

import { BlockShell, dispatchShellAction } from "../block-shell";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import type { CanvasBlock, NoteBlockData } from "@simplesurface/shared";

const NOW = new Date().toISOString();

function makeNoteBlock(id: string, overrides: Partial<NoteBlockData> = {}): CanvasBlock {
  const data: NoteBlockData = {
    type: "note",
    content: "note body",
    category: "insight",
    collapsed: false,
    ...overrides,
  };
  return {
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    data,
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeTableBlock(id: string): CanvasBlock {
  return {
    id,
    type: "table",
    x: 0,
    y: 0,
    width: 640,
    height: 280,
    data: {
      type: "table",
      title: "Table",
      columns: [],
      rows: [],
    },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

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

function HistoryControls() {
  const { undo, redo, canUndo, canRedo } = useCanvasHistory();
  return (
    <>
      <button data-testid="history-undo" disabled={!canUndo} onClick={undo} />
      <button data-testid="history-redo" disabled={!canRedo} onClick={redo} />
    </>
  );
}

beforeEach(() => {
  useWorkspaceStore.setState({
    moePanelOpen: false,
    stagedMoePrompt: null,
    activeContext: null,
    pendingMoeAttachment: null,
    pendingMoeQuote: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("BlockShell — floating panel slot rendering", () => {
  // 2026-05-15 — universal slots now include "copy" (restored from
  // the Phase 3 BlockFrame retirement). Five universal slots:
  // drag, expand, moe, copy, delete. Per-type extras append after.
  it("renders the five universal slots", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(screen.getByTestId("block-shell-slot-drag")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-expand")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-moe")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-copy")).toBeTruthy();
    expect(screen.getByTestId("block-shell-slot-delete")).toBeTruthy();
  });

  // 2026-05-15 — Copy is reachable on every block type (per the
  // universal-slot contract), not just agent-result. This pins the
  // contract by sampling block types from across the suite.
  it("renders the copy slot for every block type sampled (text/note/research-prompt)", () => {
    seedCanvas([makeNoteBlock("note-1")]);
    const { rerender, unmount } = render(
      <BlockShell blockId="note-1" blockType="note" selected={false} locked={false}>
        <div>body</div>
      </BlockShell>
    );
    expect(screen.getByTestId("block-shell-slot-copy")).toBeTruthy();

    // Same shell, different block types — copy stays present.
    rerender(
      <BlockShell blockId="note-1" blockType="text" selected={false} locked={false}>
        <div>body</div>
      </BlockShell>
    );
    expect(screen.getByTestId("block-shell-slot-copy")).toBeTruthy();

    rerender(
      <BlockShell blockId="note-1" blockType="research-prompt" selected={false} locked={false}>
        <div>body</div>
      </BlockShell>
    );
    expect(screen.getByTestId("block-shell-slot-copy")).toBeTruthy();
    unmount();
  });

  // 2026-05-15 — copy must work even when the block is locked.
  // Copying doesn't mutate the artifact, so the lock-dim treatment
  // that gates edit/regenerate/delete must NOT apply to copy.
  it("copy stays enabled when the block is locked", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={true}>
        <div>body</div>
      </BlockShell>
    );
    const copyBtn = screen.getByTestId("block-shell-slot-copy");
    expect(copyBtn.getAttribute("aria-disabled")).not.toBe("true");
    expect((copyBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it("appends per-type extras after the universal set", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell
        blockId="b1"
        blockType="note"
        selected={false}
        locked={false}
        extraSlots={["edit"]}
        onEdit={() => {}}
      >
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(screen.getByTestId("block-shell-slot-edit")).toBeTruthy();
  });

  it("hides slots in hiddenSlots", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell
        blockId="b1"
        blockType="research-prompt"
        selected={false}
        locked={false}
        hiddenSlots={["expand"]}
      >
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(screen.queryByTestId("block-shell-slot-expand")).toBeNull();
  });
});

describe("BlockShell — drag handle mechanics (spec §3.5)", () => {
  it("the Grip button carries the .block-shell-drag-handle selector", () => {
    // React Flow's per-node `dragHandle` (set in canvas-sync >
    // blocksToNodes) matches this exact selector — drag-starts originate
    // from this button and nowhere else.
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const drag = screen.getByTestId("block-shell-slot-drag");
    expect(drag.className).toContain("block-shell-drag-handle");
    expect(drag.className).not.toContain("nodrag");
  });

  it("the Grip has NO `nodrag` ancestor up to .react-flow__node — the regression-guard for the original bug", () => {
    // Original bug: the FloatingPanel root carried `nodrag`. React Flow's
    // drag filter walks UP from `pointerdown.target` calling
    // `closest('.nodrag')` and aborts the drag on a positive ancestor
    // match. The fix dropped `nodrag` from the panel and switched to
    // xyflow's positive-match `dragHandle` selector. This test guards
    // against the panel (or any intermediate wrapper) reintroducing
    // `nodrag` as a class on a Grip ancestor.
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const drag = screen.getByTestId("block-shell-slot-drag");
    let node: HTMLElement | null = drag.parentElement;
    while (node) {
      // Match the same selector React Flow uses internally.
      expect(node.classList.contains("nodrag")).toBe(false);
      node = node.parentElement;
    }
  });

  it("non-drag slot buttons still carry nodrag (defensive — body clicks don't start drags)", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const other = ["block-shell-slot-expand", "block-shell-slot-moe", "block-shell-slot-delete"];
    for (const id of other) {
      expect(screen.getByTestId(id).className).toContain("nodrag");
    }
  });
});

describe("BlockShell - resize affordance", () => {
  it("shows a visible resize cue for selected resizable blocks", () => {
    seedCanvas([makeTableBlock("t1")]);
    render(
      <BlockShell blockId="t1" blockType="table" selected={true} locked={false}>
        <div data-testid="body">table body</div>
      </BlockShell>
    );

    expect(screen.getByTestId("mock-node-resizer").getAttribute("data-visible")).toBe("true");
    expect(screen.getByTestId("block-shell-resize-cue").style.opacity).toBe("1");
  });

  it("persists all four resize values and treats the gesture as one undo/redo step", () => {
    seedCanvas([makeTableBlock("t1")]);
    render(
      <>
        <BlockShell blockId="t1" blockType="table" selected={true} locked={false}>
          <div>table body</div>
        </BlockShell>
        <HistoryControls />
      </>
    );

    fireEvent.click(screen.getByTestId("mock-resize-start"));
    fireEvent.click(screen.getByTestId("mock-resize-end"));
    expect(useCanvasStore.getState().blocks[0]).toMatchObject({
      x: -40,
      y: -20,
      width: 720,
      height: 340,
    });

    fireEvent.click(screen.getByTestId("history-undo"));
    expect(useCanvasStore.getState().blocks[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 640,
      height: 280,
    });
    expect((screen.getByTestId("history-undo") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId("history-redo"));
    expect(useCanvasStore.getState().blocks[0]).toMatchObject({
      x: -40,
      y: -20,
      width: 720,
      height: 340,
    });
  });

  // Sprint M3-B (B4) / audit C-81 — pre-fix, only the bottom-right corner
  // carried the amber dashed-hatch cue; the other three corners looked
  // "not resizable" even though dragging them worked identically. All
  // four corners now render the same cue.
  it("shows the resize cue at all four corners, not just bottom-right", () => {
    seedCanvas([makeTableBlock("t1")]);
    render(
      <BlockShell blockId="t1" blockType="table" selected={true} locked={false}>
        <div data-testid="body">table body</div>
      </BlockShell>
    );

    for (const corner of ["tl", "tr", "bl"]) {
      const cue = screen.getByTestId(`block-shell-resize-cue-${corner}`);
      expect(cue.style.opacity).toBe("1");
    }
    // Bottom-right keeps its original (unsuffixed) testid for the test above.
    expect(screen.getByTestId("block-shell-resize-cue").style.opacity).toBe("1");
  });

  it("hides all four resize cues for non-resizable block types (note)", () => {
    seedCanvas([makeNoteBlock("n1")]);
    render(
      <BlockShell blockId="n1" blockType="note" selected={true} locked={false}>
        <div data-testid="body">note body</div>
      </BlockShell>
    );
    expect(screen.queryByTestId("block-shell-resize-cue")).toBeNull();
    expect(screen.queryByTestId("block-shell-resize-cue-tl")).toBeNull();
  });
});

describe("BlockShell — click handlers", () => {
  it("clicking Ask Moe stages context and opens panel", () => {
    seedCanvas([makeNoteBlock("b1", { content: "hello world" })]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    fireEvent.click(screen.getByTestId("block-shell-slot-moe"));
    const ws = useWorkspaceStore.getState();
    expect(ws.moePanelOpen).toBe(true);
    expect(ws.activeContext?.blockId).toBe("b1");
    expect(ws.pendingMoeQuote?.text).toContain("hello world");
    expect(ws.stagedMoePrompt?.prompt ?? "").not.toContain("Context from canvas block");
  });

  it("a text block offers Summarize and Expand as a short ask plus a quote", () => {
    seedCanvas([
      makeNoteBlock("t1", {
        content: "The market grew. ".repeat(40),
      }),
    ]);
    render(
      <BlockShell blockId="t1" blockType="text" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    fireEvent.click(screen.getByTestId("block-shell-slot-summarize"));
    const ws = useWorkspaceStore.getState();
    expect(ws.stagedMoePrompt?.prompt).toBe("Summarize this.");
    expect(ws.pendingMoeQuote?.text.length ?? 0).toBeLessThan(300);
    expect(ws.pendingMoeQuote?.text).not.toContain("Context from canvas block");
  });

  it("Focus, Summarize and Expand each render a distinct icon", () => {
    seedCanvas([makeNoteBlock("t1")]);
    render(
      <BlockShell blockId="t1" blockType="text" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const iconClass = (testId: string) =>
      screen.getByTestId(testId).querySelector("svg")?.getAttribute("class") ?? "";
    const focus = iconClass("block-shell-slot-expand");
    const summarize = iconClass("block-shell-slot-summarize");
    const expandText = iconClass("block-shell-slot-expand-text");
    expect(focus).toContain("lucide-locate-fixed");
    expect(summarize).toContain("lucide-list-minus");
    expect(expandText).toContain("lucide-list-plus");
    expect(new Set([focus, summarize, expandText]).size).toBe(3);
  });

  it("clicking Delete removes the block from the canvas store", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    fireEvent.click(screen.getByTestId("block-shell-slot-delete"));
    expect(useCanvasStore.getState().blocks).toEqual([]);
  });

  it("locked blocks render Delete as disabled and skip the action", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={true}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const del = screen.getByTestId("block-shell-slot-delete") as HTMLButtonElement;
    expect(del.disabled).toBe(true);
  });
});

describe("BlockShell — Expand → focus on canvas (Sprint 39E)", () => {
  it("clicking the Expand button queues focusBlock(blockId) on the canvas store", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
    fireEvent.click(screen.getByTestId("block-shell-slot-expand"));
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("b1");
  });

  it("clicking Expand does NOT mount any modal", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    fireEvent.click(screen.getByTestId("block-shell-slot-expand"));
    expect(screen.queryByTestId("block-expand-modal")).toBeNull();
  });

  it("body double-click queues focusBlock when doubleClickToExpand is the default (true)", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
    fireEvent.doubleClick(screen.getByTestId("body"));
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("b1");
  });

  it("body double-click is suppressed when doubleClickToExpand={false} (text/table opt out)", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell
        blockId="b1"
        blockType="note"
        selected={false}
        locked={false}
        doubleClickToExpand={false}
      >
        <div data-testid="body">body</div>
      </BlockShell>
    );
    fireEvent.doubleClick(screen.getByTestId("body"));
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
  });
});

describe("BlockShell — keyboard dispatch bus (spec §7)", () => {
  it("dispatchShellAction(expand) queues focusBlock(blockId) on the canvas store", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
    let ok = false;
    act(() => {
      ok = dispatchShellAction("b1", "expand");
    });
    expect(ok).toBe(true);
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe("b1");
    expect(screen.queryByTestId("block-expand-modal")).toBeNull();
  });

  it("dispatchShellAction(moe) opens Moe panel with block context", () => {
    seedCanvas([makeNoteBlock("b1", { content: "moe context" })]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    act(() => {
      dispatchShellAction("b1", "moe");
    });
    const ws = useWorkspaceStore.getState();
    expect(ws.moePanelOpen).toBe(true);
    expect(ws.activeContext?.blockId).toBe("b1");
  });

  it("dispatchShellAction returns false when no shell is mounted for the id", () => {
    seedCanvas([makeNoteBlock("b1")]);
    const ok = dispatchShellAction("nonexistent", "expand");
    expect(ok).toBe(false);
  });

  it("dispatchShellAction(edit) returns false when shell has no edit handler", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const ok = dispatchShellAction("b1", "edit");
    expect(ok).toBe(false);
  });

  it("dispatchShellAction(lock) toggles the block's locked flag", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
        <div data-testid="body">body</div>
      </BlockShell>
    );
    act(() => {
      dispatchShellAction("b1", "lock");
    });
    expect(useCanvasStore.getState().blocks[0].locked).toBe(true);
    act(() => {
      dispatchShellAction("b1", "lock");
    });
    expect(useCanvasStore.getState().blocks[0].locked).toBe(false);
  });
});

describe("BlockShell — research-prompt and skill-refusal slot policy", () => {
  it("research-prompt suppresses expand via the dispatch bus (no focusBlock queued)", () => {
    seedCanvas([makeNoteBlock("b1")]);
    render(
      <BlockShell
        blockId="b1"
        blockType="research-prompt"
        selected={false}
        locked={false}
        hiddenSlots={["expand"]}
      >
        <div data-testid="body">body</div>
      </BlockShell>
    );
    const ok = dispatchShellAction("b1", "expand");
    expect(ok).toBe(false);
    expect(useCanvasStore.getState().pendingFocusBlockId).toBeNull();
  });
});

describe("BlockShell — K1 collaboration mark", () => {
  const shell = () => (
    <BlockShell blockId="b1" blockType="note" selected={false} locked={false}>
      <div>body</div>
    </BlockShell>
  );
  afterEach(async () => {
    const { collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
  });

  it("adds nothing while the switch is off, or in a solo workspace", async () => {
    const { collabIds, collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    seedCanvas([makeNoteBlock("b1")]);
    collabSwitch(false);
    const off = render(shell()).container.innerHTML;
    expect(collabIds()).toEqual([]);
    cleanup();
    collabSwitch(true, "solo");
    expect(render(shell()).container.innerHTML).toBe(off);
  });

  it("with the switch on: your name and Only you", async () => {
    const { collabSwitch, ME } = await import("@/lib/collab/__tests__/collab-test-utils");
    const { useSharedStore } = await import("@/lib/collab/shared");
    seedCanvas([makeNoteBlock("b1")]);
    collabSwitch(true);
    useSharedStore.setState({ me: { id: ME, name: "Arjun", role: "editor" }, blocks: [] });
    render(shell());
    // Top bar B: avatars carry two-letter initials (one-word names give their first two letters).
    expect(screen.getByTestId("collab-own-mark").textContent).toBe("ARArjun (you)Only you");
    // The badge's avatar stays its fixed 18px circle with the smaller text, so the two letters fit its slot.
    const avatar = within(screen.getByTestId("collab-own-mark")).getByTestId("collab-avatar");
    expect(avatar.className).toContain("h-[18px] w-[18px]");
    expect(avatar.className).toContain("flex-none");
    expect(avatar.className).toContain("text-[8px]");
  });
});
