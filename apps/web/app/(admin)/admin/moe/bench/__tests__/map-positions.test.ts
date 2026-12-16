/**
 * Where a viewer left the map's nodes: read and written per registry version, never required. Storage that is empty,
 * holds junk or throws reads as "no positions" (the tidy layout); a write that throws is dropped.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { NO_POSITIONS, readPositions, registryVersion, writePositions } from "../map-positions";

const store = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

afterEach(() => {
  store.clear();
  vi.unstubAllGlobals();
});

describe("map positions", () => {
  it("round-trips per registry version, and an empty write clears", () => {
    vi.stubGlobal("window", { localStorage: fakeStorage });
    const v = registryVersion([{ id: "a", stage: 1, lane: "code" }]);
    expect(readPositions(v)).toBe(NO_POSITIONS);
    writePositions(v, { a: { x: 1, y: 2 } });
    expect(readPositions(v)).toEqual({ a: { x: 1, y: 2 } });
    // Another registry (a node moved lane) is another version: it starts tidy.
    expect(readPositions(registryVersion([{ id: "a", stage: 1, lane: "tool" }]))).toBe(
      NO_POSITIONS
    );
    writePositions(v, NO_POSITIONS);
    expect(store.size).toBe(0);
  });

  it("reads junk as no positions, keeping only finite x and y", () => {
    vi.stubGlobal("window", { localStorage: fakeStorage });
    store.set(
      "moe-bench-map-positions:v",
      JSON.stringify({ a: { x: 1, y: "2" }, b: { x: 3, y: 4 } })
    );
    expect(readPositions("v")).toEqual({ b: { x: 3, y: 4 } });
    store.set("moe-bench-map-positions:v", "{not json");
    expect(readPositions("v")).toBe(NO_POSITIONS);
  });

  it("never throws when storage does", () => {
    const boom = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("window", { localStorage: { getItem: boom, setItem: boom, removeItem: boom } });
    expect(readPositions("v")).toBe(NO_POSITIONS);
    expect(() => writePositions("v", { a: { x: 1, y: 1 } })).not.toThrow();
    expect(() => writePositions("v", NO_POSITIONS)).not.toThrow();
  });
});
