"use client";

/**
 * Top bar B (4 Nov 2026): the panel toggles a person has hidden from the bar ("Hide from the bar"), undone by "Show
 * all panels" in the account menu. A hidden panel still opens by its keyboard shortcut.
 *
 * Kept the way the app keeps every other per-person UI choice: localStorage, read and written inside try/catch (the
 * workspace store's widths and modes, lib/collab/shared.ts's per-person "seen" list). The key carries the signed-in
 * account's id, as the Shared list's "seen" key does, so two people sharing a browser keep their own bars. It is per
 * browser: another browser or device starts with every panel showing.
 */

import { create } from "zustand";

/** The five panel toggles, in the bar's order. */
const BAR_PANELS = ["moe", "documents", "canvas", "data", "sources"] as const;
export type BarPanel = (typeof BAR_PANELS)[number];

const keyFor = (userId: string) => `blitz:bar-hidden-panels-v1:${userId}`;

function read(userId: string): BarPanel[] {
  try {
    const raw = window.localStorage.getItem(keyFor(userId));
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? BAR_PANELS.filter((p) => v.includes(p)) : [];
  } catch {
    return [];
  }
}

function write(userId: string, hidden: BarPanel[]) {
  try {
    if (hidden.length) window.localStorage.setItem(keyFor(userId), JSON.stringify(hidden));
    else window.localStorage.removeItem(keyFor(userId));
  } catch {
    // Storage blocked (a private window): the choice holds for this visit only.
  }
}

interface BarPanelsState {
  userId: string | null;
  hidden: BarPanel[];
  /** Reads this person's choice; called when the signed-in account is known (or changes). */
  load: (userId: string | null) => void;
  hide: (panel: BarPanel) => void;
  showAll: () => void;
}

export const useBarPanels = create<BarPanelsState>()((set, get) => ({
  userId: null,
  hidden: [],
  load: (userId) => {
    if (get().userId === userId) return;
    set({ userId, hidden: userId && typeof window !== "undefined" ? read(userId) : [] });
  },
  hide: (panel) => {
    const { userId, hidden } = get();
    if (hidden.includes(panel)) return;
    const next = BAR_PANELS.filter((p) => p === panel || hidden.includes(p));
    if (userId) write(userId, next);
    set({ hidden: next });
  },
  showAll: () => {
    const { userId } = get();
    if (userId) write(userId, []);
    set({ hidden: [] });
  },
}));
