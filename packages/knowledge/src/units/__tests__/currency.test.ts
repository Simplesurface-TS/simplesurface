/**
 * Currency normalization — Phase 1 §3.7.
 *
 * Mocks `globalThis.fetch` to assert the contract without hitting
 * exchangerate.host live (would make tests flaky + non-deterministic).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _clearFxCache, normalizeToUsd } from "../currency.js";

describe("normalizeToUsd", () => {
  beforeEach(() => {
    _clearFxCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("USD pass-through with rate=1, source='cache'", async () => {
    const r = await normalizeToUsd(100, "USD" as never, "2025-04-01");
    expect(r.usd).toBe(100);
    expect(r.fxRate).toBe(1);
    expect(r.source).toBe("cache");
  });

  it("first call to a non-USD currency-day fetches via exchangerate.host", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ base: "INR", date: "2025-04-01", rates: { USD: 0.012 } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await normalizeToUsd(4200, "INR" as never, "2025-04-01");
    expect(r.source).toBe("exchangerate.host");
    expect(r.fxRate).toBe(0.012);
    expect(r.usd).toBeCloseTo(4200 * 0.012, 6);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0]![0] as string;
    expect(url).toContain("exchangerate.host/2025-04-01");
    expect(url).toContain("base=INR");
    expect(url).toContain("symbols=USD");
  });

  it("second call to the same currency-day hits cache (no refetch)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ rates: { USD: 0.012 } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await normalizeToUsd(100, "INR" as never, "2025-04-01");
    const r2 = await normalizeToUsd(100, "INR" as never, "2025-04-01");
    expect(r2.source).toBe("cache");
    expect(r2.fxRate).toBe(0.012);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("different days hit the network independently", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ rates: { USD: 0.012 } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ rates: { USD: 0.013 } }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const a = await normalizeToUsd(100, "INR" as never, "2025-04-01");
    const b = await normalizeToUsd(100, "INR" as never, "2025-04-02");
    expect(a.fxRate).toBe(0.012);
    expect(b.fxRate).toBe(0.013);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns fallback when provider responds 5xx", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await normalizeToUsd(100, "EUR" as never, "2025-04-01");
    expect(r.source).toBe("fallback");
    expect(Number.isNaN(r.fxRate)).toBe(true);
    // Per spec: skill writes fact with fx_rate_at_write:null AND
    // preserves the original amount when the rate is unavailable.
    expect(r.usd).toBe(100);
  });

  it("returns fallback on network error", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    vi.stubGlobal("fetch", fetchMock);

    const r = await normalizeToUsd(100, "GBP" as never, "2025-04-01");
    expect(r.source).toBe("fallback");
    expect(Number.isNaN(r.fxRate)).toBe(true);
    expect(r.usd).toBe(100);
  });

  it("returns fallback when the provider's body is missing rates.USD", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ rates: { GBP: 0.8 } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await normalizeToUsd(100, "EUR" as never, "2025-04-01");
    expect(r.source).toBe("fallback");
  });

  it("returns fallback when the rate is non-positive (defensive)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ rates: { USD: 0 } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await normalizeToUsd(100, "EUR" as never, "2025-04-01");
    expect(r.source).toBe("fallback");
  });

  it("does not cache fallback responses (next call retries the provider)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({}),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ rates: { USD: 0.012 } }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const a = await normalizeToUsd(100, "INR" as never, "2025-04-01");
    expect(a.source).toBe("fallback");
    const b = await normalizeToUsd(100, "INR" as never, "2025-04-01");
    expect(b.source).toBe("exchangerate.host");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
