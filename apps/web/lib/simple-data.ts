"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "./api";
import { formatCompactNumber } from "./number-format";

export interface SimpleDataPoint {
  period: string;
  value: number;
}

export interface SimpleDataAvailability {
  requested: string[];
  available: string[];
  missing: string[];
  /**
   * Requested countries we've actually checked (indicator_coverage has been
   * warmed for them), regardless of whether data was found. A country absent
   * from both `available` and `covered` has never been checked — the pane
   * must render that as unknown, not as confirmed no-data (coverage brief §2).
   */
  covered: string[];
  label?: string;
}

/** One unit-variant within a concept family. */
export interface SimpleDataVariant {
  seriesKey: string;
  code: string;
  title: string;
  unit: string | null;
  variantLabel: string;
  availability?: SimpleDataAvailability;
}

/** One concept row — a family of unit-variants, metadata only, no series data yet. */
export interface SimpleDataFamilyResult {
  conceptName: string;
  familyStem: string;
  providerId: string;
  datasetId: string;
  datasetName: string;
  /** The upstream publisher behind a re-published series (BLS, OECD, ...). Null for a WB row. */
  upstreamSourceName: string | null;
  /** A country bound INTO the concept (a FRED row like DEXINUS). Null for a WB row. */
  boundIso3: string | null;
  nativeFrequency: "A" | "Q" | "M";
  variants: SimpleDataVariant[];
}

/** Full series for one selected variant, fetched lazily on selection. */
export interface SimpleDataIndicator {
  seriesKey: string;
  providerId: string;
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
  /** `FredLicence` as a string, or null for a WB row (Gate 5, 5.1). */
  licence: string | null;
  /** Full citation text — must travel to canvas/export (Gate 5, 5.2). */
  citation: string;
  /** "As published on", distinct from `latestPeriod` ("period covered") — Gate 5, 5.3. */
  asPublishedOn: string | null;
}

interface SearchResponse {
  results: SimpleDataFamilyResult[];
  country: string;
}

/** One selectable country — real countries only, World Bank aggregates excluded server-side. */
export interface SimpleDataCountry {
  iso3: string;
  name: string;
}

interface CountriesResponse {
  countries: SimpleDataCountry[];
}

/**
 * The World Bank's catalog names are not what analysts type. Measured against
 * the real 217-country list on 2026-08-05: of 21 common country names probed,
 * **10 returned zero results** from a plain name/iso3 substring match —
 * including Vietnam, Turkey and South Korea. "Viet Nam" carries a space,
 * "Turkiye" is spelled the Turkish way, "Korea, Rep." leads with the wrong
 * word. Typing the ordinary English name got "no countries match", which
 * reads as "we don't have Vietnam" when we hold 65 years of its data.
 *
 * Only aliases where the everyday name is NOT already a substring of the
 * catalog name belong here — "Russia" already finds "Russian Federation",
 * "Egypt" already finds "Egypt, Arab Rep.", so neither needs an entry.
 */
const COUNTRY_NAME_ALIASES: Record<string, string[]> = {
  VNM: ["vietnam"],
  TUR: ["turkey"],
  KOR: ["south korea"],
  PRK: ["north korea"],
  SVK: ["slovakia"],
  LAO: ["laos"],
  KGZ: ["kyrgyzstan"],
  CPV: ["cape verde"],
  CIV: ["ivory coast"],
  CZE: ["czech republic"],
  MMR: ["burma"],
  SWZ: ["swaziland"],
  TLS: ["east timor"],
  NLD: ["holland"],
  ARE: ["uae"],
  GBR: ["uk", "great britain", "england"],
  USA: ["usa", "america"],
};

/**
 * Substring match over the catalog name and iso3, plus the alias table above.
 * Used by the country picker so an analyst who types what they say out loud
 * finds the country.
 */
export function countryMatchesQuery(country: SimpleDataCountry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (country.name.toLowerCase().includes(q)) return true;
  if (country.iso3.toLowerCase().includes(q)) return true;
  return (COUNTRY_NAME_ALIASES[country.iso3] ?? []).some((alias) => alias.includes(q));
}

/**
 * The 217-country list backing the picker (countries brief §2). Small and
 * static, so it's fetched once per module load and shared across every
 * mount — reopening the pane, or a second pane instance, doesn't refire it.
 */
let countriesRequest: Promise<SimpleDataCountry[]> | null = null;

function fetchCountriesOnce(): Promise<SimpleDataCountry[]> {
  if (!countriesRequest) {
    countriesRequest = apiFetch<CountriesResponse>("/api/data/countries")
      .then((response) => (Array.isArray(response.countries) ? response.countries : []))
      .catch((error: unknown) => {
        countriesRequest = null; // let the next mount retry rather than caching a failure
        throw error;
      });
  }
  return countriesRequest;
}

export function useCountries() {
  const [countries, setCountries] = useState<SimpleDataCountry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCountriesOnce()
      .then((result) => {
        if (!cancelled) {
          setCountries(result);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { countries, loading, error };
}

const SEARCH_DEBOUNCE_MS = 300;

/**
 * Search-first over the full public-indicator corpus (2,898 indicators
 * across 6 World Bank source databases via `@simplesurface/simple-data`)
 * — the only curation is what the analyst types, never an editorial
 * shortlist. Debounced so keystrokes don't each fire a request. Returns
 * concept families, not a flat variant list — grouping is the point.
 */
export function useIndicatorSearch(query: string, country: string) {
  const [results, setResults] = useState<SimpleDataFamilyResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: trimmed, country });
      apiFetch<SearchResponse>(`/api/data/indicators?${params.toString()}`)
        .then((response) => {
          if (cancelled) return;
          setResults(Array.isArray(response.results) ? response.results : []);
          setError(null);
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setResults([]);
          setError(reason instanceof Error ? reason : new Error(String(reason)));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, country]);

  return { results, loading, error };
}

/** Identifies one selected variant within its family, enough to fetch its series. */
export interface SelectedVariant {
  datasetId: string;
  code: string;
}

/**
 * Fetches the full series for one selected variant, on demand.
 *
 * Takes the dataset/code as separate PRIMITIVES rather than a
 * `SelectedVariant` object, deliberately. The effect below depends on its
 * inputs by identity, so an object argument built inline at the call site —
 * which is the natural way to write it — is a fresh reference on every
 * render. The effect then refires, calls setLoading, triggers a re-render,
 * and builds another new object: a hot loop. Measured in production on
 * 2026-08-05 at ~8 requests/second, sustained for as long as the pane was
 * open, with the chart stuck on "loading" because no response ever got to
 * settle before the next request replaced it.
 *
 * Primitives compare by value, so the loop cannot be reintroduced by a
 * caller. Pass null for both to clear.
 */
export function useIndicatorSeries(
  providerId: string | null,
  datasetId: string | null,
  code: string | null,
  country: string
) {
  const [series, setSeries] = useState<SimpleDataIndicator | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!providerId || !datasetId || !code) {
      setSeries(null);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({
      provider: providerId,
      dataset: datasetId,
      code,
      country,
    });
    apiFetch<SimpleDataIndicator>(`/api/data/series?${params.toString()}`)
      .then((response) => {
        if (cancelled) return;
        setSeries(response);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setSeries(null);
        setError(reason instanceof Error ? reason : new Error(String(reason)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [providerId, datasetId, code, country]);

  return { series, loading, error };
}

/** One saved indicator (closeout brief item 2 — Saved, built for real). */
export interface SimpleDataFavourite {
  id: number;
  label: string;
  indicatorCode: string;
  providerId: string;
  datasetId: string;
  iso3List: string[];
  periodStart: string;
  periodEnd: string;
  createdAt: string;
}

export interface NewSimpleDataFavourite {
  label: string;
  indicatorCode: string;
  providerId: string;
  datasetId: string;
  iso3List: string[];
  periodStart: string;
  periodEnd: string;
}

interface FavouritesResponse {
  favourites: SimpleDataFavourite[];
}

/**
 * Per-user saved indicators, fetched on mount and kept in sync locally on
 * save/remove (no extra round-trip to re-list after a mutation — the server
 * response/removed id is enough to update the array in place).
 */
export function useFavourites() {
  const [favourites, setFavourites] = useState<SimpleDataFavourite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<FavouritesResponse>("/api/data/favourites")
      .then((response) => {
        if (!cancelled) {
          setFavourites(Array.isArray(response.favourites) ? response.favourites : []);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(input: NewSimpleDataFavourite): Promise<SimpleDataFavourite> {
    const created = await apiFetch<SimpleDataFavourite>("/api/data/favourites", {
      method: "POST",
      body: JSON.stringify(input),
    });
    setFavourites((prev) => [created, ...prev]);
    return created;
  }

  async function remove(id: number): Promise<void> {
    await apiFetch<void>(`/api/data/favourites/${id}`, { method: "DELETE" });
    setFavourites((prev) => prev.filter((f) => f.id !== id));
  }

  return { favourites, loading, error, save, remove };
}

export function formatDataValue(value: number, unit: string | null): string {
  return formatCompactNumber(value, unit);
}

// ────────────────────────────────────────────────────────────────
// Browse tab (Gate 4) — "doors by intent, not by source": FRED releases and
// WB topics, each with a series count.
// ────────────────────────────────────────────────────────────────

export interface SimpleDataFredRelease {
  releaseId: string;
  releaseName: string;
  seriesCount: number;
}

export interface SimpleDataWbTopic {
  topicId: string;
  topicName: string;
  indicatorCount: number;
}

interface FredReleasesResponse {
  releases: SimpleDataFredRelease[];
}

interface WbTopicsResponse {
  topics: SimpleDataWbTopic[];
}

/** Gate 5, 5.4 — per-provider "catalog last synced" (see the API route's doc comment). */
export interface SimpleDataCatalogFreshness {
  providerId: string;
  lastSyncedAt: string;
}

interface CatalogFreshnessResponse {
  providers: SimpleDataCatalogFreshness[];
}

export function useCatalogFreshness() {
  const [providers, setProviders] = useState<SimpleDataCatalogFreshness[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<CatalogFreshnessResponse>("/api/data/catalog-freshness")
      .then((response) => {
        if (!cancelled) {
          setProviders(Array.isArray(response.providers) ? response.providers : []);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { providers, loading, error };
}

/** Static-ish reference data, same fetch-once-per-provider pattern as `useCountries`. */
const browseRequests = new Map<
  "fred" | "world-bank",
  Promise<SimpleDataFredRelease[] | SimpleDataWbTopic[]>
>();

export function useBrowse(provider: "fred" | "world-bank") {
  const [items, setItems] = useState<SimpleDataFredRelease[] | SimpleDataWbTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    let request = browseRequests.get(provider);
    if (!request) {
      request =
        provider === "fred"
          ? apiFetch<FredReleasesResponse>(`/api/data/browse?provider=${provider}`).then(
              (r) => r.releases
            )
          : apiFetch<WbTopicsResponse>(`/api/data/browse?provider=${provider}`).then(
              (r) => r.topics
            );
      request.catch(() => browseRequests.delete(provider)); // let the next mount retry
      browseRequests.set(provider, request);
    }
    request
      .then((result) => {
        if (!cancelled) {
          setItems(result);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason : new Error(String(reason)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider]);

  return { items, loading, error };
}

// ────────────────────────────────────────────────────────────────
// "Search all of FRED" escape hatch (Gate 4, CPO spec) — read-only,
// metadata-only, zero writes. Its own hook, own error state, own debounce:
// deliberately never shares state with `useIndicatorSearch` so a slow or
// unavailable FRED can never affect the ranked local results — that
// isolation is the property this design exists for, not an implementation
// detail.
// ────────────────────────────────────────────────────────────────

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

interface FredSearchAllResponse {
  results: FredEscapeHatchResult[];
}

const ESCAPE_HATCH_DEBOUNCE_MS = 400;

export function useFredEscapeHatchSearch(query: string, countryName?: string) {
  const [results, setResults] = useState<FredEscapeHatchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: trimmed });
      // Folds the pane's selected country into FRED's own search text — the
      // hatch otherwise has no country signal at all (CPO live-browser
      // review, 2026-08-23, finding C).
      if (countryName) params.set("country", countryName);
      apiFetch<FredSearchAllResponse>(`/api/data/fred/search-all?${params.toString()}`)
        .then((response) => {
          if (cancelled) return;
          setResults(Array.isArray(response.results) ? response.results : []);
          setError(null);
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setResults([]);
          setError(reason instanceof Error ? reason : new Error(String(reason)));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, ESCAPE_HATCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, countryName]);

  return { results, loading, error };
}
