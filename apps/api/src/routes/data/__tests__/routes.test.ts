/**
 * simple.data gateway route tests.
 *
 * The simple.data catalog is mocked at the library boundary
 * (lib/simple-data/catalog.js) so these exercise route
 * validation, mapping, caching, and error-status behaviour without a
 * real catalog database or Redis instance.
 */

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockSearch = vi.fn();
const mockFetchIndicator = vi.fn();
const mockFetchSeries = vi.fn();
const mockFetchCountries = vi.fn();
const mockFetchFavourites = vi.fn();
const mockCreateFavourite = vi.fn();
const mockDeleteFavourite = vi.fn();
const mockFetchFredReleases = vi.fn();
const mockFetchWbTopics = vi.fn();
const mockSearchFredLive = vi.fn();
const mockFetchCatalogFreshness = vi.fn();

class MockCatalogUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogUnavailableError";
  }
}

vi.mock("../../../lib/simple-data/catalog.js", () => ({
  CatalogUnavailableError: MockCatalogUnavailableError,
  searchCatalogIndicators: (...args: unknown[]) => mockSearch(...args),
  fetchCatalogIndicator: (...args: unknown[]) => mockFetchIndicator(...args),
  fetchCatalogSeries: (...args: unknown[]) => mockFetchSeries(...args),
  fetchCatalogCountries: (...args: unknown[]) => mockFetchCountries(...args),
  fetchCatalogFavourites: (...args: unknown[]) => mockFetchFavourites(...args),
  createCatalogFavourite: (...args: unknown[]) => mockCreateFavourite(...args),
  deleteCatalogFavourite: (...args: unknown[]) => mockDeleteFavourite(...args),
  fetchFredReleases: (...args: unknown[]) => mockFetchFredReleases(...args),
  fetchWbTopics: (...args: unknown[]) => mockFetchWbTopics(...args),
  searchFredLive: (...args: unknown[]) => mockSearchFredLive(...args),
  fetchCatalogFreshness: (...args: unknown[]) => mockFetchCatalogFreshness(...args),
}));

vi.mock("@simplesurface/simple-data", () => ({
  fredSeriesUrl: (id: string) => `https://fred.stlouisfed.org/series/${id}`,
}));

interface RedisStub {
  store: Map<string, string>;
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, mode: string, ttl: number) => Promise<void>;
}

function makeRedisStub(): RedisStub {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

const TEST_USER_ID = "test-user-1";

async function buildHarness(opts: { redis?: RedisStub | null; requireAuth?: boolean } = {}) {
  const fastify = Fastify({ logger: false });
  fastify.decorate("redis", (opts.redis ?? null) as unknown as FastifyInstance["redis"]);
  fastify.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    if (opts.requireAuth && !request.headers["x-test-user-id"]) {
      return reply.status(401).send({ error: "test_auth_required" });
    }
    request.authUser = {
      id: TEST_USER_ID,
      clerkUserId: "clerk_test_user_1",
      email: "test@example.com",
      displayName: "Test User",
      activeOrgId: null,
      activeClerkOrgId: null,
      activeOrgRole: null,
    };
  });
  const { default: routes } = await import("../index.js");
  await fastify.register(routes);
  return fastify;
}

const GDP_FAMILY = {
  conceptName: "GDP",
  familyStem: "NY.GDP.MKTP",
  providerId: "world-bank",
  sourceId: "2",
  sourceName: "World Development Indicators",
  upstreamSourceName: null,
  boundIso3: null,
  nativeFrequency: "A" as const,
  variants: [
    {
      code: "NY.GDP.MKTP.CD",
      name: "GDP (current US$)",
      unit: "current US$",
      variantLabel: "current US$",
    },
  ],
};

const FRED_FAMILY = {
  conceptName: "India / U.S. Foreign Exchange Rate",
  familyStem: "DEXINUS",
  providerId: "fred",
  sourceId: "17",
  sourceName: "H.10 Foreign Exchange Rates",
  upstreamSourceName: "Board of Governors of the Federal Reserve System (US)",
  boundIso3: "IND",
  nativeFrequency: "A" as const,
  variants: [
    {
      code: "DEXINUS",
      name: "India / U.S. Foreign Exchange Rate",
      unit: "Indian Rupees to One U.S. Dollar",
      variantLabel: "",
    },
  ],
};

describe("GET /api/data/indicators", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("400s without a query", async () => {
    const res = await fastify.inject({ method: "GET", url: "/api/data/indicators" });
    expect(res.statusCode).toBe(400);
  });

  it("searches the real corpus and returns concept families, not a flattened variant list", async () => {
    mockSearch.mockResolvedValue([GDP_FAMILY]);
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/indicators?q=GDP&country=IND",
    });
    expect(res.statusCode).toBe(200);
    expect(mockSearch).toHaveBeenCalledWith("GDP", { country: "IND" });
    const body = res.json();
    expect(body.results).toEqual([
      {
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
      },
    ]);
  });

  // Gate 4 review: providerId used to be hardcoded to "world-bank" on every
  // result regardless of what search() actually returned. This is the
  // regression test that would have caught it — a FRED-shaped result must
  // echo providerId "fred", not get silently relabelled.
  it("echoes the real providerId for a FRED result instead of forcing world-bank", async () => {
    mockSearch.mockResolvedValue([FRED_FAMILY]);
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/indicators?q=exchange+rate&country=IND",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.results[0].providerId).toBe("fred");
    expect(body.results[0].upstreamSourceName).toBe(
      "Board of Governors of the Federal Reserve System (US)"
    );
    expect(body.results[0].boundIso3).toBe("IND");
    expect(body.results[0].variants[0].seriesKey).toBe("fred:17:DEXINUS");
  });

  it("returns 503 when the simple.data catalog is unreachable", async () => {
    mockSearch.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/indicators?q=GDP",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("data_provider_unavailable");
  });
});

describe("GET /api/data/series", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
    mockFetchIndicator.mockResolvedValue({
      code: "NY.GDP.MKTP.CD",
      name: "GDP (current US$)",
      unit: "",
      providerId: "world-bank",
      sourceId: "2",
      sourceName: "World Development Indicators",
    });
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("400s on invalid query", async () => {
    const res = await fastify.inject({ method: "GET", url: "/api/data/series" });
    expect(res.statusCode).toBe(400);
  });

  it("fetches identity + series and returns points, sorted and latest computed", async () => {
    mockFetchSeries.mockResolvedValue({
      providerId: "world-bank",
      sourceId: "2",
      indicatorCode: "NY.GDP.MKTP.CD",
      observations: [
        { iso3: "IND", period: "2023", value: 3500906030644.76 },
        { iso3: "IND", period: "2022", value: 3249938492013.47 },
      ],
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/series?dataset=2&code=NY.GDP.MKTP.CD&country=IND",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.points).toEqual([
      { period: "2022", value: 3249938492013.47 },
      { period: "2023", value: 3500906030644.76 },
    ]);
    expect(body.latestPeriod).toBe("2023");
    expect(body.latestValue).toBe(3500906030644.76);
    expect(body.datasetName).toBe("World Development Indicators");
  });

  it("filters out null (unpublished) observations rather than charting them", async () => {
    mockFetchSeries.mockResolvedValue({
      providerId: "world-bank",
      sourceId: "15",
      indicatorCode: "CPTOTSAXN",
      observations: [
        { iso3: "IND", period: "2026M02", value: 243.6 },
        { iso3: "IND", period: "2026M03", value: null },
      ],
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/series?dataset=15&code=CPTOTSAXN&country=IND",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().points).toEqual([{ period: "2026M02", value: 243.6 }]);
  });

  it("returns 503 (not a thrown 500) when there are no published observations at all", async () => {
    mockFetchSeries.mockResolvedValue({
      providerId: "world-bank",
      sourceId: "20",
      indicatorCode: "DP.DOD.DECD.CR.BC.CD",
      observations: [{ iso3: "BRA", period: "2025Q4", value: null }],
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/series?dataset=20&code=DP.DOD.DECD.CR.BC.CD&country=BRA",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("data_provider_unavailable");
  });

  it("returns 503 when the simple.data catalog itself is unreachable", async () => {
    mockFetchSeries.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/series?dataset=2&code=NY.GDP.MKTP.CD&country=IND",
    });
    expect(res.statusCode).toBe(503);
  });

  // Gate 4: a FRED series must resolve through fetchCatalogSeries with
  // providerId="fred" (not silently coerced to world-bank), and its
  // sourceUrl must point at fred.stlouisfed.org, not api.worldbank.org.
  it("resolves a FRED series with the real provider and a fred.stlouisfed.org sourceUrl", async () => {
    mockFetchIndicator.mockResolvedValue({
      code: "DEXINUS",
      name: "India / U.S. Foreign Exchange Rate",
      unit: "Indian Rupees to One U.S. Dollar",
      providerId: "fred",
      sourceId: "17",
      sourceName: "H.10 Foreign Exchange Rates",
    });
    mockFetchSeries.mockResolvedValue({
      providerId: "fred",
      sourceId: "17",
      indicatorCode: "DEXINUS",
      observations: [{ iso3: "IND", period: "2024-01-02", value: 83.2 }],
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/series?provider=fred&dataset=17&code=DEXINUS&country=IND",
    });
    expect(res.statusCode).toBe(200);
    expect(mockFetchIndicator).toHaveBeenCalledWith("fred", "17", "DEXINUS");
    expect(mockFetchSeries).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: "fred", sourceId: "17", code: "DEXINUS" })
    );
    const body = res.json();
    expect(body.providerId).toBe("fred");
    expect(body.sourceUrl).toBe("https://fred.stlouisfed.org/series/DEXINUS");
  });

  it("caches a successful response in Redis and serves the second request from cache", async () => {
    const redis = makeRedisStub();
    await fastify.close();
    fastify = await buildHarness({ redis });
    mockFetchSeries.mockResolvedValue({
      providerId: "world-bank",
      sourceId: "2",
      indicatorCode: "NY.GDP.MKTP.CD",
      observations: [{ iso3: "IND", period: "2023", value: 100 }],
    });

    const url = "/api/data/series?dataset=2&code=NY.GDP.MKTP.CD&country=IND";
    const first = await fastify.inject({ method: "GET", url });
    expect(first.statusCode).toBe(200);
    expect(mockFetchSeries).toHaveBeenCalledTimes(1);

    const second = await fastify.inject({ method: "GET", url });
    expect(second.statusCode).toBe(200);
    expect(mockFetchSeries).toHaveBeenCalledTimes(1); // not called again — served from cache
    expect(second.json()).toEqual(first.json());
  });
});

describe("GET /api/data/countries (countries brief §2)", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules(); // fresh module instance so the route's in-process cache starts empty
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("returns the real-country list, aggregates excluded upstream", async () => {
    mockFetchCountries.mockResolvedValue([
      { iso3: "IND", name: "India" },
      { iso3: "VNM", name: "Vietnam" },
    ]);
    const res = await fastify.inject({ method: "GET", url: "/api/data/countries" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      countries: [
        { iso3: "IND", name: "India" },
        { iso3: "VNM", name: "Vietnam" },
      ],
    });
  });

  it("caches the result in-process — a second request doesn't re-hit the catalog", async () => {
    mockFetchCountries.mockResolvedValue([{ iso3: "IND", name: "India" }]);
    const first = await fastify.inject({ method: "GET", url: "/api/data/countries" });
    const second = await fastify.inject({ method: "GET", url: "/api/data/countries" });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(mockFetchCountries).toHaveBeenCalledTimes(1);
  });

  it("returns 503 when the simple.data catalog is unreachable", async () => {
    mockFetchCountries.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({ method: "GET", url: "/api/data/countries" });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("data_provider_unavailable");
  });
});

describe("GET/POST/DELETE /api/data/favourites (closeout brief item 2 — Saved, built for real)", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("lists the signed-in user's favourites, scoped by their id", async () => {
    mockFetchFavourites.mockResolvedValue([
      {
        id: 1,
        userId: TEST_USER_ID,
        label: "GDP (India)",
        indicatorCode: "NY.GDP.MKTP.CD",
        providerId: "world-bank",
        datasetId: "2",
        iso3List: ["IND"],
        periodStart: "2014",
        periodEnd: "2023",
        createdAt: new Date("2026-08-06T00:00:00Z"),
      },
    ]);
    const res = await fastify.inject({ method: "GET", url: "/api/data/favourites" });
    expect(res.statusCode).toBe(200);
    expect(mockFetchFavourites).toHaveBeenCalledWith(TEST_USER_ID);
    expect(res.json()).toEqual({
      favourites: [
        {
          id: 1,
          label: "GDP (India)",
          indicatorCode: "NY.GDP.MKTP.CD",
          providerId: "world-bank",
          datasetId: "2",
          iso3List: ["IND"],
          periodStart: "2014",
          periodEnd: "2023",
          createdAt: "2026-08-06T00:00:00.000Z",
        },
      ],
    });
  });

  it("400s a POST with no indicator code", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/data/favourites",
      payload: {
        label: "x",
        providerId: "world-bank",
        datasetId: "2",
        iso3List: ["IND"],
        periodStart: "2014",
        periodEnd: "2023",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(mockCreateFavourite).not.toHaveBeenCalled();
  });

  it("400s a POST with an unrecognised providerId", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/data/favourites",
      payload: {
        label: "x",
        indicatorCode: "NY.GDP.MKTP.CD",
        providerId: "not-a-real-provider",
        datasetId: "2",
        iso3List: ["IND"],
        periodStart: "2014",
        periodEnd: "2023",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(mockCreateFavourite).not.toHaveBeenCalled();
  });

  it("creates a favourite scoped to the signed-in user and uppercases country codes", async () => {
    mockCreateFavourite.mockResolvedValue({
      id: 7,
      userId: TEST_USER_ID,
      label: "GDP (India)",
      indicatorCode: "NY.GDP.MKTP.CD",
      providerId: "world-bank",
      datasetId: "2",
      iso3List: ["IND"],
      periodStart: "2014",
      periodEnd: "2023",
      createdAt: new Date("2026-08-06T00:00:00Z"),
    });
    const res = await fastify.inject({
      method: "POST",
      url: "/api/data/favourites",
      payload: {
        label: "GDP (India)",
        indicatorCode: "NY.GDP.MKTP.CD",
        providerId: "world-bank",
        datasetId: "2",
        iso3List: ["ind"],
        periodStart: "2014",
        periodEnd: "2023",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(mockCreateFavourite).toHaveBeenCalledWith(
      TEST_USER_ID,
      expect.objectContaining({ iso3List: ["IND"], providerId: "world-bank", datasetId: "2" })
    );
    expect(res.json().id).toBe(7);
  });

  it("creates a FRED favourite with its real providerId, not silently relabelled", async () => {
    mockCreateFavourite.mockResolvedValue({
      id: 8,
      userId: TEST_USER_ID,
      label: "USD/INR",
      indicatorCode: "DEXINUS",
      providerId: "fred",
      datasetId: "17",
      iso3List: ["IND"],
      periodStart: "2020",
      periodEnd: "2024",
      createdAt: new Date("2026-08-22T00:00:00Z"),
    });
    const res = await fastify.inject({
      method: "POST",
      url: "/api/data/favourites",
      payload: {
        label: "USD/INR",
        indicatorCode: "DEXINUS",
        providerId: "fred",
        datasetId: "17",
        iso3List: ["IND"],
        periodStart: "2020",
        periodEnd: "2024",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(mockCreateFavourite).toHaveBeenCalledWith(
      TEST_USER_ID,
      expect.objectContaining({ providerId: "fred", datasetId: "17" })
    );
    expect(res.json().providerId).toBe("fred");
  });

  it("deletes a favourite scoped to the signed-in user", async () => {
    mockDeleteFavourite.mockResolvedValue(true);
    const res = await fastify.inject({ method: "DELETE", url: "/api/data/favourites/7" });
    expect(res.statusCode).toBe(204);
    expect(mockDeleteFavourite).toHaveBeenCalledWith(TEST_USER_ID, 7);
  });

  it("404s deleting a favourite that doesn't belong to the signed-in user (or doesn't exist)", async () => {
    mockDeleteFavourite.mockResolvedValue(false);
    const res = await fastify.inject({ method: "DELETE", url: "/api/data/favourites/7" });
    expect(res.statusCode).toBe(404);
  });

  it("returns 503 when the catalog is unreachable", async () => {
    mockFetchFavourites.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({ method: "GET", url: "/api/data/favourites" });
    expect(res.statusCode).toBe(503);
  });
});

describe("GET /api/data/browse (Gate 4 — the Browse tab)", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("400s without a provider", async () => {
    const res = await fastify.inject({ method: "GET", url: "/api/data/browse" });
    expect(res.statusCode).toBe(400);
  });

  it("returns FRED releases for provider=fred", async () => {
    mockFetchFredReleases.mockResolvedValue([
      { releaseId: "18", releaseName: "H.15 Selected Interest Rates", seriesCount: 99 },
    ]);
    const res = await fastify.inject({ method: "GET", url: "/api/data/browse?provider=fred" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      releases: [{ releaseId: "18", releaseName: "H.15 Selected Interest Rates", seriesCount: 99 }],
    });
    expect(mockFetchWbTopics).not.toHaveBeenCalled();
  });

  it("returns WB topics for provider=world-bank", async () => {
    mockFetchWbTopics.mockResolvedValue([
      { topicId: "3", topicName: "Economy & Growth", indicatorCount: 214 },
    ]);
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/browse?provider=world-bank",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      topics: [{ topicId: "3", topicName: "Economy & Growth", indicatorCount: 214 }],
    });
    expect(mockFetchFredReleases).not.toHaveBeenCalled();
  });

  it("returns 503 when the catalog is unreachable", async () => {
    mockFetchFredReleases.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({ method: "GET", url: "/api/data/browse?provider=fred" });
    expect(res.statusCode).toBe(503);
  });
});

describe("GET /api/data/catalog-freshness (Gate 5, 5.4)", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("returns per-provider last-synced timestamps", async () => {
    mockFetchCatalogFreshness.mockResolvedValue([
      { providerId: "fred", lastSyncedAt: "2026-08-22T00:00:00.000Z" },
      { providerId: "world-bank", lastSyncedAt: "2026-08-24T00:00:00.000Z" },
    ]);
    const res = await fastify.inject({ method: "GET", url: "/api/data/catalog-freshness" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      providers: [
        { providerId: "fred", lastSyncedAt: "2026-08-22T00:00:00.000Z" },
        { providerId: "world-bank", lastSyncedAt: "2026-08-24T00:00:00.000Z" },
      ],
    });
  });

  it("returns 503 when the catalog is unreachable", async () => {
    mockFetchCatalogFreshness.mockRejectedValue(new MockCatalogUnavailableError("down"));
    const res = await fastify.inject({ method: "GET", url: "/api/data/catalog-freshness" });
    expect(res.statusCode).toBe(503);
  });
});

describe("GET /api/data/fred/search-all (Gate 4 — the escape hatch)", () => {
  let fastify: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    fastify = await buildHarness();
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("400s without a query", async () => {
    const res = await fastify.inject({ method: "GET", url: "/api/data/fred/search-all" });
    expect(res.statusCode).toBe(400);
  });

  it("returns live FRED results, metadata only", async () => {
    mockSearchFredLive.mockResolvedValue([
      {
        id: "GDPC1",
        title: "Real Gross Domestic Product",
        units: "Bil. Chn. 2017$",
        frequency: "Q",
        observationStart: "1947-01-01",
        observationEnd: "2025-04-01",
        lastUpdated: "2025-05-29 07:56:03-05",
        url: "https://fred.stlouisfed.org/series/GDPC1",
      },
    ]);
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/fred/search-all?q=real+gdp",
    });
    expect(res.statusCode).toBe(200);
    expect(mockSearchFredLive).toHaveBeenCalledWith("real gdp", undefined);
    expect(res.json().results[0].id).toBe("GDPC1");
    expect(res.json().results[0].url).toBe("https://fred.stlouisfed.org/series/GDPC1");
  });

  it("forwards the selected country to searchFredLive (CPO live-browser review, 2026-08-23, finding C — the hatch otherwise ignores the country filter)", async () => {
    mockSearchFredLive.mockResolvedValue([]);
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/fred/search-all?q=debt&country=India",
    });
    expect(res.statusCode).toBe(200);
    expect(mockSearchFredLive).toHaveBeenCalledWith("debt", "India");
  });

  it("returns 503 (not a thrown 500) when FRED itself is unreachable — isolated from the ranked results route", async () => {
    mockSearchFredLive.mockRejectedValue(new MockCatalogUnavailableError("FRED down"));
    const res = await fastify.inject({
      method: "GET",
      url: "/api/data/fred/search-all?q=gdp",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("data_provider_unavailable");
  });
});

describe("simple.data routes — auth", () => {
  it("401s when the auth hook rejects the request", async () => {
    const fastify = await buildHarness({ requireAuth: true });
    const res = await fastify.inject({ method: "GET", url: "/api/data/indicators?q=GDP" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("401s on /api/data/countries too", async () => {
    const fastify = await buildHarness({ requireAuth: true });
    const res = await fastify.inject({ method: "GET", url: "/api/data/countries" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("401s on /api/data/favourites too", async () => {
    const fastify = await buildHarness({ requireAuth: true });
    const res = await fastify.inject({ method: "GET", url: "/api/data/favourites" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });
});
