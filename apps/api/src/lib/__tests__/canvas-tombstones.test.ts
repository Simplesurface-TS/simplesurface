/**
 * canvas-tombstones.test.ts — issue #10.
 *
 * LOCK cell for the delta merge state machine (CPO condition 3's "state
 * machine's edges" concern) + the mixed-version additive-only rule (CPO
 * condition 1).
 */
import { describe, expect, it } from "vitest";
import {
  mergeTombstones,
  normalizeStoredTombstones,
  pruneTombstones,
  TOMBSTONE_PRUNE_MS,
} from "../canvas-tombstones.js";

const NOW = new Date("2026-07-15T12:00:00.000Z").getTime();

describe("normalizeStoredTombstones", () => {
  it("drops a legacy array shape entirely — an unknown-age tombstone is treated as already stale", () => {
    expect(normalizeStoredTombstones(["a", "b", "c"])).toEqual({});
  });

  it("passes through a well-formed map shape", () => {
    expect(normalizeStoredTombstones({ a: "2026-07-15T00:00:00.000Z" })).toEqual({
      a: "2026-07-15T00:00:00.000Z",
    });
  });

  it("drops non-string values inside a map (defensive against a corrupt row)", () => {
    expect(normalizeStoredTombstones({ a: "2026-07-15T00:00:00.000Z", b: 12345, c: null })).toEqual(
      { a: "2026-07-15T00:00:00.000Z" }
    );
  });

  it("treats null/undefined/other primitives as empty", () => {
    expect(normalizeStoredTombstones(null)).toEqual({});
    expect(normalizeStoredTombstones(undefined)).toEqual({});
    expect(normalizeStoredTombstones("garbage")).toEqual({});
  });
});

describe("pruneTombstones", () => {
  it("keeps entries within TOMBSTONE_PRUNE_MS and drops older ones", () => {
    const fresh = new Date(NOW - 1000).toISOString();
    const boundary = new Date(NOW - TOMBSTONE_PRUNE_MS).toISOString();
    const stale = new Date(NOW - TOMBSTONE_PRUNE_MS - 1000).toISOString();
    const result = pruneTombstones({ fresh, boundary, stale }, NOW);
    expect(result).toEqual({ fresh, boundary });
  });

  it("drops an unparseable timestamp rather than keeping it forever", () => {
    expect(pruneTombstones({ bad: "not-a-date" }, NOW)).toEqual({});
  });
});

describe("mergeTombstones — delta path (#10+ client)", () => {
  it("adds new ids with the current timestamp", () => {
    const result = mergeTombstones({ current: {}, added: ["a", "b"], nowMs: NOW });
    expect(result).toEqual({ a: new Date(NOW).toISOString(), b: new Date(NOW).toISOString() });
  });

  it("removes ids present in the removed set, regardless of the fetched current state", () => {
    const current = {
      a: new Date(NOW - 1000).toISOString(),
      b: new Date(NOW - 1000).toISOString(),
    };
    const result = mergeTombstones({ current, removed: ["a"], nowMs: NOW });
    expect(result).toEqual({ b: current.b });
  });

  it("THE COUNTEREXAMPLE from #10's design note: a foreign tombstone (added by another tab, never in this client's delta) survives even when this client's own delta only concerns a DIFFERENT id", () => {
    // Tab A's tombstone for block Y is already in `current` (this client
    // never touched Y — no delta for it either way).
    const current = { Y: new Date(NOW - 1000).toISOString() };
    const result = mergeTombstones({ current, added: ["X"], nowMs: NOW });
    expect(result.Y).toBe(current.Y); // survives untouched
    expect(result.X).toBeDefined(); // this client's own delete also lands
  });

  it("undo (removed delta) beats a stale fetched current state — the exact race the design note traces: delete+save, undo, unrelated version bump, retry", () => {
    // `current` reflects this SAME client's own earlier save (before undo) —
    // an unrelated version bump means nothing has cleared it since.
    const current = { W: new Date(NOW - 5000).toISOString() };
    const result = mergeTombstones({ current, removed: ["W"], nowMs: NOW });
    expect(result.W).toBeUndefined(); // the undo wins — this is the bug #10 fixes
  });

  it("ignores the legacy snapshot field entirely once delta fields are present (delta takes precedence)", () => {
    const result = mergeTombstones({
      current: {},
      added: ["a"],
      legacySnapshot: ["z"], // should never happen from a real client, but must not leak in
      nowMs: NOW,
    });
    expect(result).toEqual({ a: new Date(NOW).toISOString() });
  });

  it("prunes as part of every merge, even a merge with no added/removed", () => {
    const stale = new Date(NOW - TOMBSTONE_PRUNE_MS - 1000).toISOString();
    const result = mergeTombstones({ current: { stale }, nowMs: NOW });
    expect(result).toEqual({});
  });
});

describe("mergeTombstones — legacy snapshot path (pre-#10 client, CPO condition 1)", () => {
  it("unions legacy ids in without touching ids already present", () => {
    const current = { existing: new Date(NOW - 1000).toISOString() };
    const result = mergeTombstones({ current, legacySnapshot: ["existing", "new"], nowMs: NOW });
    expect(result.existing).toBe(current.existing); // untouched, not re-stamped
    expect(result.new).toBeDefined();
  });

  it("NEVER removes an id absent from the legacy snapshot — additive-only is the whole point", () => {
    // A pre-#10 client's local state doesn't know about `foreign` at all
    // (added by another tab/client) — its snapshot naturally omits it. A
    // legacy client must not be able to wipe it.
    const current = { foreign: new Date(NOW - 1000).toISOString() };
    const result = mergeTombstones({ current, legacySnapshot: [], nowMs: NOW });
    expect(result.foreign).toBe(current.foreign);
  });
});

describe("mergeTombstones — no tombstone input at all (a save that doesn't touch deletions)", () => {
  it("leaves membership unchanged but still prunes — this is how the list stays bounded even on canvases that are edited often but rarely deleted from", () => {
    const fresh = new Date(NOW - 1000).toISOString();
    const stale = new Date(NOW - TOMBSTONE_PRUNE_MS - 1000).toISOString();
    const result = mergeTombstones({ current: { fresh, stale }, nowMs: NOW });
    expect(result).toEqual({ fresh });
  });
});
