"use client";

/**
 * Collaboration S2: one busy state for the whole app. When the API refuses a request because the person has asked too
 * often (`error: "rate_limited"`, see apps/api/src/lib/rate-limit-buckets.ts), `apiFetch` records until when the
 * server asked us to wait. One shell line reads it (components/shell/busy-line.tsx), and the reads that retry
 * (lib/api-read.ts) wait for it. Nothing else changes on screen: readers keep what they already show.
 */

import { create } from "zustand";

/** When the server gives no wait, this long (ms). */
export const BUSY_FALLBACK_MS = 20_000;
/** Never wait longer than this for one refusal (the windows are one minute). */
export const BUSY_MAX_MS = 60_000;

interface BusyState {
  /** Epoch ms the server asked us to wait until; null when not busy. */
  until: number | null;
  /** A refusal arrived: wait `ms` (the later of this and any wait already running). */
  markBusy: (ms: number | null | undefined) => void;
  clear: () => void;
}

export const useBusyStore = create<BusyState>()((set, get) => ({
  until: null,
  markBusy: (ms) => {
    const wait = Math.min(Math.max(ms ?? BUSY_FALLBACK_MS, 0), BUSY_MAX_MS);
    const until = Date.now() + wait;
    const cur = get().until;
    // Several refusals in one burst set it once: only a later end moves it.
    if (cur !== null && cur >= until) return;
    set({ until });
  },
  clear: () => set({ until: null }),
}));

/** Ms left until the server's wait ends (0 when not busy). */
export function busyMsLeft(now = Date.now()): number {
  const until = useBusyStore.getState().until;
  return until === null ? 0 : Math.max(0, until - now);
}
