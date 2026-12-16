"use client";

/**
 * One "came back" moment per tab. Coming back to a tab fires both `focus` and `visibilitychange`, and a person who
 * switches windows all day fires them dozens of times an hour; every reader that listened to that pair on its own
 * (the open chat, check-outs, Team, the Shared list, file jobs) re-read on each one. Here the pair becomes one event,
 * and it fires only when the tab was away for AWAY_MS or more, at most once per MIN_GAP_MS:
 *
 * - away starts at the first `blur` or hidden, whichever comes first, and ends at the first `focus` or visible;
 * - the first return after AWAY_MS fires the subscribers once; the second event of the pair finds nothing away.
 *
 * A tab that never left (no blur, never hidden) never fires: the readers load on mount on their own.
 */

import { useEffect, useRef } from "react";

/** Away for less than this: nothing can have moved that a re-read needs to catch. */
export const AWAY_MS = 30_000;
/** At most one came-back per this long, per tab. */
export const MIN_GAP_MS = 60_000;

type Listener = () => void;

const listeners = new Set<Listener>();
let awayAt: number | null = null;
let lastFiredAt = Number.NEGATIVE_INFINITY;
let wired = false;

/** Whether a return at `now` counts as came back (pure; the tests share it). */
export function shouldFire(
  now: number,
  away: number | null,
  lastFired: number,
  visible: boolean
): boolean {
  if (!visible || away === null) return false;
  return now - away >= AWAY_MS && now - lastFired >= MIN_GAP_MS;
}

function goneAway() {
  if (awayAt === null) awayAt = Date.now();
}

function back() {
  if (document.visibilityState === "hidden") return;
  const now = Date.now();
  const fire = shouldFire(now, awayAt, lastFiredAt, true);
  awayAt = null;
  if (!fire) return;
  lastFiredAt = now;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // One reader's failure is not the others'.
    }
  }
}

function wire() {
  if (wired || typeof window === "undefined" || typeof document === "undefined") return;
  wired = true;
  window.addEventListener("blur", goneAway);
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") goneAway();
    else back();
  });
}

/** Call `fn` each time this tab comes back (see above). Returns the unsubscribe. */
export function onCameBack(fn: Listener): () => void {
  wire();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The hook form: `fn` runs on each came-back while `enabled`. The latest `fn` is the one called. */
export function useCameBack(fn: Listener, enabled = true): void {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  useEffect(() => {
    if (!enabled) return;
    return onCameBack(() => latest.current());
  }, [enabled]);
}

/** Tests only: forget away and the last fire (the DOM listeners stay; they read this state). */
export function resetCameBackForTests(): void {
  awayAt = null;
  lastFiredAt = Number.NEGATIVE_INFINITY;
}
