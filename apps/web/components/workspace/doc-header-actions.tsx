"use client";

/**
 * The open document's own buttons (a deck's Edit / Done and Versions, a simplesheet's Versions), at the right end of
 * the document tab strip (doc-tabs.tsx) instead of on a full-width bar of their own under it: the document starts a
 * row higher.
 *
 * The strip renders the slot; the viewer renders its buttons through `DocHeaderActions`, which portals them there,
 * so they keep the viewer's own state and handlers. Only the tab on screen passes `active`: the strip shows one
 * document's buttons. Outside the document panel (no strip mounted) they sit on a small right-aligned row instead.
 */

import { useCallback, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

const useSlot = create<{ el: HTMLElement | null; set: (el: HTMLElement | null) => void }>()(
  (set) => ({ el: null, set: (el) => set({ el }) })
);

/** The strip's end: where the active document's buttons land. */
export function DocHeaderActionsSlot() {
  const setSlot = useSlot((s) => s.set);
  const mine = useRef<HTMLElement | null>(null);
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) {
        mine.current = el;
        setSlot(el);
      } else if (useSlot.getState().el === mine.current) {
        // Only clear the slot if it is still ours (a remount may have registered a new one first).
        mine.current = null;
        setSlot(null);
      }
    },
    [setSlot]
  );
  return (
    <div
      ref={ref}
      data-testid="doc-header-actions"
      className="flex shrink-0 items-center gap-1.5"
    />
  );
}

export function DocHeaderActions({ active, children }: { active: boolean; children: ReactNode }) {
  const el = useSlot((s) => s.el);
  if (!active) return null;
  if (el) return createPortal(children, el);
  return (
    <div
      data-testid="doc-header-actions-inline"
      className="flex shrink-0 items-center justify-end gap-1.5 border-b border-paper-parchment px-3 py-1"
    >
      {children}
    </div>
  );
}
