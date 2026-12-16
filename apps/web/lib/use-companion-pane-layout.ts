"use client";

/**
 * S4 (C) — the live layout for a right-hand companion pane.
 *
 * Kept apart from `companion-pane-layout.ts` (which stays pure)
 * because the workspace store itself needs those pure helpers to
 * decide whether a companion needs the sidebar's width. Store → pure
 * module and hook → store + pure module; an import cycle either way
 * round would be a boot-order trap for a few lines saved.
 *
 * The pane passes its OWN live drag width in. It no longer has to
 * publish that width to the store: the pane is a flex column now, so
 * the work surface reflows through the layout engine rather than
 * through arithmetic anyone has to keep in step.
 */

import { useEffect, useMemo, useState } from "react";

import {
  COMPANION_SPECS,
  MOE_PANEL_DEFAULT_PX,
  SIDEBAR_COLLAPSED_PX,
  SIDEBAR_DEFAULT_PX,
  computeCompanionPaneLayout,
  readViewportWidth,
  type CompanionKind,
  type CompanionPaneLayout,
} from "./companion-pane-layout";
import { useWorkspaceStore } from "./workspace-store";

/**
 * Viewport width, tracked live. Starts at 0 on the server and before
 * the first effect — `computeCompanionPaneLayout` reads that as "no
 * room", i.e. the covering fallback, so the pre-measurement frame is
 * never worse than what shipped.
 */
function useViewportWidth(): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const read = () => setWidth(readViewportWidth());
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return width;
}

/**
 * The layout for one companion: whether it is a column in the row or
 * a covering drawer, how wide, and the bounds for its resize handle.
 *
 * `dragWidth` is the pane's own live drag state (null when nobody is
 * dragging). Everything else is a store value or the tracked viewport
 * width, so the mode and the resize clamp recompute on their own when
 * the window resizes or Moe / the sidebar open, close or settle.
 */
export function useCompanionPaneLayout(
  which: CompanionKind,
  dragWidth: number | null = null,
  moeDragWidth: number | null = null
): CompanionPaneLayout {
  const sourcePaneOpen = useWorkspaceStore((s) => s.sourcePaneOpen);
  const activeSourceId = useWorkspaceStore((s) => s.activeSourceId);
  const dataPanelOpen = useWorkspaceStore((s) => s.dataPanelOpen);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const moePanelOpen = useWorkspaceStore((s) => s.moePanelOpen);
  const moePanelWidth = useWorkspaceStore((s) => s.moePanelWidth);
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  const sourceWidth = useWorkspaceStore((s) => s.sourcePaneWidth);
  const dataWidth = useWorkspaceStore((s) => s.dataPanelWidth);
  const viewportWidth = useViewportWidth();

  const showing = which === "source" ? sourcePaneOpen || activeSourceId !== null : dataPanelOpen;
  const persistedWidth = which === "source" ? sourceWidth : dataWidth;

  return useMemo(
    () =>
      computeCompanionPaneLayout({
        spec: COMPANION_SPECS[which],
        showing,
        requestedWidth: dragWidth ?? persistedWidth,
        viewportWidth,
        sidebarWidth: sidebarCollapsed
          ? SIDEBAR_COLLAPSED_PX
          : (sidebarWidth ?? SIDEBAR_DEFAULT_PX),
        moePanelOpen,
        moeRequestedWidth: moeDragWidth ?? moePanelWidth,
        fullScreenEditor,
      }),
    [
      which,
      showing,
      dragWidth,
      persistedWidth,
      sidebarCollapsed,
      sidebarWidth,
      moePanelOpen,
      moePanelWidth,
      moeDragWidth,
      fullScreenEditor,
      viewportWidth,
    ]
  );
}

/**
 * Moe's side of the SAME computation.
 *
 * Moe's rendered width and the companion's mode are two answers to one
 * question — how the row divides — so they come from one call. Reading
 * them apart is what let a 683px Moe sit beside a reader squeezed to
 * 229px: the mode said "beside", the width said otherwise, and neither
 * was wrong about its own half.
 *
 * `clamped` is true only while the ceiling is actually biting, so the
 * resize handle can say why it stops where it does.
 */
export function useMoeRowLayout(moeDragWidth: number | null = null): {
  width: number;
  maxWidth: number;
  clamped: boolean;
} {
  const storedWidth = useWorkspaceStore((s) => s.moePanelWidth);
  const source = useCompanionPaneLayout("source", null, moeDragWidth);
  const data = useCompanionPaneLayout("data", null, moeDragWidth);
  // At most one companion is ever seated (the store keeps them
  // exclusive); whichever is, its minimum is what Moe yields to.
  const seated = source.mode === "beside" ? source : data.mode === "beside" ? data : null;
  const layout = seated ?? source;
  const requested = moeDragWidth ?? storedWidth ?? MOE_PANEL_DEFAULT_PX;
  return {
    width: layout.moeWidth,
    maxWidth: layout.moeMaxWidth,
    clamped: layout.moeWidth < requested,
  };
}
