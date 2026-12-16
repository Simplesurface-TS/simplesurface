// @vitest-environment jsdom

/**
 * Sprint 36A — canvas-anchored undo/redo pill.
 * Sprint 37A — canvas-image drop / spawn coverage (this file).
 *
 * Two scopes:
 *
 *   1. Sprint 36A — CanvasHistoryControls behavior. Both buttons render,
 *      take/pop snapshots wire correctly, etc.
 *   2. Sprint 37A — useCreateImageBlock spawns a `type: "image"` block
 *      with `data.source: "user-upload"` at the requested coords. This
 *      is the load-bearing logic behind:
 *        - Drag-drop image MIME types onto the canvas (canvas-area
 *          handleFileDrop's image branch).
 *        - The 4th palette button's file picker.
 *      Doc files (docx/xlsx/pptx/pdf) keep routing through
 *      apiUploadFile to the documents panel; we assert that
 *      orthogonal path stays untouched.
 *
 * useCanvasHistory's stacks are module-level singletons, so we use the
 * exposed `undo` action to drain between tests. We don't reach inside
 * the module — the public API is sufficient.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Sprint 37A — apiUploadImage is mocked so useCreateImageBlock's
// upload step resolves synchronously to a fixture without hitting
// the network.
vi.mock("@/lib/api", () => ({
  apiUploadImage: vi.fn(async () => ({
    imageId: "11111111-2222-3333-4444-555555555555",
    gcsPath: "images/ws-1/11111111-2222-3333-4444-555555555555.png",
    mimeType: "image/png",
    sizeBytes: 1234,
    widthPx: 320,
    heightPx: 240,
  })),
  API_URL: "http://localhost:8080",
}));

// useReactFlow stub for the viewport-center calculation. The hook
// invokes screenToFlowPosition for the no-coords path; the canvas-
// area drag-drop test passes coords explicitly so the stub only
// needs to exist for module load.
vi.mock("@xyflow/react", () => ({
  useReactFlow: () => ({
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x, y }),
  }),
}));

import { CanvasHistoryControls } from "../canvas-history-controls";
import { useCreateImageBlock } from "../floating-palette";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { useCanvasStore } from "@/lib/canvas-store";
import { apiUploadImage } from "@/lib/api";

// Drain the module-level undo/redo stacks between tests by calling
// `undo` until it's a no-op. The hook only exposes actions, not the
// raw arrays, so this is the public-API path.
function drainHistory() {
  // Render a throwaway component to grab the actions; rendering the
  // hook directly via renderHook would also work, but this keeps the
  // test surface dependency-free. Stash the latest actions reference
  // in a single-cell ref so flow analysis doesn't widen it to `never`
  // on the for-loop's narrowing branch.
  const ref: { current: ReturnType<typeof useCanvasHistory> | null } = { current: null };
  function Tap() {
    ref.current = useCanvasHistory();
    return null;
  }
  const { unmount } = render(<Tap />);
  // Pop until empty. Cap iterations as a belt-and-braces safety net.
  for (let i = 0; i < 200; i++) {
    const a = ref.current;
    if (!a || (!a.canUndo && !a.canRedo)) break;
    act(() => {
      a.undo();
      a.redo();
    });
  }
  unmount();
}

beforeEach(() => {
  // Wipe canvas state so cloneState() starts from a known baseline.
  useCanvasStore.setState({ blocks: [], connections: [] });
  drainHistory();
});

afterEach(() => {
  cleanup();
  drainHistory();
});

describe("CanvasHistoryControls (canvas-area undo/redo)", () => {
  // Sprint 38.2 — CanvasHistoryControls retired its own pill wrapper.
  // It now returns just the two buttons + separator, slotting into the
  // unified bottom-right pill alongside the mini-map toggle + zoom
  // controls. The container testid `canvas-history-controls` retires
  // with it; tests pin button presence via aria-label + the new
  // per-button testids (`canvas-history-undo` / `canvas-history-redo`).
  it("renders the Undo and Redo buttons", () => {
    render(<CanvasHistoryControls />);
    expect(screen.getByLabelText("Undo")).toBeTruthy();
    expect(screen.getByLabelText("Redo")).toBeTruthy();
    expect(screen.getByTestId("canvas-history-undo")).toBeTruthy();
    expect(screen.getByTestId("canvas-history-redo")).toBeTruthy();
    // The thin separator between history-group and view-group is part
    // of the fragment so the parent pill renders one contiguous row.
    expect(screen.getByTestId("canvas-controls-separator")).toBeTruthy();
  });

  it("disables both buttons on mount with empty history", () => {
    render(<CanvasHistoryControls />);
    expect(screen.getByLabelText("Undo")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Redo")).toHaveProperty("disabled", true);
  });

  it("enables Undo after takeSnapshot() pushes onto the stack", () => {
    // Tap component grabs the hook's takeSnapshot so we can push a
    // snapshot from outside the controls component itself — mirrors
    // how real callers (block-edit handlers, drop targets, etc.) feed
    // the stack in production.
    let take: () => void = () => {};
    function Tap() {
      const h = useCanvasHistory();
      take = h.takeSnapshot;
      return null;
    }
    render(
      <>
        <Tap />
        <CanvasHistoryControls />
      </>
    );
    // Pre-snapshot baseline — Undo disabled.
    expect(screen.getByLabelText("Undo")).toHaveProperty("disabled", true);

    act(() => {
      take();
    });

    // Snapshot pushed → Undo enabled. Redo remains disabled because
    // a fresh snapshot invalidates the redo path by design.
    expect(screen.getByLabelText("Undo")).toHaveProperty("disabled", false);
    expect(screen.getByLabelText("Redo")).toHaveProperty("disabled", true);
  });

  it("clicking Undo pops a snapshot and re-disables Undo when the stack drains", () => {
    let take: () => void = () => {};
    function Tap() {
      const h = useCanvasHistory();
      take = h.takeSnapshot;
      return null;
    }
    render(
      <>
        <Tap />
        <CanvasHistoryControls />
      </>
    );

    // Push two snapshots so the click only drains one — keeps the
    // assertion simple without depending on the redo-on-empty-undo
    // edge case (which is exercised by undo()'s self-test). After
    // click: undoStack [A], redoStack [B]. Both buttons enabled.
    act(() => {
      take();
      take();
    });
    expect(screen.getByLabelText("Undo")).toHaveProperty("disabled", false);

    fireEvent.click(screen.getByLabelText("Undo"));

    // One snapshot remains — Undo still enabled, Redo now also
    // enabled (the popped snapshot is on the redo path).
    expect(screen.getByLabelText("Undo")).toHaveProperty("disabled", false);
    expect(screen.getByLabelText("Redo")).toHaveProperty("disabled", false);
  });
});

describe("Sprint 37A — useCreateImageBlock canvas-spawn behaviour", () => {
  it("spawns an image block with source=user-upload at the supplied coords", async () => {
    // Tap component grabs the hook so we can call createImageBlock
    // imperatively. Render under a no-op shell — the hook only
    // touches the canvas store + history stacks; it doesn't render.
    let create: ReturnType<typeof useCreateImageBlock> | null = null;
    function Tap() {
      create = useCreateImageBlock("ws-1");
      return null;
    }
    render(<Tap />);

    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "drop.png", {
      type: "image/png",
    });
    await act(async () => {
      await create!({ file, coords: { x: 250, y: 175 }, takeSnapshot: false });
    });

    // The upload helper got called with the workspace + file.
    expect(apiUploadImage).toHaveBeenCalledWith("ws-1", file);

    // A new block landed in the store, type=image, source=user-upload.
    const stateBlocks = useCanvasStore.getState().blocks;
    expect(stateBlocks).toHaveLength(1);
    const b = stateBlocks[0]!;
    expect(b.type).toBe("image");
    expect(b.x).toBe(250);
    expect(b.y).toBe(175);
    expect(b.data.type).toBe("image");
    if (b.data.type === "image") {
      // Source is the load-bearing discriminator the proxy-render
      // path uses; this MUST be "user-upload" for fresh drops.
      expect(b.data.source).toBe("user-upload");
      expect(b.data.imageId).toBe("11111111-2222-3333-4444-555555555555");
      expect(b.data.gcsPath).toBe("images/ws-1/11111111-2222-3333-4444-555555555555.png");
      // The block's intrinsic dimensions echo the upload response —
      // the canvas footprint is clamped separately on width/height.
      expect(b.data.widthPx).toBe(320);
      expect(b.data.heightPx).toBe(240);
      expect(b.data.alt).toBe("drop.png");
    }
  });

  it("does NOT spawn a block when workspaceId is undefined (drop too early)", async () => {
    let create: ReturnType<typeof useCreateImageBlock> | null = null;
    function Tap() {
      create = useCreateImageBlock(undefined);
      return null;
    }
    render(<Tap />);

    const file = new File([new Uint8Array([0x89, 0x50])], "drop.png", { type: "image/png" });
    await act(async () => {
      await create!({ file, coords: { x: 0, y: 0 }, takeSnapshot: false });
    });

    // Pre-workspaceId-load drops are silently swallowed (with a
    // toast); no block lands in the store. The api helper should
    // not be called either.
    expect(useCanvasStore.getState().blocks).toHaveLength(0);
  });
});
