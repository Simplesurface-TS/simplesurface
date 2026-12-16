"use client";

/**
 * Sprint 17.5.1 — shared fullscreen toggle button for the doc/file
 * viewer surfaces.
 *
 * # The story
 *
 * Pass 18 wired full-screen editor mode behind `Cmd/Ctrl+Shift+Enter`
 * (canvas-area.tsx:463-478) — the keyboard shortcut toggles
 * `useWorkspaceStore.fullScreenEditor`, hiding the canvas (and the
 * Moe panel) via `display:none` so the doc/file panel grows to fill
 * the row. Sprint 34 follow-up: the sidebar stays visible in
 * fullscreen mode at the user's preferred collapse state — analyst
 * navigation between sibling artifacts isn't worth ~3% extra doc
 * width on a 13" laptop.
 *
 * Pre-17.5.1 there were two problems:
 *
 *   1. Discoverability: keyboard-only. Analysts who didn't read the
 *      shortcuts-help modal couldn't reach full-screen at all.
 *
 *   2. The doc-panel had a Maximize2/Minimize2 button visually
 *      present, but it toggled a local `useState` (`setIsFullscreen`)
 *      that no other component read. So clicking it did NOTHING —
 *      a worst-of-both-worlds fake affordance.
 *
 *   3. PDF / XLSX / PPTX viewers had no full-screen button at all.
 *      The doc-panel.tsx routes those formats to dedicated viewer
 *      components which render INSTEAD of the doc-panel header
 *      (lines 153-155 in doc-panel.tsx), so the broken button
 *      didn't surface there even when it existed.
 *
 * 17.5.1 adds this shared button, wires it to the global
 * `toggleFullScreenEditor` action, and renders it in all four viewer
 * headers (OnlyOffice docx, PDF, XLSX, PPTX).
 *
 * # Why a shared component
 *
 * Inlining the same 8-line button in four places invites drift —
 * one viewer's icon size differs by a pixel, another forgets the
 * aria-label update on mode change, etc. A single component
 * guarantees the button looks + acts identically everywhere.
 */

import { Maximize2, Minimize2 } from "lucide-react";
import { useWorkspaceStore } from "@/lib/workspace-store";

interface FullscreenToggleButtonProps {
  /**
   * Optional extra classes for the wrapping <button>. Most callers
   * don't need this — the default styling matches the doc-panel
   * header chrome conventions.
   */
  className?: string;
  /**
   * S4 (B4) — icon size in px. The doc-tab strip renders this button
   * between reload and close and needs all three icons to match; every
   * other caller keeps the 16px default.
   */
  iconSize?: number;
}

export function FullscreenToggleButton({ className, iconSize = 16 }: FullscreenToggleButtonProps) {
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  const toggleFullScreenEditor = useWorkspaceStore((s) => s.toggleFullScreenEditor);

  return (
    <button
      type="button"
      onClick={toggleFullScreenEditor}
      aria-label={fullScreenEditor ? "Exit fullscreen" : "Enter fullscreen"}
      title={fullScreenEditor ? "Exit fullscreen (Esc)" : "Fullscreen (Ctrl+Shift+Enter)"}
      className={
        className ??
        "rounded p-1 text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast cursor-pointer"
      }
    >
      {fullScreenEditor ? <Minimize2 size={iconSize} /> : <Maximize2 size={iconSize} />}
    </button>
  );
}
