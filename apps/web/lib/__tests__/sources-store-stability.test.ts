// @vitest-environment jsdom

/**
 * Sprint 10.2 — `selectSessionEntry` must return a referentially-stable
 * value when the session doesn't exist in the cache.
 *
 * Regression: Sprint 5's implementation called `emptyEntry()` on every
 * selector invocation, allocating a fresh `{ sources, citations, ... }`
 * object each time. Zustand runs selectors through React's
 * `useSyncExternalStore`, which requires `getSnapshot` to return a
 * stable reference when the store hasn't changed. A fresh literal
 * breaks that invariant and React throws error #185 ("Maximum update
 * depth exceeded") on mount — the sources panel was dead on
 * every workspace page load.
 *
 * The tests below are deliberately blunt: assert `Object.is` equality
 * across calls with the null sessionId, across calls with a missing
 * sessionId, and after unrelated store mutations. If any regression
 * reverts to a per-call allocation, these fail fast.
 */

import { describe, expect, it, afterEach } from "vitest";
import { selectSessionEntry, useSourcesStore } from "../sources-store";

// Reset the store between cases so writes in one test don't leak.
afterEach(() => {
  useSourcesStore.setState({
    sessions: {},
    activeSessionId: null,
    filterArtifactId: null,
    filterArtifactType: null,
    searchQuery: "",
  });
});

describe("selectSessionEntry — snapshot stability (Sprint 10.2)", () => {
  it("returns the same reference on repeat calls with sessionId=null", () => {
    const state = useSourcesStore.getState();
    const a = selectSessionEntry(state, null);
    const b = selectSessionEntry(state, null);
    expect(Object.is(a, b)).toBe(true);
    // Shape sanity: the empty entry still looks like a SessionEntry.
    expect(a).toMatchObject({
      sources: [],
      citations: [],
      loadedAt: null,
      loading: false,
    });
  });

  it("returns the same reference when the session id is missing from the cache", () => {
    const state = useSourcesStore.getState();
    const a = selectSessionEntry(state, "does-not-exist");
    const b = selectSessionEntry(state, "does-not-exist");
    expect(Object.is(a, b)).toBe(true);
  });

  it("returns the same empty reference after an unrelated store write", () => {
    const state1 = useSourcesStore.getState();
    const a = selectSessionEntry(state1, null);

    // Mutate a field the panel DOESN'T depend on for the empty path.
    useSourcesStore.getState().setSearchQuery("hello");

    const state2 = useSourcesStore.getState();
    const b = selectSessionEntry(state2, null);

    // The panel's selector is what re-runs on every store change.
    // If this identity flipped, `useSyncExternalStore` would treat
    // it as a new snapshot and schedule a re-render, exactly the
    // behaviour that caused React #185 pre-fix.
    expect(Object.is(a, b)).toBe(true);
  });

  it("returns the cached entry when the session exists and keeps that ref stable across reads", () => {
    useSourcesStore.setState({
      sessions: {
        "sess-1": {
          sources: [],
          citations: [],
          loadedAt: 123,
          loading: false,
        },
      },
    });
    const state = useSourcesStore.getState();
    const a = selectSessionEntry(state, "sess-1");
    const b = selectSessionEntry(state, "sess-1");
    // Two reads of the same cached entry return the same object.
    expect(Object.is(a, b)).toBe(true);
    expect(a.loadedAt).toBe(123);
  });

  it("falls back to the stable empty entry when the session id shifts to null", () => {
    useSourcesStore.setState({
      sessions: {
        "sess-1": { sources: [], citations: [], loadedAt: 1, loading: false },
      },
    });
    const state = useSourcesStore.getState();
    const populated = selectSessionEntry(state, "sess-1");
    const empty = selectSessionEntry(state, null);
    expect(Object.is(populated, empty)).toBe(false); // different entries
    const emptyAgain = selectSessionEntry(state, null);
    expect(Object.is(empty, emptyAgain)).toBe(true); // empty is still stable
  });
});
