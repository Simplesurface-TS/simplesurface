/**
 * simple.data public-indicator gateway.
 *
 * Search and series data both come from the `@simplesurface/simple-data` package — the
 * full default corpus (2,898 indicators across 6 World Bank source databases),
 * not an editorial shortlist (see brief §5). Series responses are cached in
 * the already-provisioned Redis/Memorystore instance; when Redis is absent
 * the routes still work and simply read through to the service. Cache keys
 * include provider, dataset and code so collisions across future sources are
 * structurally impossible.
 */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { fredSeriesUrl } from "@simplesurface/simple-data";
import {
  CatalogUnavailableError,
  createCatalogFavourite,
  deleteCatalogFavourite,
  fetchCatalogCountries,
  fetchCatalogFavourites,
  fetchCatalogIndicator,
  fetchCatalogSeries,
  fetchCatalogFreshness,
  fetchFredReleases,
  fetchWbTopics,
  searchCatalogIndicators,
  searchFredLive,
  type CatalogCountry,
  type CatalogFavourite,
} from "../../lib/simple-data/catalog.js";

export const WORLD_BANK_PROVIDER_ID = "world-bank";
export const FRED_PROVIDER_ID = "fred";

export type SimpleDataProviderId = typeof WORLD_BANK_PROVIDER_ID | typeof FRED_PROVIDER_ID;

export interface SimpleDataVariant {
  seriesKey: string;
  code: string;
  title: string;
  unit: string | null;
  variantLabel: string;
  availability?: {
    requested: string[];
    available: string[];
    missing: string[];
    covered: string[];
    label?: string;
  };
}

export interface SimpleDataFamilyResult {
  conceptName: string;
  familyStem: string;
  providerId: SimpleDataProviderId;
  datasetId: string;
  datasetName: string;
  /** The upstream publisher behind a re-published series (BLS, OECD, ...). Null for a WB row. */
  upstreamSourceName: string | null;
  /** A country bound INTO the concept (a FRED row like DEXINUS). Null for a WB row. */
  boundIso3: string | null;
  nativeFrequency: "A" | "Q" | "M";
  variants: SimpleDataVariant[];
}

export interface SimpleDataPoint {
  period: string;
  value: number;
}

export interface SimpleDataSeries {
  seriesKey: string;
  providerId: SimpleDataProviderId;
  datasetId: string;
  datasetName: string;
  code: string;
  title: string;
  unit: string | null;
  countryCode: string;
  points: SimpleDataPoint[];
  latestPeriod: string;
  latestValue: number;
  retrievedAt: string;
  sourceUrl: string;
  /**
   * `FredLicence` as a string, or null for a WB row (Gate 5, 5.1). The
   * obligation this promises — citation, or something stricter — is
   * actually carried by `citation`, not by this label alone.
   */
  licence: string | null;
  /**
   * The full citation text (`fredAttributionText` / `CC_BY_ATTRIBUTION`)
   * every admitted series is supposed to carry, per the Gate 0 promise that
   * "carrying a citation is the one thing this product structurally does."
   * Computed by the package (`buildAttribution`) but dropped at this route
   * boundary before Gate 5 — the pane's "Source identity" block showed the
   * provider:dataset:code composite key instead, which is identity, not
   * citation (Gate 5 brief, 5.2). Gate 5.2 threads it through to the canvas
   * chart block too, so it survives a Word/PowerPoint export.
   */
  citation: string;
  /**
   * "As published on" — when FRED/WB last updated or revised this series,
   * distinct from `latestPeriod` ("period covered"). Gate 5, 5.3: half of
   * "as of when" was already structural (the period stamp); this is the
   * other half.
   */
  asPublishedOn: string | null;
}

export function compositeSeriesKey(providerId: string, datasetId: string, code: string): string {
  return `${providerId}:${datasetId}:${code}`;
}

const searchQuerySchema = z.object({
  q: z.string().trim().min(1),
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/)
    .default("IND"),
});

const seriesQuerySchema = z.object({
  provider: z.enum([WORLD_BANK_PROVIDER_ID, FRED_PROVIDER_ID]).default(WORLD_BANK_PROVIDER_ID),
  dataset: z.string().trim().min(1),
  code: z.string().trim().min(1),
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/)
    .default("IND"),
  start_year: z.coerce.number().int().min(1960).max(2100).default(2014),
  end_year: z.coerce.number().int().min(1960).max(2100).default(new Date().getUTCFullYear()),
});

export interface SimpleDataFavourite {
  id: number;
  label: string;
  indicatorCode: string;
  providerId: SimpleDataProviderId;
  datasetId: string;
  iso3List: string[];
  periodStart: string;
  periodEnd: string;
  createdAt: string;
}

function toApiFavourite(row: CatalogFavourite): SimpleDataFavourite {
  return {
    id: row.id,
    label: row.label,
    indicatorCode: row.indicatorCode,
    providerId: row.providerId as SimpleDataProviderId,
    datasetId: row.datasetId,
    iso3List: row.iso3List,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    createdAt: row.createdAt.toISOString(),
  };
}

const createFavouriteSchema = z.object({
  label: z.string().trim().min(1).max(200),
  indicatorCode: z.string().trim().min(1),
  providerId: z.enum([WORLD_BANK_PROVIDER_ID, FRED_PROVIDER_ID]),
  datasetId: z.string().trim().min(1),
  iso3List: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z]{3}$/)
    )
    .min(1),
  periodStart: z.string().trim().min(1),
  periodEnd: z.string().trim().min(1),
});

const favouriteIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const SERIES_CACHE_TTL_SECONDS = 60 * 60 * 12;

function seriesCacheKey(
  providerId: string,
  datasetId: string,
  code: string,
  country: string,
  from: string,
  to: string
) {
  // providerId included (Gate 4) — a WB dataset id and a FRED release id are
  // both small numeric strings and could otherwise collide in this key.
  //
  // v2 -> v3 (Gate 5): SimpleDataSeries gained citation/licence/asPublishedOn
  // fields this gate. Caught live on staging post-deploy: a pre-existing v2
  // cache entry (DEXINUS, warmed earlier in the same session) kept serving
  // the old, field-incomplete shape for up to SERIES_CACHE_TTL_SECONDS (12h)
  // after the new code was already live — the new frontend code degraded
  // silently (missing fields just don't render) rather than erroring, which
  // is what let it go unnoticed until compared against a genuine cache miss.
  // Bump this version string on every future change to what SimpleDataSeries
  // carries, not just ones that change existing fields' meaning.
  return ["simple-data", "v3", providerId, datasetId, code, country, from, to].join(":");
}

async function loadSeries(
  fastify: FastifyInstance,
  input: {
    providerId: SimpleDataProviderId;
    datasetId: string;
    code: string;
    country: string;
    from: string;
    to: string;
  }
): Promise<SimpleDataSeries> {
  const key = seriesCacheKey(
    input.providerId,
    input.datasetId,
    input.code,
    input.country,
    input.from,
    input.to
  );
  if (fastify.redis) {
    try {
      const cached = await fastify.redis.get(key);
      if (cached) return JSON.parse(cached) as SimpleDataSeries;
    } catch (error) {
      fastify.log.warn({ err: error, key }, "simple.data cache read failed; reading provider");
    }
  }

  const [identity, seriesResult] = await Promise.all([
    fetchCatalogIndicator(input.providerId, input.datasetId, input.code),
    fetchCatalogSeries({
      providerId: input.providerId,
      sourceId: input.datasetId,
      code: input.code,
      country: input.country,
      from: input.from,
      to: input.to,
    }),
  ]);

  const points = seriesResult.observations
    .filter(
      (obs): obs is (typeof seriesResult.observations)[number] & { value: number } =>
        typeof obs.value === "number" && Number.isFinite(obs.value)
    )
    .map((obs) => ({ period: obs.period, value: obs.value }))
    .sort((a, b) => a.period.localeCompare(b.period));

  const latest = points.at(-1);
  if (!latest) {
    throw new CatalogUnavailableError(
      `no published observations for ${input.providerId}:${input.datasetId}:${input.code} (${input.country})`
    );
  }

  const sourceUrl =
    input.providerId === FRED_PROVIDER_ID
      ? fredSeriesUrl(input.code)
      : `https://api.worldbank.org/v2/country/${input.country}/indicator/${input.code}?source=${input.datasetId}`;

  const series: SimpleDataSeries = {
    seriesKey: compositeSeriesKey(input.providerId, input.datasetId, input.code),
    providerId: input.providerId,
    datasetId: input.datasetId,
    datasetName: identity.sourceName,
    code: identity.code,
    title: identity.name,
    unit: identity.unit || null,
    countryCode: input.country,
    points,
    latestPeriod: latest.period,
    latestValue: latest.value,
    retrievedAt: new Date().toISOString(),
    sourceUrl,
    licence: identity.licence,
    citation: seriesResult.citation,
    asPublishedOn: seriesResult.asPublishedOn,
  };

  if (fastify.redis) {
    try {
      await fastify.redis.set(key, JSON.stringify(series), "EX", SERIES_CACHE_TTL_SECONDS);
    } catch (error) {
      fastify.log.warn({ err: error, key }, "simple.data cache write failed");
    }
  }
  return series;
}

// Small, static reference data (217 rows) — one in-process cache per API
// instance rather than a per-keystroke DB hit or a Redis round-trip. A
// 1-hour TTL means a catalog resync is picked up without a redeploy, without
// pretending this needs the same freshness machinery as live indicator data.
const COUNTRIES_CACHE_TTL_MS = 60 * 60 * 1000;
let countriesCache: { countries: CatalogCountry[]; expiresAt: number } | null = null;

async function loadCountries(): Promise<CatalogCountry[]> {
  if (countriesCache && countriesCache.expiresAt > Date.now()) {
    return countriesCache.countries;
  }
  const countries = await fetchCatalogCountries();
  countriesCache = { countries, expiresAt: Date.now() + COUNTRIES_CACHE_TTL_MS };
  return countries;
}

export default async function dataRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/api/data/countries", async (request, reply) => {
    try {
      const countries = await loadCountries();
      return reply.send({ countries });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data countries provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  // Closeout brief item 2 — Saved, built for real (replaces the hardcoded
  // always-empty state). Scoped to the signed-in user via `authUser.id`,
  // never a client-supplied id.
  fastify.get("/api/data/favourites", async (request, reply) => {
    const userId = request.authUser!.id;
    try {
      const favourites = await fetchCatalogFavourites(userId);
      return reply.send({ favourites: favourites.map(toApiFavourite) });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data favourites provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  fastify.post("/api/data/favourites", async (request, reply) => {
    const parsed = createFavouriteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_favourite" });
    }
    const userId = request.authUser!.id;
    try {
      const favourite = await createCatalogFavourite(userId, {
        label: parsed.data.label,
        indicatorCode: parsed.data.indicatorCode,
        providerId: parsed.data.providerId,
        datasetId: parsed.data.datasetId,
        periodStart: parsed.data.periodStart,
        periodEnd: parsed.data.periodEnd,
        iso3List: parsed.data.iso3List.map((iso3) => iso3.toUpperCase()),
      });
      return reply.status(201).send(toApiFavourite(favourite));
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data favourites provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  fastify.delete("/api/data/favourites/:id", async (request, reply) => {
    const parsed = favouriteIdParamSchema.safeParse(request.params);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_favourite_id" });
    }
    const userId = request.authUser!.id;
    try {
      const deleted = await deleteCatalogFavourite(userId, parsed.data.id);
      if (!deleted) {
        return reply.status(404).send({ error: "favourite_not_found" });
      }
      return reply.status(204).send();
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data favourites provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  fastify.get("/api/data/indicators", async (request, reply) => {
    const parsed = searchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_data_query" });
    }
    const country = parsed.data.country.toUpperCase();

    let families;
    try {
      families = await searchCatalogIndicators(parsed.data.q, { country });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data search provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }

    // Gate 4: providerId/upstreamSourceName/boundIso3 now come from the real
    // search result instead of being hardcoded to world-bank on every row.
    const results: SimpleDataFamilyResult[] = families.map((family) => ({
      conceptName: family.conceptName,
      familyStem: family.familyStem,
      providerId: family.providerId as SimpleDataProviderId,
      datasetId: family.sourceId,
      datasetName: family.sourceName,
      upstreamSourceName: family.upstreamSourceName,
      boundIso3: family.boundIso3,
      nativeFrequency: family.nativeFrequency,
      variants: family.variants.map((variant) => ({
        seriesKey: compositeSeriesKey(family.providerId, family.sourceId, variant.code),
        code: variant.code,
        title: variant.name,
        unit: variant.unit || null,
        variantLabel: variant.variantLabel,
        availability: variant.availability,
      })),
    }));

    return reply.send({ results, country });
  });

  fastify.get("/api/data/series", async (request, reply) => {
    const parsed = seriesQuerySchema.safeParse(request.query);
    if (!parsed.success || parsed.data.end_year < parsed.data.start_year) {
      return reply.status(400).send({ error: "invalid_data_query" });
    }
    const country = parsed.data.country.toUpperCase();

    try {
      const series = await loadSeries(fastify, {
        providerId: parsed.data.provider,
        datasetId: parsed.data.dataset,
        code: parsed.data.code,
        country,
        from: String(parsed.data.start_year),
        to: String(parsed.data.end_year),
      });
      return reply.send(series);
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data series provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  // Gate 4 — the Browse tab: FRED's admitted releases and WB's topics, each
  // with a series count, so an analyst can start from a publication or
  // subject area instead of only ever a search term.
  fastify.get("/api/data/browse", async (request, reply) => {
    const parsed = z
      .object({ provider: z.enum([WORLD_BANK_PROVIDER_ID, FRED_PROVIDER_ID]) })
      .safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_browse_query" });
    }
    try {
      if (parsed.data.provider === FRED_PROVIDER_ID) {
        return reply.send({ releases: await fetchFredReleases() });
      }
      return reply.send({ topics: await fetchWbTopics() });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data browse provider unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  // Gate 5, 5.4 — "as of when" for the catalog itself, not just an
  // observation. Read-only surfacing only; see getCatalogFreshness's doc
  // comment (packages/simple-data/src/browse.ts) for why per-provider.
  fastify.get("/api/data/catalog-freshness", async (request, reply) => {
    try {
      return reply.send({ providers: await fetchCatalogFreshness() });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "simple.data catalog freshness unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });

  // Gate 4 — the "search all of FRED" escape hatch (CPO spec): read-only,
  // metadata-only, one live FRED call, never mixed into the ranked local
  // results. Zero writes to the catalog — nothing here ever touches
  // `indicators`/`observations`/`series_cache`.
  fastify.get("/api/data/fred/search-all", async (request, reply) => {
    const parsed = z
      .object({
        q: z.string().trim().min(1),
        country: z.string().trim().min(1).max(100).optional(),
      })
      .safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_data_query" });
    }
    try {
      const results = await searchFredLive(parsed.data.q, parsed.data.country);
      return reply.send({ results });
    } catch (error) {
      if (error instanceof CatalogUnavailableError) {
        request.log.warn({ err: error }, "FRED escape-hatch search unavailable");
        return reply.status(503).send({ error: "data_provider_unavailable" });
      }
      throw error;
    }
  });
}
