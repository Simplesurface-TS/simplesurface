import { afterEach, describe, expect, it, vi } from "vitest";

import { _cacheSize, _clearFxCache, getCachedRate, setCachedRate } from "../currency-fx-cache.js";

describe("currency-fx-cache", () => {
  afterEach(() => {
    _clearFxCache();
    vi.useRealTimers();
  });

  it("returns null on cache miss", () => {
    expect(getCachedRate("INR", "2025-04-01")).toBeNull();
  });

  it("stores and retrieves a rate by (from, day)", () => {
    setCachedRate("INR", "2025-04-01", 0.012);
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);
  });

  it("normalizes from-currency to uppercase (lookup is case-insensitive)", () => {
    setCachedRate("inr", "2025-04-01", 0.012);
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);
    expect(getCachedRate("iNr", "2025-04-01")).toBe(0.012);
  });

  it("normalizes the date to YYYY-MM-DD prefix (timestamps map to the same key)", () => {
    setCachedRate("INR", "2025-04-01T00:00:00Z", 0.012);
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);
    expect(getCachedRate("INR", "2025-04-01T23:59:59.999Z")).toBe(0.012);
  });

  it("treats different days as separate cache entries", () => {
    setCachedRate("INR", "2025-04-01", 0.012);
    setCachedRate("INR", "2025-04-02", 0.013);
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);
    expect(getCachedRate("INR", "2025-04-02")).toBe(0.013);
    expect(_cacheSize()).toBe(2);
  });

  it("evicts entries older than 24h on lookup", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-04-01T00:00:00Z"));
    setCachedRate("INR", "2025-04-01", 0.012);
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);

    // Jump 25 hours forward
    vi.setSystemTime(new Date("2025-04-02T01:00:00Z"));
    expect(getCachedRate("INR", "2025-04-01")).toBeNull();
    expect(_cacheSize()).toBe(0);
  });

  it("retains entries within 24h", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-04-01T00:00:00Z"));
    setCachedRate("INR", "2025-04-01", 0.012);
    vi.setSystemTime(new Date("2025-04-01T23:00:00Z"));
    expect(getCachedRate("INR", "2025-04-01")).toBe(0.012);
  });
});
