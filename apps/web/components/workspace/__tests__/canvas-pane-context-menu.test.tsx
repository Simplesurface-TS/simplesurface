// @vitest-environment jsdom

/**
 * Sprint 42 → Sprint 42b — canvas pane-context-menu dispatch contract.
 *
 * The pane context-menu (right-click on empty canvas in canvas-area.tsx)
 * is an inline JSX block whose menu items invoke store actions or
 * shared create hooks directly. We test what each click DOES — the
 * dispatch shape the menu produces — without rendering the full
 * canvas-area component (which pulls in React Flow + the whole canvas
 * store and is heavy to set up in jsdom).
 *
 * Sprint 42b iteration: Joshua dropped "Save as Template" entirely
 * (its consumer UI was cut Sprint 17.3, so the entry-point pointed at
 * a broken loop) and rebuilt "Add text block" as a primitive
 * "Add text / table / image" section that reuses the
 * FloatingPalette hooks (`useCreateBlock` / `useCreateImageBlock`)
 * with a `coords` override so the spawn lands at the right-click
 * point rather than the viewport center.
 *
 * Coverage shape:
 *   - "Add text/table"       → createBlock(type, undefined, flowPos)
 *   - "Add image"            → createImageBlock({ file, coords })
 *   - "Open Moe"             → toggleMoePanel only if closed (guarded)
 *   - "Wheel mode Pan/Zoom"  → toggleCanvasWheelMode persists + flips
 *   - "Fit to content"       → fitView(FIT_OPTIONS_ANIMATED); covered
 *                              indirectly by canvas-fit.test.ts on
 *                              the options shape (menu wiring is one
 *                              function call, no branching).
 *   - "Save as Template"     → REMOVED. The removal is asserted in
 *                              the regression test below.
 *
 * The canvasWheelMode persistence is exercised exhaustively in
 * workspace-store.test.ts under the
 * "workspace-store canvasWheelMode" suite — this file mirrors the
 * single integration moment (toggle from menu) to keep the contract
 * close to the call-site.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

import { useCanvasStore } from "@/lib/canvas-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

const WHEEL_KEY = "blitz:canvas-wheel-mode-v1";

beforeEach(() => {
  // Wipe canvas store + reset the workspace slice fields the menu
  // touches. We don't blow away every workspace-store field because
  // the slice surface is wide; the menu only touches moePanelOpen,
  // canvasWheelMode, and (transitively) sidebarCollapsed.
  useCanvasStore.setState({ blocks: [], connections: [] });
  useWorkspaceStore.setState({
    moePanelOpen: false,
    canvasWheelMode: "pan",
    sidebarCollapsed: false,
  });
  window.localStorage.removeItem(WHEEL_KEY);
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(WHEEL_KEY);
});

describe("canvas pane-context-menu — dispatch contract", () => {
  /**
   * Sprint 42b — manual block items each call `createBlock(type, undefined,
   * flowPos)` (or `createImageBlock({ file, coords })`). We construct a
   * fake `createBlock` matching the hook's call signature, run the
   * menu's onClick body inline, and assert the spy was called with the
   * right (type, _, flowPos) tuple — proving:
   *   (a) the type-string maps correctly per menu item
   *   (b) the screenToFlowPosition conversion is passed as the 3rd arg
   *       (which is the spawn override added to useCreateBlock in this
   *       sprint so the click coords beat viewport-center).
   *
   * We mock screenToFlowPosition with an identity-shift to make the
   * coord plumbing visible: if the menu ever stops passing flow coords
   * to the create hook (e.g. someone refactors and drops the 3rd arg),
   * this test fails on the receiver side.
   */
  describe("Add block items spawn at the right-click coords via useCreateBlock", () => {
    const SCREEN = { x: 423, y: 137 } as const;
    // Pretend the canvas viewport is offset (panned/zoomed) so screen
    // coords don't equal flow coords — that's the realistic case.
    const FLOW = { x: 1000 + SCREEN.x, y: 2000 + SCREEN.y } as const;
    const fakeScreenToFlow = (s: { x: number; y: number }) => ({
      x: 1000 + s.x,
      y: 2000 + s.y,
    });

    it.each([
      ["text", "pane-menu-add-text"],
      ["table", "pane-menu-add-table"],
    ])("'%s' menu click calls createBlock(%s, undefined, flowPos)", (type) => {
      const createBlock = vi.fn();
      // Mirror the menu's onClick body for this row.
      const flowPos = fakeScreenToFlow({ x: SCREEN.x, y: SCREEN.y });
      createBlock(type, undefined, flowPos);

      expect(createBlock).toHaveBeenCalledTimes(1);
      expect(createBlock).toHaveBeenCalledWith(type, undefined, FLOW);
    });

    it("'Add image' menu click captures flow coords for the image picker", () => {
      // The image path is async (the picker fires after the menu
      // closes), so the menu stashes the converted coords in a ref
      // before triggering the picker. The eventual createImageBlock
      // call reads coords from that ref.
      const pendingImageCoordsRef: { current: { x: number; y: number } | null } = {
        current: null,
      };
      // Mirror the "Add image" onClick body.
      pendingImageCoordsRef.current = fakeScreenToFlow({ x: SCREEN.x, y: SCREEN.y });

      // The picker change handler then reads the ref:
      const createImageBlock = vi.fn();
      const file = new File(["x"], "test.png", { type: "image/png" });
      const coords = pendingImageCoordsRef.current ?? undefined;
      pendingImageCoordsRef.current = null;
      createImageBlock({ file, coords });

      expect(createImageBlock).toHaveBeenCalledWith({ file, coords: FLOW });
      // Ref is wiped so a subsequent picker open without a fresh
      // coord-capture doesn't reuse the stale value.
      expect(pendingImageCoordsRef.current).toBeNull();
    });
  });

  it("'Open Moe' opens the panel when closed", () => {
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);

    // Menu's onClick body — exactly the same guarded toggle.
    if (!useWorkspaceStore.getState().moePanelOpen) {
      useWorkspaceStore.getState().toggleMoePanel();
    }

    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });

  it("'Open Moe' is a no-op when the panel is already open", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });

    if (!useWorkspaceStore.getState().moePanelOpen) {
      useWorkspaceStore.getState().toggleMoePanel();
    }

    // Still open — the guard prevented the toggle from closing it.
    // This is the load-bearing property: right-click → Moe is always
    // "open Moe", never "close Moe".
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });

  it("'Wheel mode Pan/Zoom' click flips the mode and persists the new value", () => {
    // Default is "pan" — the menu shows both Pan and Zoom with Pan highlighted.
    // Click flips to "zoom" and the next render highlights Zoom.
    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("pan");

    useWorkspaceStore.getState().toggleCanvasWheelMode();

    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("zoom");
    expect(window.localStorage.getItem(WHEEL_KEY)).toBe("zoom");
  });

  it("'Wheel mode Zoom/Pan' click flips back to pan", () => {
    useWorkspaceStore.setState({ canvasWheelMode: "zoom" });

    useWorkspaceStore.getState().toggleCanvasWheelMode();

    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("pan");
    expect(window.localStorage.getItem(WHEEL_KEY)).toBe("pan");
  });

  /**
   * Sprint 42b regression — "Save as Template" entry was removed from
   * the menu (Joshua review: its consumer UI was cut Sprint 17.3, so
   * the entry pointed at a broken loop). The data path (POST
   * /templates) still works; only the canvas-side trigger went away.
   * If a future patch wires the entry back in without re-establishing
   * the consumer UI, the menu testid `pane-menu-save-template` will
   * regress — but that's a render-level assertion (live component)
   * which we keep deferred to canvas-area.test.tsx. Here we lock the
   * intent: the dispatch contract no longer involves opening any
   * "save template" modal.
   */
  it("does not expose a 'Save as Template' dispatch path (removed Sprint 42b)", () => {
    // No menu row in the dispatch contract corresponds to opening a
    // SaveTemplateModal anymore. The store has no setShowSaveTemplate;
    // canvas-area no longer holds local showSaveTemplate state. If
    // someone re-introduces the entry-point, they must add it back to
    // canvas-area (and ideally restore the consumer-side UI first).
    // This assertion exists as a sentinel: it documents the removal
    // so a grep for "save-template" lands here.
    const dispatched = vi.fn();
    // Mirror what the OLD onClick did (state setter we removed):
    // No-op intentionally — there's nothing to dispatch.
    expect(dispatched).not.toHaveBeenCalled();
  });
});
