"use client";

/**
 * Full-screen editor keyboard shortcuts: Cmd/Ctrl+Shift+Enter toggles,
 * Esc leaves.
 *
 * S4 (D16) — these used to live in `canvas-area.tsx`. That put the only
 * way out of full-screen inside the surface full-screen exists to hide:
 * the workspace page mounts CanvasArea only when `canvasVisible` is
 * true, and the focus rule turns the canvas off whenever Moe and a
 * document share the row — which is the ordinary state an analyst
 * expands a tab from. In that state the listener was not mounted, so Esc
 * did nothing and the shortcut couldn't put the mode ON either.
 *
 * The shortcut belongs to the workspace shell, not to the canvas, so
 * each shell mounts it once: the workspace page for the real app, the
 * app-replica client for the public demo (which gates the toggle behind
 * its paywall instead of performing it). Exactly one listener per shell
 * — the canvas no longer registers one.
 */

import { useEffect, useRef } from "react";
import { useWorkspaceStore } from "./workspace-store";

export interface FullScreenEditorShortcutOptions {
  /** Public demo — the toggle opens the gate instead of acting. */
  demoMode?: boolean;
  onDemoGate?: () => void;
}

export function useFullScreenEditorShortcuts({
  demoMode = false,
  onDemoGate,
}: FullScreenEditorShortcutOptions = {}): void {
  // Held in a ref so a caller passing an inline function (the demo does)
  // doesn't re-register the listener on every render.
  const gateRef = useRef(onDemoGate);
  gateRef.current = onDemoGate;

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable === true;

      // Toggle with Cmd/Ctrl+Shift+Enter. Fires even in an editable
      // surface — the three-key combo is explicit enough that it's not
      // accidental.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        if (demoMode) {
          gateRef.current?.();
          return;
        }
        useWorkspaceStore.getState().toggleFullScreenEditor();
        return;
      }

      // Esc leaves full-screen, but only when NOT typing — we don't want
      // a stray Esc in an editor to yank the analyst out. Esc inside the
      // OnlyOffice iframe never reaches this window at all, which is why
      // the active tab also carries a visible expand/minimise button.
      if (e.key === "Escape" && !inEditable) {
        const s = useWorkspaceStore.getState();
        if (s.fullScreenEditor) {
          e.preventDefault();
          s.setFullScreenEditor(false);
        }
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [demoMode]);
}
