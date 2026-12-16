"use client";

/**
 * Sprint 37 — Doc tab keyboard shortcuts.
 *
 * Bindings:
 *   - Ctrl+Alt+1..9         → activate the Nth open doc tab (1-indexed).
 *                             Tabs are ordered by `openTabs` insertion
 *                             order, matching the visual strip in DocTabs.
 *   - Ctrl+Alt+PageDown     → activate the next tab (wraps).
 *   - Ctrl+Alt+PageUp       → activate the previous tab (wraps).
 *   - Ctrl+Alt+W            → close the active doc tab.
 *
 * Why Ctrl+Alt (not Cmd / pure Ctrl):
 *   - Ctrl+Tab and Ctrl+W are taken by every browser for tab navigation;
 *     reusing them would either lose the binding (browser wins) or
 *     hijack tab close (user-hostile).
 *   - Ctrl+Alt+Tab is a Windows system shortcut (the task switcher) and never reaches the page, so the next and
 *     previous tab are PageDown and PageUp. macOS users on Chrome map Ctrl→⌘ via
 *     `ctrlKey || metaKey` here so Cmd+Alt+1 etc. also work — that's
 *     the JS-level event shape, no platform branching needed.
 *   - The "W" choice mirrors Ctrl+W's mental model ("close the active
 *     thing") without conflicting with the browser binding because of
 *     the Alt modifier.
 *
 * Discoverability: the next, previous and close commands are in the shared commands list, so the Ctrl+K palette
 * (command-palette.tsx) shows them, and the shortcuts help ("?") lists them all.
 *
 * Safety: skips when an editable surface has focus (textarea / input /
 * contenteditable) so typing inside the Moe input or a Tiptap block
 * doesn't trigger tab navigation. The Ctrl+Alt prefix is uncommon
 * enough in editor surfaces that this guard rarely fires anyway.
 */

import { useEffect } from "react";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "INPUT") return true;
  if (el.tagName === "TEXTAREA") return true;
  if (el.isContentEditable) return true;
  return false;
}

/** Activates the next (1) or previous (-1) doc tab, wrapping. With none active it opens the first (or the last). */
export function stepDocTab(direction: 1 | -1): void {
  const ws = useWorkspaceStore.getState();
  const tabs = ws.openTabs;
  if (tabs.length === 0) return;
  const activeId = useDocumentStore.getState().activeDocumentId;
  const currentIdx = activeId ? tabs.findIndex((t) => t.docId === activeId) : -1;
  const nextIdx =
    currentIdx === -1
      ? direction === 1
        ? 0
        : tabs.length - 1
      : (currentIdx + direction + tabs.length) % tabs.length;
  const target = tabs[nextIdx];
  if (target) ws.activateTabAndOpenPane(target.docId);
}

/** Closes the active doc tab. Does nothing unless the active document has a tab. */
export function closeActiveDocTab(): boolean {
  const activeId = useDocumentStore.getState().activeDocumentId;
  const ws = useWorkspaceStore.getState();
  if (!activeId || !ws.openTabs.some((t) => t.docId === activeId)) return false;
  ws.closeTab(activeId);
  return true;
}

export function useDocTabShortcuts() {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Ctrl+Alt prefix (or Cmd+Alt on macOS). Both modifiers required.
      if (!(e.ctrlKey || e.metaKey)) return;
      if (!e.altKey) return;

      // Skip when an editable surface has focus so typing inside Moe /
      // canvas blocks / doc title fields isn't hijacked. The Ctrl+Alt
      // prefix is uncommon in editor surfaces so this rarely matters,
      // but the guard is cheap.
      if (isEditableTarget(e.target)) return;

      const ws = useWorkspaceStore.getState();
      const tabs = ws.openTabs;
      if (tabs.length === 0) return;

      // Ctrl+Alt+W — close the active doc tab. Only fires when a doc is actually active; otherwise the binding
      // no-ops so the user doesn't get a "huh, nothing happened" with a phantom close.
      if (e.key === "w" || e.key === "W") {
        if (closeActiveDocTab()) e.preventDefault();
        return;
      }

      // Ctrl+Alt+PageDown / PageUp — next and previous tab (Ctrl+Alt+Tab is Windows' own).
      if (e.key === "PageDown" || e.key === "PageUp") {
        e.preventDefault();
        stepDocTab(e.key === "PageDown" ? 1 : -1);
        return;
      }

      // Ctrl+Alt+1..9 — jump to the Nth tab. `e.key` carries the
      // literal digit even with Alt held (unlike e.code which gives
      // "Digit1"). Out-of-range indices silently no-op so analysts
      // who reflex-press Ctrl+Alt+9 with three tabs open don't see
      // an error — they just stay where they are.
      if (e.key >= "1" && e.key <= "9") {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < 0 || idx >= tabs.length) return;
        e.preventDefault();
        ws.activateTabAndOpenPane(tabs[idx].docId);
        return;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
