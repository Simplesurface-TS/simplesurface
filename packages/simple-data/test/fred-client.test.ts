import { describe, expect, it } from "vitest";
import {
  FredApiError,
  FredClient,
  FredNotFoundError,
  isNotFoundError,
} from "../src/fred/client.js";

const API_KEY = "abcdefghijklmnopqrstuvwxyz123456";

function tagRow(name: string, seriesCount: number) {
  return { name, group_id: "geo", popularity: 0, series_count: seriesCount };
}

interface StubResponse {
  status?: number;
  body: unknown;
}

/**
 * Minimal fetch stub. Records every URL so the tests can assert both what was
 * sent (the key must be present) and what must never escape into an error
 * message (the key must be absent there).
 */
function stubFetch(responses: StubResponse[]) {
  const urls: string[] = [];
  let call = 0;
  const impl = (async (url: string | URL) => {
    urls.push(String(url));
    const next = responses[Math.min(call, responses.length - 1)]!;
    call++;
    const status = next.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => next.body,
    };
  }) as unknown as typeof fetch;
  return {
    impl,
    urls,
    get callCount() {
      return call;
    },
  };
}

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    get time() {
      return t;
    },
  };
}

function client(fetchImpl: typeof fetch, overrides: Record<string, unknown> = {}) {
  const clock = fakeClock();
  return new FredClient({
    apiKey: API_KEY,
    fetchImpl,
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  });
}

const seriesRow = {
  id: "GDPC1",
  realtime_start: "2026-08-20",
  realtime_end: "2026-08-20",
  title: "Real Gross Domestic Product",
  observation_start: "1947-01-01",
  observation_end: "2026-04-01",
  frequency: "Quarterly",
  frequency_short: "Q",
  units: "Billions of Chained 2017 Dollars",
  units_short: "Bil. of Chn. 2017 $",
  seasonal_adjustment: "Seasonally Adjusted Annual Rate",
  seasonal_adjustment_short: "SAAR",
  last_updated: "2026-07-30 07:52:03-05",
  popularity: 92,
};

function observationsPage(
  observations: Array<{ date: string; value: string }>,
  count: number,
  offset: number
) {
  return {
    realtime_start: "2026-08-20",
    realtime_end: "2026-08-20",
    observation_start: "1776-07-04",
    observation_end: "9999-12-31",
    units: "lin",
    output_type: 1,
    file_type: "json",
    order_by: "observation_date",
    sort_order: "asc",
    count,
    offset,
    limit: 100000,
    observations: observations.map((o) => ({
      realtime_start: "2026-08-20",
      realtime_end: "2026-08-20",
      ...o,
    })),
  };
}

describe("FredClient — credential handling", () => {
  it("sends the api_key on the wire", async () => {
    const fetchStub = stubFetch([
      { body: { realtime_start: "2026-08-20", realtime_end: "2026-08-20", seriess: [seriesRow] } },
    ]);
    await client(fetchStub.impl).fetchSeries("GDPC1");
    expect(fetchStub.urls[0]).toContain(`api_key=${API_KEY}`);
    expect(fetchStub.urls[0]).toContain("file_type=json");
  });

  it("never puts the api_key in an error message", async () => {
    // Error paths are exactly where a credential leaks by accident: the
    // message gets logged, shipped to an error tracker, or returned to a
    // caller. Every throw site must quote the redacted description.
    const fetchStub = stubFetch([
      { status: 400, body: { error_code: 400, error_message: "Bad Request. Something is off." } },
    ]);
    const err = await client(fetchStub.impl)
      .fetchSeries("GDPC1")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(FredApiError);
    const serialised = `${(err as Error).message}\n${(err as Error).stack ?? ""}`;
    expect(serialised).not.toContain(API_KEY);
    expect(serialised).not.toContain("api_key");
    expect((err as Error).message).toContain("/series");
    expect((err as Error).message).toContain("series_id=GDPC1");
  });

  it("refuses to construct without a key", () => {
    expect(() => new FredClient({ apiKey: "" })).toThrow(/apiKey/);
  });
});

describe("FredClient — error classification", () => {
  it("surfaces FRED's error envelope with its code and message", async () => {
    const fetchStub = stubFetch([
      {
        status: 400,
        body: { error_code: 400, error_message: "Bad Request.  Variable api_key is not set." },
      },
    ]);
    const err = (await client(fetchStub.impl)
      .fetchSeries("GDPC1")
      .catch((e: unknown) => e)) as FredApiError;

    expect(err.errorCode).toBe(400);
    expect(err.errorMessage).toContain("Variable api_key is not set");
  });

  it("classifies a confirmed absence as FredNotFoundError", async () => {
    const fetchStub = stubFetch([
      {
        status: 400,
        body: { error_code: 400, error_message: "Bad Request.  The series does not exist." },
      },
    ]);
    const err = await client(fetchStub.impl)
      .fetchSeries("NOPE")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FredNotFoundError);
  });

  it("does not mistake OUR malformed request for a confirmed absence", async () => {
    // Found live while probing: FRED overloads HTTP 400. An id containing an
    // underscore or over 25 characters is rejected on FORMAT, with a
    // different message, before the catalog is consulted at all. Filing that
    // as "series does not exist" would mark a live series dead on the
    // strength of our own bad input.
    const fetchStub = stubFetch([
      {
        status: 400,
        body: {
          error_code: 400,
          error_message:
            "Bad Request.  Invalid value for variable series_id.  Series IDs should be 25 or less alphanumeric characters.",
        },
      },
    ]);
    const err = await client(fetchStub.impl)
      .fetchSeries("NOT_A_REAL_SERIES_XYZ123")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(FredApiError);
    expect(err).not.toBeInstanceOf(FredNotFoundError);
  });

  it("leaves an unrecognised 400 as a generic error, not a confirmed absence", () => {
    // Deliberately narrow. Treating an unknown error as "confirmed missing"
    // would let a transient upstream change quietly evict live series from
    // the catalog — the same failure mode the World Bank client guards.
    // The true/false cases below are the exact messages observed live.
    expect(isNotFoundError(400, "Bad Request.  The series does not exist.")).toBe(true);
    expect(
      isNotFoundError(
        400,
        "Bad Request.  Invalid value for variable series_id.  Series IDs should be 25 or less alphanumeric characters."
      )
    ).toBe(false);
    expect(isNotFoundError(400, "Bad Request.  Variable api_key is not set.")).toBe(false);
    expect(isNotFoundError(500, "The series does not exist.")).toBe(false);
  });

  it("fails validation loudly when the response shape is wrong", async () => {
    const fetchStub = stubFetch([{ body: { unexpected: true } }]);
    const err = await client(fetchStub.impl)
      .fetchSeries("GDPC1")
      .catch((e: unknown) => e);
    expect((err as Error).message).toContain("failed validation");
  });
});

describe("FredClient — retries", () => {
  it("retries a 429 and succeeds", async () => {
    // 429 means our pacing was wrong, not that the request was bad.
    const fetchStub = stubFetch([
      { status: 429, body: { error_code: 429, error_message: "Too Many Requests." } },
      { body: { realtime_start: "2026-08-20", realtime_end: "2026-08-20", seriess: [seriesRow] } },
    ]);
    const row = await client(fetchStub.impl).fetchSeries("GDPC1");
    expect(row.id).toBe("GDPC1");
    expect(fetchStub.callCount).toBe(2);
  });

  it("retries a 5xx and succeeds", async () => {
    const fetchStub = stubFetch([
      { status: 503, body: {} },
      { body: { realtime_start: "2026-08-20", realtime_end: "2026-08-20", seriess: [seriesRow] } },
    ]);
    const row = await client(fetchStub.impl).fetchSeries("GDPC1");
    expect(row.id).toBe("GDPC1");
  });

  it("does not retry a confirmed not-found", async () => {
    const fetchStub = stubFetch([
      {
        status: 400,
        body: { error_code: 400, error_message: "Bad Request.  The series does not exist." },
      },
    ]);
    await client(fetchStub.impl)
      .fetchSeries("NOPE")
      .catch(() => undefined);
    expect(fetchStub.callCount).toBe(1);
  });

  it("gives up after maxRetries", async () => {
    const fetchStub = stubFetch([{ status: 503, body: {} }]);
    const err = await client(fetchStub.impl, { maxRetries: 2 })
      .fetchSeries("GDPC1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FredApiError);
    expect(fetchStub.callCount).toBe(3);
  });
});

describe("FredClient — pagination", () => {
  it("walks offsets until the reported count is exhausted", async () => {
    let call = 0;
    const urls: string[] = [];
    const impl = (async (url: string | URL) => {
      urls.push(String(url));
      const page =
        call === 0
          ? observationsPage(
              [
                { date: "2020-01-01", value: "1.0" },
                { date: "2020-04-01", value: "2.0" },
              ],
              3,
              0
            )
          : observationsPage([{ date: "2020-07-01", value: "." }], 3, 2);
      call++;
      return { ok: true, status: 200, json: async () => page };
    }) as unknown as typeof fetch;

    const rows = await client(impl).fetchObservations("GDPC1");
    expect(rows).toHaveLength(3);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("offset=0");
    expect(urls[1]).toContain("offset=2");
  });

  it("stops on an empty page rather than looping forever", async () => {
    // Guards the case where `count` overstates what the endpoint will serve —
    // without the empty-batch break this is an infinite request loop against
    // a rate-limited API.
    const fetchStub = stubFetch([{ body: observationsPage([], 500, 0) }]);
    const rows = await client(fetchStub.impl).fetchObservations("GDPC1");
    expect(rows).toEqual([]);
    expect(fetchStub.callCount).toBe(1);
  });

  it("passes vintage parameters through so a past revision can be reproduced", async () => {
    const fetchStub = stubFetch([{ body: observationsPage([], 0, 0) }]);
    await client(fetchStub.impl).fetchObservations("GDPC1", {
      realtimeStart: "2020-03-01",
      realtimeEnd: "2020-03-01",
      observationStart: "2019-01-01",
    });
    expect(fetchStub.urls[0]).toContain("realtime_start=2020-03-01");
    expect(fetchStub.urls[0]).toContain("realtime_end=2020-03-01");
    expect(fetchStub.urls[0]).toContain("observation_start=2019-01-01");
  });
});

describe("FredClient — search", () => {
  it("joins tag filters with semicolons and caps the limit", async () => {
    const fetchStub = stubFetch([
      {
        body: {
          realtime_start: "2026-08-20",
          realtime_end: "2026-08-20",
          order_by: "search_rank",
          sort_order: "desc",
          count: 1,
          offset: 0,
          limit: 1000,
          seriess: [seriesRow],
        },
      },
    ]);
    await client(fetchStub.impl).searchSeries({
      searchText: "real gdp",
      tagNames: ["usa", "nation"],
      excludeTagNames: ["discontinued"],
      limit: 99_999,
    });

    const url = decodeURIComponent(fetchStub.urls[0]!);
    expect(url).toContain("tag_names=usa;nation");
    expect(url).toContain("exclude_tag_names=discontinued");
    expect(url).toContain("limit=1000");
  });

  it("does not auto-paginate interactive search", async () => {
    const fetchStub = stubFetch([
      {
        body: {
          realtime_start: "2026-08-20",
          realtime_end: "2026-08-20",
          count: 50_000,
          offset: 0,
          limit: 1000,
          seriess: [seriesRow],
        },
      },
    ]);
    const page = await client(fetchStub.impl).searchSeries({ searchText: "gdp" });
    expect(page.seriess).toHaveLength(1);
    expect(fetchStub.callCount).toBe(1);
  });
});

describe("FredClient — catalog-walk endpoints (Gate 2)", () => {
  it("fetchReleaseSeries sends tag_names and exclude_tag_names through to the wire", async () => {
    // Locks in the Gate 2 review's REQUIRED FIX at the unit level: the
    // corpus-scope bug (walking the whole catalog instead of ~6,400
    // nation-level series) was a missing `tag_names: nation` parameter that
    // no test caught. This test fails if that parameter is ever dropped.
    const fetchStub = stubFetch([
      {
        body: {
          realtime_start: "x",
          realtime_end: "x",
          count: 0,
          offset: 0,
          limit: 1000,
          seriess: [],
        },
      },
    ]);
    await client(fetchStub.impl).fetchReleaseSeries(101, {
      tagNames: ["nation"],
      excludeTagNames: ["discontinued"],
    });
    const url = decodeURIComponent(fetchStub.urls[0]!);
    expect(url).toContain("release_id=101");
    expect(url).toContain("tag_names=nation");
    expect(url).toContain("exclude_tag_names=discontinued");
  });

  it("fetchReleaseSources hits /release/sources with release_id, and accepts the real UNPAGINATED response shape", async () => {
    // Gate 2 review follow-up (2026-08-21): a real sync run crashed here —
    // unlike every other catalog endpoint, /release/sources returns no
    // count/offset/limit at all. This test would fail if the client went
    // back to expecting them.
    const fetchStub = stubFetch([
      {
        body: {
          realtime_start: "2026-08-20",
          realtime_end: "2026-08-20",
          sources: [{ id: 1, realtime_start: "x", realtime_end: "x", name: "World Bank" }],
        },
      },
    ]);
    const sources = await client(fetchStub.impl).fetchReleaseSources(234);
    expect(sources).toEqual([
      { id: 1, realtime_start: "x", realtime_end: "x", name: "World Bank" },
    ]);
    expect(decodeURIComponent(fetchStub.urls[0]!)).toContain("release_id=234");
  });

  it("fetchTags sends tag_group_id through to the wire", async () => {
    const fetchStub = stubFetch([{ body: { count: 0, offset: 0, limit: 1000, tags: [] } }]);
    await client(fetchStub.impl).fetchTags({ tagGroupId: "geo" });
    expect(decodeURIComponent(fetchStub.urls[0]!)).toContain("tag_group_id=geo");
  });

  it("fetchTags with searchText makes one targeted request, no completeness assertion", async () => {
    const fetchStub = stubFetch([
      { body: { count: 1, offset: 0, limit: 1000, tags: [tagRow("liechtenstein", 160)] } },
    ]);
    const tags = await client(fetchStub.impl).fetchTags({
      tagGroupId: "geo",
      searchText: "liechtenstein",
    });
    expect(tags.map((t) => t.name)).toEqual(["liechtenstein"]);
    expect(fetchStub.callCount).toBe(1);
    expect(decodeURIComponent(fetchStub.urls[0]!)).toContain("search_text=liechtenstein");
  });

  it("fetchTags without searchText (a full-group walk) succeeds when unique names match FRED's reported count", async () => {
    const fetchStub = stubFetch([
      {
        body: {
          count: 2,
          offset: 0,
          limit: 1000,
          tags: [tagRow("india", 100), tagRow("togo", 50)],
        },
      },
    ]);
    const tags = await client(fetchStub.impl).fetchTags({ tagGroupId: "geo" });
    expect(tags.map((t) => t.name).sort()).toEqual(["india", "togo"]);
    expect(decodeURIComponent(fetchStub.urls[0]!)).toContain("order_by=name");
  });

  it("fetchTags without searchText THROWS on a shortfall against FRED's reported count, instead of silently returning a partial vocabulary (Gate 3 review, 2026-08-21: FRED's own pagination reproducibly drops rows over a full ~4,470-tag walk)", async () => {
    // FRED reports count=3 but the walk (via duplicated rows eating a slot
    // that should have gone to a distinct tag) only surfaces 2 unique names
    // — exactly the live shape found (liechtenstein/togo each missing under
    // a different sort, with 5 other names duplicated 2-3x).
    const fetchStub = stubFetch([
      {
        body: {
          count: 3,
          offset: 0,
          limit: 1000,
          tags: [tagRow("india", 100), tagRow("india", 100), tagRow("togo", 50)],
        },
      },
    ]);
    await expect(client(fetchStub.impl).fetchTags({ tagGroupId: "geo" })).rejects.toThrow(
      /FRED reported 3 tags but a full order_by=name walk returned 2 unique names/
    );
  });
});
