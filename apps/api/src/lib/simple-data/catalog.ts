/**
 * simple.data's public-indicator catalog, backed by `@simplesurface/simple-data`.
 *
 * This was briefly an HTTP client against a separately-running DataBlitz dev
 * server. That package now lives in this monorepo (`packages/simple-data`), so
 * we call it as a library: no network hop, no second deploy target, no service
 * that can be down independently of the API.
 *
 * The catalog keeps its OWN database (`SIMPLE_DATA_DATABASE_URL`). It is public
 * reference data — a ~30k-row World Bank indicator catalog plus a read-through
 * observation cache — with no tenant dimension and no RLS, and it is rebuildable
 * from the World Bank at any time. Keeping it out of the application database
 * keeps its four migrations off the journal that runs against production, and
 * lets it be resynced or dropped without touching customer data.
 */

import {
  createDb,
  createFavourite,
  deleteFavourite,
  findCatalogedFredCodes,
  FRED_PROVIDER_ID,
  FredClient,
  fredSeriesUrl,
  getFredSeries,
  getSeries,
  listCountries,
  listFavourites,
  getCatalogFreshness,
  listFredReleases,
  listWbTopics,
  resolveIndicatorIdentity,
  search,
  WbClient,
  type BrowseFredRelease,
  type BrowseWbTopic,
  type CatalogFreshness,
  type Db,
  type Favourite,
  type NewFavourite,
  type WbFrequency,
} from "@simplesurface/simple-data";

export class CatalogUnavailableError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "CatalogUnavailableError";
  }
}

/**
 * One pool + one WB client per process, created on first use. `createDb` opens
 * a pg Pool, so building it per request would leak connections.
 *
 * `fred` is nullable, not required: FRED_API_KEY absent must not break the
 * WB path (countries/search/favourites all keep working). Anything that
 * genuinely needs FRED — a FRED series fetch, the escape hatch — fails with
 * a clear `CatalogUnavailableError` instead of the whole catalog refusing to
 * start.
 */
let cached: { db: Db; wb: WbClient; fred: FredClient | null } | null = null;

function catalog(): { db: Db; wb: WbClient; fred: FredClient | null } {
  if (!cached) {
    const url = process.env.SIMPLE_DATA_DATABASE_URL;
    if (!url) {
      throw new CatalogUnavailableError(
        "SIMPLE_DATA_DATABASE_URL is not set — the simple.data catalog database is not configured."
      );
    }
    const fredApiKey = process.env.FRED_API_KEY;
    cached = {
      db: createDb(url).db,
      wb: new WbClient(),
      fred: fredApiKey ? new FredClient({ apiKey: fredApiKey }) : null,
    };
  }
  return cached;
}

function requireFred(fred: FredClient | null): FredClient {
  if (!fred) {
    throw new CatalogUnavailableError(
      "FRED_API_KEY is not set — FRED-backed reads are not available."
    );
  }
  return fred;
}

async function guarded<T>(
  what: string,
  run: (ctx: { db: Db; wb: WbClient; fred: FredClient | null }) => Promise<T>
): Promise<T> {
  let ctx: { db: Db; wb: WbClient; fred: FredClient | null };
  try {
    ctx = catalog();
  } catch (err) {
    if (err instanceof CatalogUnavailableError) throw err;
    throw new CatalogUnavailableError(`simple.data catalog unavailable: ${what}`, err);
  }
  try {
    return await run(ctx);
  } catch (err) {
    if (err instanceof CatalogUnavailableError) throw err;
    throw new CatalogUnavailableError(`simple.data catalog failed: ${what}`, err);
  }
}

export interface CatalogIndicatorVariant {
  code: string;
  name: string;
  unit: string;
  variantLabel: string;
  availability?: {
    requested: string[];
    available: string[];
    missing: string[];
    covered: string[];
    label?: string;
  };
}

export interface CatalogIndicatorFamily {
  conceptName: string;
  familyStem: string;
  providerId: string;
  sourceId: string;
  sourceName: string;
  /** The upstream publisher behind a re-published series (BLS, OECD, ...). NULL for a WB row. */
  upstreamSourceName: string | null;
  /** A country bound INTO the concept (a FRED row like DEXINUS). NULL for a WB row. */
  boundIso3: string | null;
  nativeFrequency: "A" | "Q" | "M";
  variants: CatalogIndicatorVariant[];
}

/**
 * Returns families, not a flattened variant list (brief §2.2) — grouping is
 * the core of the search design, and flattening here threw it away. The
 * concept-count limit lives entirely in `search()` (packages/simple-data);
 * this layer no longer applies its own separate variant-counting cap, which
 * is what silently hid ~85% of GDP's matches (brief §1b).
 */
export async function searchCatalogIndicators(
  query: string,
  opts: { country?: string } = {}
): Promise<CatalogIndicatorFamily[]> {
  return guarded(`search ${query}`, async ({ db }) => {
    const families = await search(db, query, {
      countries: opts.country ? [opts.country] : undefined,
    });
    return families.map((family) => ({
      conceptName: family.conceptName,
      familyStem: family.familyStem,
      // Gate 4: these three used to be dropped here, silently forcing every
      // result to read as a World Bank row downstream regardless of what
      // search() actually returned.
      providerId: family.variants[0]!.providerId,
      sourceId: family.datasetId,
      sourceName: family.variants[0]!.datasetName,
      upstreamSourceName: family.variants[0]!.upstreamSourceName,
      boundIso3: family.variants[0]!.boundIso3,
      nativeFrequency: family.variants[0]!.nativeFrequency,
      variants: family.variants.map((v) => ({
        code: v.code,
        name: v.name,
        unit: v.unit,
        variantLabel: v.variantLabel,
        availability: v.availability,
      })),
    }));
  });
}

export interface CatalogCountry {
  iso3: string;
  name: string;
}

/** Real countries only — aggregates are excluded at the query level, see `listCountries`. */
export async function fetchCatalogCountries(): Promise<CatalogCountry[]> {
  return guarded("countries", async ({ db }) => listCountries(db));
}

export interface CatalogIndicatorIdentity {
  code: string;
  name: string;
  unit: string;
  providerId: string;
  sourceId: string;
  sourceName: string;
  /** `FredLicence` as a string, or null for a WB row (Gate 5 — see indicators.licence). */
  licence: string | null;
}

export async function fetchCatalogIndicator(
  providerId: string,
  sourceId: string,
  code: string
): Promise<CatalogIndicatorIdentity> {
  return guarded(`indicator ${providerId}:${sourceId}:${code}`, async ({ db }) => {
    const resolution = await resolveIndicatorIdentity(db, code);
    // A bare code can exist under several (provider, dataset) pairs. The
    // caller already knows which one it wants, so select that one rather
    // than re-refusing — the ambiguity was resolved when the analyst picked
    // the result. Disambiguates on BOTH providerId and sourceId (Gate 4) —
    // a WB dataset id and a FRED release id are both small numeric strings
    // and could otherwise collide.
    const match =
      resolution.kind === "resolved"
        ? resolution.identity.datasetId === sourceId &&
          resolution.identity.providerId === providerId
          ? resolution.identity
          : undefined
        : resolution.kind === "ambiguous"
          ? resolution.candidates.find(
              (c) => c.datasetId === sourceId && c.providerId === providerId
            )
          : undefined;
    if (!match) {
      throw new CatalogUnavailableError(`indicator ${providerId}:${sourceId}:${code} not found`);
    }
    return {
      code: match.code,
      name: match.name,
      unit: match.unit,
      providerId: match.providerId,
      sourceId: match.datasetId,
      sourceName: match.datasetName,
      licence: match.licence,
    };
  });
}

export interface CatalogObservation {
  /** Null for a zero-dimension FRED series (no bound country at all). */
  iso3: string | null;
  period: string;
  value: number | null;
}

export interface CatalogSeriesResult {
  providerId: string;
  sourceId: string;
  indicatorCode: string;
  observations: CatalogObservation[];
  /**
   * The citation text + vintage every series carries at the package level
   * (`buildAttribution`) but which, before Gate 5, was dropped exactly here
   * — the route boundary — rather than reaching the pane or an export
   * (Gate 5 brief, 5.2).
   */
  citation: string;
  asPublishedOn: string | null;
}

export type CatalogFavourite = Favourite;
export type NewCatalogFavourite = NewFavourite;

/** Closeout brief item 2 — Saved, per-user via the existing `user_favourites` table. */
export async function fetchCatalogFavourites(userId: string): Promise<CatalogFavourite[]> {
  return guarded("favourites list", async ({ db }) => listFavourites(db, userId));
}

export async function createCatalogFavourite(
  userId: string,
  input: NewCatalogFavourite
): Promise<CatalogFavourite> {
  return guarded("favourites create", async ({ db }) => createFavourite(db, userId, input));
}

export async function deleteCatalogFavourite(userId: string, id: number): Promise<boolean> {
  return guarded("favourites delete", async ({ db }) => deleteFavourite(db, userId, id));
}

export async function fetchCatalogSeries(opts: {
  providerId: string;
  sourceId: string;
  code: string;
  country: string;
  from: string | number;
  to: string | number;
  /** WB-only — `getFredSeries` derives frequency from the indicator's own catalog row instead. */
  frequency?: WbFrequency;
}): Promise<CatalogSeriesResult> {
  return guarded(
    `series ${opts.providerId}:${opts.sourceId}:${opts.code}`,
    async ({ db, wb, fred }) => {
      const result =
        opts.providerId === FRED_PROVIDER_ID
          ? await getFredSeries(
              db,
              requireFred(fred),
              opts.sourceId,
              opts.code,
              String(opts.from),
              String(opts.to)
            )
          : await getSeries(
              db,
              wb,
              opts.sourceId,
              opts.code,
              [opts.country],
              opts.from,
              opts.to,
              opts.frequency
            );
      return {
        providerId: opts.providerId,
        sourceId: result.datasetId,
        indicatorCode: result.indicatorCode,
        observations: result.observations.map((o) => ({
          iso3: o.iso3,
          period: o.period,
          value: o.value,
        })),
        citation: result.attribution.text,
        asPublishedOn: result.attribution.wbLastUpdated,
      };
    }
  );
}

/** Backs the pane's Browse tab (Gate 4) — FRED releases and WB topics, each with a series count. */
export async function fetchFredReleases(): Promise<BrowseFredRelease[]> {
  return guarded("browse fred releases", async ({ db }) => listFredReleases(db));
}

export async function fetchWbTopics(): Promise<BrowseWbTopic[]> {
  return guarded("browse wb topics", async ({ db }) => listWbTopics(db));
}

/** Gate 5, 5.4 — per-provider "catalog last synced" (see getCatalogFreshness's doc comment). */
export async function fetchCatalogFreshness(): Promise<CatalogFreshness[]> {
  return guarded("catalog freshness", async ({ db }) => getCatalogFreshness(db));
}

export interface FredEscapeHatchResult {
  id: string;
  title: string;
  units: string;
  frequency: string;
  observationStart: string;
  observationEnd: string;
  lastUpdated: string;
  url: string;
}

/**
 * The "search all of FRED" escape hatch (Gate 4, CPO spec) — one live FRED
 * call, everything the card needs in that single response. No fan-out
 * (deliberately no per-result release/publisher lookup), no writes: this
 * never touches `observations`/`series_cache` — it is read-only and
 * link-out, never promoted into the curated corpus.
 *
 * It reads `indicators` for one thing only: the panel's own label claims
 * these results are "outside our catalog, not ranked with the results
 * above." A raw FRED hit can be a series we already hold in the default
 * corpus — the search endpoint just didn't rank it for this query — and
 * without this filter the panel told the user we don't have a series we do
 * (CPO review, 2026-08-23; concrete case `GFDEBTN`, a Federal Reserve
 * release the sync had already walked). Excluding those here, not on the
 * client, keeps the claim enforced where it's made.
 *
 * `countryName` (human-readable, e.g. "India" — not an iso3 code, since this
 * is FRED's free-text search, not our own iso3-keyed coverage lookup) folds
 * the pane's selected country into the search text. Without it, the hatch
 * ignores the country filter entirely: a query for a generic term with
 * India selected still surfaced series for Japan, China, Germany, and seven
 * other countries before a single India result (CPO live-browser review,
 * 2026-08-23, finding C).
 */
export async function searchFredLive(
  query: string,
  countryName?: string
): Promise<FredEscapeHatchResult[]> {
  const searchText = countryName ? `${query} ${countryName}` : query;
  return guarded(`fred live search ${searchText}`, async ({ db, fred }) => {
    const page = await requireFred(fred).searchSeries({ searchText, limit: 20 });
    const cataloged = await findCatalogedFredCodes(
      db,
      page.seriess.map((row) => row.id)
    );
    return page.seriess
      .filter((row) => !cataloged.has(row.id))
      .map((row) => ({
        id: row.id,
        title: row.title,
        units: row.units_short,
        frequency: row.frequency_short,
        observationStart: row.observation_start,
        observationEnd: row.observation_end,
        lastUpdated: row.last_updated,
        url: fredSeriesUrl(row.id),
      }));
  });
}
