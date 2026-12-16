// @vitest-environment jsdom

/**
 * FIXES-AUDIT-2026-07-10 PR 6 — canvasHidden keyboard-guard coverage.
 *
 * #647 added a `canvasHidden` gate (fullScreenEditor || !canvasVisible) to
 * canvas-area.tsx's window-level keydown handlers AND onBeforeDelete, so a
 * backgrounded canvas (doc panel foreground / full-screen editor) never
 * mutates blocks from stray keystrokes that land on `window`/`document`
 * instead of the doc's own surface — React Flow's own listeners keep
 * firing even while the pane sits at `display:none` (the comment at
 * canvas-area.tsx ~L1300 spells out why: the ReactFlow instance stays
 * mounted so its viewport survives a panel toggle). Neither guard had a
 * test; this file pins two of them:
 *
 *   - (C3) no bare "D" duplicate: the canvas has no single-letter
 *     shortcut, so D on a selected block never clones it.
 *   - onBeforeDelete (canvas-area.tsx ~L1298-1316): canvasHidden =>
 *     returns false, the selected node survives a Delete keydown.
 *
 * Full-mount rationale: both guards close over `selectedNodes`, local
 * React state populated only through React Flow's real onSelectionChange
 * wiring — there's no seam to inject a "selected" node without actually
 * clicking a rendered React Flow node. This file renders the full
 * `<CanvasArea>` (as its real caller, app/(app)/workspace/[id]/page.tsx,
 * does — wrapped in a ReactFlowProvider) with one seeded text block,
 * clicks the block to select it, then fires the keydown.
 *
 * A plain click on the node IS xyflow's real selection path: onClick is
 * wired directly to `onSelectNodeHandler`, which calls `handleNodeClick`
 * synchronously whenever `nodeDragThreshold > 0` (default is 1) —
 * dragging isn't required to select a node. See
 * node_modules/@xyflow/react's NodeWrapper (`onSelectNodeHandler`) and
 * `handleNodeClick`.
 *
 * Each guard gets a negative test (canvasHidden=true — the regression
 * this PR restores coverage for) AND a sanity-check positive test
 * (canvasHidden=false — proves the click-to-select + keydown wiring is
 * real, so the negative test isn't vacuously true).
 *
 * `useCanvasStore`'s `workspaceId` is deliberately left unset (matches
 * the existing canvas-area.test.tsx precedent): `addBlock`/`removeBlock`
 * schedule a real 2s-debounced `saveCanvas()` via `markDirty()`, which
 * calls `apiFetch` — but `saveCanvas()` no-ops without a workspaceId, so
 * the debounced timer (which outlives the test) never hits the network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import type { CanvasBlock } from "@simplesurface/shared";

import { CanvasArea } from "../canvas-area";
import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

// xyflow's NodeRenderer observes each node's box with a real
// ResizeObserver; jsdom doesn't implement it. Mirrors the shim in
// components/canvas/nodes/__tests__/chart-block-node.test.tsx.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const NOW = "2026-07-10T00:00:00.000Z";
const BLOCK_ID = "block-1";

function makeTextBlock(): CanvasBlock {
  return {
    id: BLOCK_ID,
    type: "text",
    x: 100,
    y: 100,
    width: 320,
    height: 160,
    data: { type: "text", content: "<p>hello</p>" },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function renderCanvas() {
  useCanvasStore.setState({
    blocks: [makeTextBlock()],
    connections: [],
    pendingFocusBlockId: null,
  });
  return render(
    <ReactFlowProvider>
      <CanvasArea workspaceName="Test WS" workspaceId="ws-1" />
    </ReactFlowProvider>
  );
}

/**
 * Click the seeded block to drive it through xyflow's real selection
 * path, which round-trips through canvas-area's own
 * onNodesChange/onSelectionChange wiring and lands in its local
 * `selectedNodes` state — the same state both guards under test close
 * over. See the file-header comment for why a plain click suffices.
 */
function selectBlock() {
  fireEvent.click(screen.getByTestId(`rf__node-${BLOCK_ID}`));
}

beforeEach(() => {
  // jsdom doesn't implement scrollIntoView; some block node children
  // (e.g. Tiptap-backed text block) may reach for it on mount/focus.
  Element.prototype.scrollIntoView = vi.fn();
  useWorkspaceStore.setState({
    fullScreenEditor: false,
    canvasVisible: true,
    docPanelOpen: false,
    moePanelOpen: false,
  });
});

afterEach(() => {
  cleanup();
  useCanvasStore.setState({ blocks: [], connections: [], pendingFocusBlockId: null });
});

describe("canvas-area — canvasHidden guards (#647, FIXES-AUDIT-2026-07-10 PR 6)", () => {
  describe("no single-letter shortcut (C3)", () => {
    it("pressing D with a block selected and its editor closed does not duplicate it", () => {
      renderCanvas();
      selectBlock();
      expect(screen.getByTestId(`rf__node-${BLOCK_ID}`).className).toContain("selected");

      fireEvent.keyDown(document, { key: "d", code: "KeyD" });
      fireEvent.keyDown(window, { key: "D", code: "KeyD" });

      expect(useCanvasStore.getState().blocks).toHaveLength(1);
    });
  });

  describe("onBeforeDelete", () => {
    // `handleBeforeDelete` is async (canvas-area.tsx ~L1298) and ReactFlow's
    // own delete pipeline is itself two ticks removed from the keydown (a
    // useKeyPress state flip, then a SEPARATE effect that calls
    // `deleteElements`, which awaits `onBeforeDelete` before mutating) — so
    // the store update lands after at least one microtask past the
    // synchronous `fireEvent.keyDown` call. `waitFor` settles that instead
    // of asserting on a pre-settled read (which is how the "sanity check"
    // below silently asserted a false positive before this fix — deletion
    // hadn't happened YET, not "was blocked").
    it("the selected block survives a Delete keydown when canvasHidden is true", async () => {
      renderCanvas();
      selectBlock();
      act(() => {
        useWorkspaceStore.setState({ canvasVisible: false });
      });

      fireEvent.keyDown(document, { key: "Backspace", code: "Backspace" });

      // Give the (blocked) async chain a chance to settle, then assert the
      // steady state — there's no positive event to await here since
      // nothing should happen.
      await new Promise((r) => setTimeout(r, 50));
      const blocks = useCanvasStore.getState().blocks;
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.id).toBe(BLOCK_ID);
    });

    it("sanity check — deletes the selected block on Delete when the canvas is visible", async () => {
      renderCanvas();
      selectBlock();

      fireEvent.keyDown(document, { key: "Backspace", code: "Backspace" });

      await waitFor(() => {
        expect(useCanvasStore.getState().blocks).toHaveLength(0);
      });
    });
  });
});

/**
 * Sprint M3-C (Bundle F) — `docHasFocus` side-by-side gate.
 *
 * `canvasHidden` alone is `false` in the Sprint 41 side-by-side layout
 * (canvas + doc panel both visible: `docPanelOpen && canvasVisible &&
 * !fullScreenEditor`), so the guards above don't cover the case this
 * gate exists for: the doc pane is the one the user last clicked into,
 * but the canvas keeps mutating on keystrokes that landed on
 * `document`/`window` because focus never actually reached the
 * cross-origin OnlyOffice iframe (see onlyoffice-editor.tsx's
 * shouldHaveFocus). `activePane` — set on pointerdown by canvas-area.tsx
 * / doc-panel.tsx — is the click-driven signal `docHasFocus` reads;
 * this file flips it directly (as the doc panel's pointerdown handler
 * would) rather than mounting the real DocPanel/OnlyOffice iframe stack.
 */
describe("canvas-area — docHasFocus side-by-side gate (Sprint M3-C, Bundle F)", () => {
  beforeEach(() => {
    // Side-by-side: both panes visible, doc panel foreground carries no
    // meaning on its own here — activePane is what the tests below flip.
    useWorkspaceStore.setState({
      fullScreenEditor: false,
      canvasVisible: true,
      docPanelOpen: true,
      activePane: "canvas",
    });
  });

  it("onBeforeDelete: the selected block survives Delete when the doc pane is active side-by-side", async () => {
    renderCanvas();
    selectBlock();
    act(() => {
      useWorkspaceStore.setState({ activePane: "doc" });
    });

    fireEvent.keyDown(document, { key: "Backspace", code: "Backspace" });

    await new Promise((r) => setTimeout(r, 50));
    const blocks = useCanvasStore.getState().blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.id).toBe(BLOCK_ID);
  });

  it('clicking back into the canvas root restores activePane to "canvas"', () => {
    renderCanvas();
    useWorkspaceStore.setState({ activePane: "doc" });

    fireEvent.pointerDown(screen.getByTestId("canvas-container"));

    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
  });

  // Issue #28 — a second, unguarded `window.addEventListener("paste", ...)`
  // in app/(app)/workspace/[id]/page.tsx (now removed — it duplicated this
  // component's own paste handling, minus the docHasFocus gate) created a
  // canvas block on every paste regardless of which pane had focus. Live
  // verification against a real OnlyOffice doc caught it: the doc pane was
  // genuinely focused, activePane correctly read "doc", yet a block still
  // landed on canvas — from the second listener, not this one. Pin this
  // component's own paste handler directly so a reintroduced second paste
  // listener (here or anywhere else) has to defeat this assertion, not just
  // avoid this file.
  //
  // Uses TSV plain text (not bare prose) — parseClipboardToBlocks
  // deliberately returns [] for unstructured prose (block-clipboard.ts
  // "avoid the paste-a-paragraph-get-a-weird-table footgun" lock), so bare
  // prose would create nothing regardless of gating and the test would be
  // vacuous. TSV is real structured content this handler does turn into a
  // block, so a passing negative case here means the docHasFocus gate
  // itself stopped it.
  function tsvPasteEvent(): ClipboardEvent {
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste, "clipboardData", {
      value: {
        items: [],
        getData: (type: string) => (type === "text/plain" ? "col1\tcol2\nval1\tval2" : ""),
      },
    });
    return paste;
  }

  it("paste creates no canvas block when the doc pane is active side-by-side", () => {
    renderCanvas();
    act(() => {
      useWorkspaceStore.setState({ activePane: "doc" });
    });

    act(() => {
      window.dispatchEvent(tsvPasteEvent());
    });

    expect(useCanvasStore.getState().blocks).toHaveLength(1);
  });

  it("sanity check — paste still creates a canvas block when the canvas pane is active", () => {
    renderCanvas();
    // activePane stays "canvas" from beforeEach.

    act(() => {
      window.dispatchEvent(tsvPasteEvent());
    });

    expect(useCanvasStore.getState().blocks).toHaveLength(2);
  });
});
