// @vitest-environment jsdom

/**
 * simple.data hooks — search-first over the real corpus (brief §5), not the
 * old fixed 3-indicator starter list. Search is debounced; series data is
 * fetched lazily only for the selected result, never eagerly for every row.
 */

import { act, renderHook, waitFor } from "@testing-library/react";

/** Flushes microtasks (mock promise resolutions) without needing real timers. */
async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.fn();
vi.mock("../api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import {
  useFredEscapeHatchSearch,
  useIndicatorSearch,
  useIndicatorSeries,
  type SimpleDataFamilyResult,
} from "../simple-data";

const GDP_FAMILY: SimpleDataFamilyResult = {
  conceptName: "GDP",
  familyStem: "NY.GDP.MKTP",
  providerId: "world-bank",
  datasetId: "2",
  datasetName: "World Development Indicators",
  upstreamSourceName: null,
  boundIso3: null,
  nativeFrequency: "A",
  variants: [
    {
      seriesKey: "world-bank:2:NY.GDP.MKTP.CD",
      code: "NY.GDP.MKTP.CD",
      title: "GDP (current US$)",
      unit: "current US$",
      variantLabel: "current US$",
    },
  ],
};

describe("useIndicatorSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not fetch anything for an empty query", () => {
    renderHook(() => useIndicatorSearch("", "IND"));
    act(() => vi.advanceTimersByTime(1000));
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("debounces keystrokes into a single search request", async () => {
    apiFetchMock.mockResolvedValue({
      results: [GDP_FAMILY],
      country: "IND",
    });
    const { result, rerender } = renderHook(({ q }) => useIndicatorSearch(q, "IND"), {
      initialProps: { q: "G" },
    });
    rerender({ q: "GD" });
    rerender({ q: "GDP" });

    expect(apiFetchMock).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    await flushMicrotasks();

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenCalledWith("/api/data/indicators?q=GDP&country=IND");
    expect(result.current.results).toEqual([GDP_FAMILY]);
  });

  it("surfaces a fetch failure as an error, not a thrown exception", async () => {
    apiFetchMock.mockRejectedValue(new Error("data_provider_unavailable"));
    const { result } = renderHook(() => useIndicatorSearch("GDP", "IND"));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    await flushMicrotasks();
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.results).toEqual([]);
  });
});

describe("useIndicatorSeries", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("fetches nothing when nothing is selected", () => {
    renderHook(() => useIndicatorSeries(null, null, null, "IND"));
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("fetches the series only for the selected variant (never eagerly for search rows)", async () => {
    apiFetchMock.mockResolvedValue({
      seriesKey: GDP_FAMILY.variants[0]!.seriesKey,
      providerId: "world-bank",
      datasetId: "2",
      datasetName: "World Development Indicators",
      code: "NY.GDP.MKTP.CD",
      title: "GDP (current US$)",
      unit: null,
      countryCode: "IND",
      points: [{ period: "2023", value: 100 }],
      latestPeriod: "2023",
      latestValue: 100,
      retrievedAt: "2026-08-03T00:00:00.000Z",
      sourceUrl: "https://api.worldbank.org/v2/country/IND/indicator/NY.GDP.MKTP.CD?source=2",
    });

    const { result } = renderHook(() =>
      useIndicatorSeries("world-bank", "2", "NY.GDP.MKTP.CD", "IND")
    );
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/api/data/series?provider=world-bank&dataset=2&code=NY.GDP.MKTP.CD&country=IND"
    );
    await waitFor(() => expect(result.current.series?.latestValue).toBe(100));
  });

  it("fetches a FRED series with the real providerId, not silently coerced to world-bank", async () => {
    apiFetchMock.mockResolvedValue({
      seriesKey: "fred:17:DEXINUS",
      providerId: "fred",
      datasetId: "17",
      datasetName: "H.10 Foreign Exchange Rates",
      code: "DEXINUS",
      title: "India / U.S. Foreign Exchange Rate",
      unit: "Indian Rupees to One U.S. Dollar",
      countryCode: "IND",
      points: [{ period: "2024-01-02", value: 83.2 }],
      latestPeriod: "2024-01-02",
      latestValue: 83.2,
      retrievedAt: "2026-08-22T00:00:00.000Z",
      sourceUrl: "https://fred.stlouisfed.org/series/DEXINUS",
    });

    const { result } = renderHook(() => useIndicatorSeries("fred", "17", "DEXINUS", "IND"));
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/api/data/series?provider=fred&dataset=17&code=DEXINUS&country=IND"
    );
    await waitFor(() => expect(result.current.series?.providerId).toBe("fred"));
  });

  /**
   * Regression: the hook used to take a `SelectedVariant` OBJECT and depend on
   * it by identity. The pane built that object inline in its render, so every
   * render produced a new reference, the effect refired, setLoading triggered
   * another render, and it never stopped — measured in production at ~8
   * requests/second for as long as the pane stayed open, with the chart pinned
   * on "loading" because no response outlived the next request.
   *
   * Re-rendering with equal primitives must not refetch. If someone widens the
   * signature back to an object, this fails immediately.
   */
  it("does not refetch when re-rendered with the same selection", async () => {
    apiFetchMock.mockResolvedValue({
      seriesKey: GDP_FAMILY.variants[0]!.seriesKey,
      providerId: "world-bank",
      datasetId: "2",
      datasetName: "World Development Indicators",
      code: "NY.GDP.MKTP.CD",
      title: "GDP (current US$)",
      unit: null,
      countryCode: "IND",
      points: [{ period: "2023", value: 100 }],
      latestPeriod: "2023",
      latestValue: 100,
      retrievedAt: "2026-08-03T00:00:00.000Z",
      sourceUrl: "https://api.worldbank.org/v2/country/IND/indicator/NY.GDP.MKTP.CD?source=2",
    });

    const { result, rerender } = renderHook(() =>
      useIndicatorSeries("world-bank", "2", "NY.GDP.MKTP.CD", "IND")
    );
    await waitFor(() => expect(result.current.series?.latestValue).toBe(100));
    expect(apiFetchMock).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 5; i++) rerender();
    await flushMicrotasks();

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("useFredEscapeHatchSearch (Gate 4, CPO spec)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    apiFetchMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not fetch anything for an empty query", () => {
    renderHook(() => useFredEscapeHatchSearch(""));
    act(() => vi.advanceTimersByTime(1000));
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("hits /api/data/fred/search-all with the query", async () => {
    apiFetchMock.mockResolvedValue({ results: [] });
    renderHook(() => useFredEscapeHatchSearch("real gdp"));
    act(() => vi.advanceTimersByTime(400));
    await flushMicrotasks();
    expect(apiFetchMock).toHaveBeenCalledWith("/api/data/fred/search-all?q=real+gdp");
  });

  // CPO live-browser review, 2026-08-23, finding C: with India selected, a
  // generic query returned Japan/China/Germany/... before a single India
  // result — the hatch had no country signal at all.
  it("includes the selected country when one is given", async () => {
    apiFetchMock.mockResolvedValue({ results: [] });
    renderHook(() => useFredEscapeHatchSearch("debt", "India"));
    act(() => vi.advanceTimersByTime(400));
    await flushMicrotasks();
    expect(apiFetchMock).toHaveBeenCalledWith("/api/data/fred/search-all?q=debt&country=India");
  });

  // The fail-safe property the whole escape-hatch design was chosen for
  // (CPO spec, Gate 4): if the live FRED call fails, the ranked local
  // results — a completely separate hook, separate request — must be
  // totally unaffected. This is the one behaviour worth pinning.
  it("a rejected escape-hatch fetch does not affect the ranked search results", async () => {
    apiFetchMock.mockImplementation((url: string) => {
      if (url.includes("/fred/search-all")) {
        return Promise.reject(new Error("FRED unavailable"));
      }
      return Promise.resolve({ results: [GDP_FAMILY], country: "IND" });
    });

    const escapeHatch = renderHook(() => useFredEscapeHatchSearch("GDP"));
    const rankedSearch = renderHook(() => useIndicatorSearch("GDP", "IND"));

    act(() => vi.advanceTimersByTime(400));
    await flushMicrotasks();

    expect(escapeHatch.result.current.error).toBeInstanceOf(Error);
    expect(escapeHatch.result.current.results).toEqual([]);

    // The property under test: the ranked list is untouched by the
    // escape hatch's failure — still loading (its own longer 300ms timer)
    // or already resolved, but never in an error state from the FRED
    // rejection above.
    act(() => vi.advanceTimersByTime(300));
    await flushMicrotasks();
    expect(rankedSearch.result.current.error).toBeNull();
    expect(rankedSearch.result.current.results).toEqual([GDP_FAMILY]);
  });
});
