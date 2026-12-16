// @vitest-environment jsdom

/**
 * Collab S1 (quiet tabs): focus and visibilitychange become one "came back" event, fired only after the tab was away
 * for AWAY_MS or more, and at most once per MIN_GAP_MS.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AWAY_MS,
  MIN_GAP_MS,
  onCameBack,
  resetCameBackForTests,
  shouldFire,
} from "@/lib/use-came-back";

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  resetCameBackForTests();
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const blur = () => window.dispatchEvent(new Event("blur"));
const focus = () => window.dispatchEvent(new Event("focus"));
const hide = () => {
  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
};
const show = () => {
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
};
/** A real return: the tab goes hidden and the window blurs, then both come back. */
const awayFor = (ms: number) => {
  hide();
  blur();
  vi.advanceTimersByTime(ms);
  show();
  focus();
};

describe("shouldFire", () => {
  it("needs a visible tab, an away start, AWAY_MS away and MIN_GAP_MS since the last fire", () => {
    const now = 1_000_000;
    expect(shouldFire(now, now - AWAY_MS, Number.NEGATIVE_INFINITY, true)).toBe(true);
    expect(shouldFire(now, now - AWAY_MS + 1, Number.NEGATIVE_INFINITY, true)).toBe(false);
    expect(shouldFire(now, null, Number.NEGATIVE_INFINITY, true)).toBe(false);
    expect(shouldFire(now, now - AWAY_MS, Number.NEGATIVE_INFINITY, false)).toBe(false);
    expect(shouldFire(now, now - AWAY_MS, now - MIN_GAP_MS + 1, true)).toBe(false);
    expect(shouldFire(now, now - AWAY_MS, now - MIN_GAP_MS, true)).toBe(true);
  });
});

describe("onCameBack", () => {
  it("one return (visibilitychange and focus both fire) after a long time away fires once", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    awayFor(AWAY_MS + 1_000);
    expect(fn).toHaveBeenCalledTimes(1);
    off();
  });

  it("a short look away fires nothing", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    awayFor(5_000);
    expect(fn).not.toHaveBeenCalled();
    off();
  });

  it("a focus with no blur or hide before it (the tab never left) fires nothing", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    vi.advanceTimersByTime(10 * 60_000);
    focus();
    show();
    expect(fn).not.toHaveBeenCalled();
    off();
  });

  it("20 focus and visibility events in 10 s fire at most once", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    // Away for long enough first, so the burst can fire at all.
    hide();
    blur();
    vi.advanceTimersByTime(AWAY_MS + 1_000);
    for (let i = 0; i < 10; i += 1) {
      show();
      focus();
      vi.advanceTimersByTime(500);
      hide();
      blur();
      vi.advanceTimersByTime(500);
    }
    show();
    focus();
    expect(fn).toHaveBeenCalledTimes(1);
    off();
  });

  it("at most once a minute, however long each time away", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    awayFor(AWAY_MS + 1_000); // fires
    awayFor(AWAY_MS + 1_000); // 31 s after the last fire: too soon
    expect(fn).toHaveBeenCalledTimes(1);
    awayFor(AWAY_MS + 1_000); // 62 s after: fires
    expect(fn).toHaveBeenCalledTimes(2);
    off();
  });

  it("only hidden (no blur) counts as away; only blur (another window in front) does too", () => {
    const fn = vi.fn();
    const off = onCameBack(fn);
    hide();
    vi.advanceTimersByTime(AWAY_MS);
    show();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MIN_GAP_MS);
    blur();
    vi.advanceTimersByTime(AWAY_MS);
    focus();
    expect(fn).toHaveBeenCalledTimes(2);
    off();
  });

  it("unsubscribed readers are not called; one reader's throw does not stop the next", () => {
    const gone = vi.fn();
    const throws = vi.fn(() => {
      throw new Error("boom");
    });
    const after = vi.fn();
    const offGone = onCameBack(gone);
    const offThrows = onCameBack(throws);
    const offAfter = onCameBack(after);
    offGone();
    awayFor(AWAY_MS);
    expect(gone).not.toHaveBeenCalled();
    expect(throws).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    offThrows();
    offAfter();
  });
});
