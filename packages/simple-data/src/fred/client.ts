import type { z } from "zod";
import { RateLimiter } from "../util/rate-limiter.js";
import {
  fredErrorSchema,
  fredObservationsResponseSchema,
  fredReleasesResponseSchema,
  fredReleaseSourcesResponseSchema,
  fredSeriesPageSchema,
  fredSeriesResponseSchema,
  fredSourcesResponseSchema,
  fredTagsResponseSchema,
  type FredObservationRow,
  type FredReleaseRow,
  type FredSeriesPage,
  type FredSeriesRow,
  type FredSourceRow,
  type FredTagRow,
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.stlouisfed.org/fred";

/**
 * FRED publishes a hard ceiling of 120 requests per minute per API key. We
 * pace below it rather than at it: a shared key is also used by the catalog
 * sync job and any live long-tail search, so leaving headroom keeps a bulk
 * sync from starving an analyst's interactive query.
 */
const DEFAULT_RATE_CAPACITY = 110;
const DEFAULT_RATE_WINDOW_MS = 60_000;

/** Max `limit` accepted by the catalog endpoints (search, releases, tags). */
export const FRED_MAX_CATALOG_LIMIT = 1000;
/** Max `limit` accepted by `/series/observations`. */
export const FRED_MAX_OBSERVATION_LIMIT = 100_000;

export interface FredClientOptions {
  apiKey: string;
  baseUrl?: string;
  /**
   * Concurrency is a secondary guard only — the rate limiter is what keeps us
   * inside FRED's ceiling. Kept low so a burst of parallel work does not
   * queue up long sleeps behind the limiter.
   */
  concurrency?: number;
  rateCapacity?: number;
  rateWindowMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class FredApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly errorCode?: number,
    readonly errorMessage?: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "FredApiError";
  }
}

/**
 * FRED confirmed the requested object does not exist, as opposed to a
 * transient failure. The distinction matters for the same reason it does on
 * the World Bank side: a network blip says nothing about whether the series
 * exists and must leave prior catalog state alone, whereas a definitive
 * not-found is a fact worth recording.
 *
 * VERIFIED LIVE 2026-08-20 against ids `ZZZZZZZZZZ`, `QQQQ9999` and
 * `GDPC1XXXX`: FRED answers HTTP 400 with
 * `{"error_code":400,"error_message":"Bad Request.  The series does not exist."}`.
 */
export class FredNotFoundError extends FredApiError {
  constructor(path: string, errorCode: number, errorMessage: string) {
    super(`FRED reports not found: ${path}: ${errorMessage}`, 400, errorCode, errorMessage);
    this.name = "FredNotFoundError";
  }
}

/**
 * Not-found classification, verified live — see {@link FredNotFoundError}.
 *
 * Deliberately narrow, because FRED overloads HTTP 400 across two very
 * different meanings and only one of them is a fact about the catalog:
 *
 *   "The series does not exist."              -> confirmed absence
 *   "Invalid value for variable series_id.
 *    Series IDs should be 25 or less
 *    alphanumeric characters."                -> OUR request was malformed
 *
 * The second is a bug on our side (an id with an underscore or over-length,
 * observed live while probing this). Recording it as a confirmed absence
 * would mark a live series dead on the strength of our own bad input, so
 * anything that is not an explicit "does not exist" stays a generic
 * {@link FredApiError} and leaves catalog state alone.
 */
export function isNotFoundError(errorCode: number, errorMessage: string): boolean {
  if (errorCode !== 400) return false;
  if (/invalid value for variable/i.test(errorMessage)) return false;
  return /does not exist|no series|not found/i.test(errorMessage);
}

function backoffMs(attempt: number): number {
  return 500 * 2 ** attempt;
}

function isRetryableTransport(err: unknown): boolean {
  if (err instanceof FredApiError) return false;
  if (err instanceof Error && err.name === "AbortError") return true;
  return err instanceof TypeError || err instanceof Error;
}

export class FredClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly limiter: RateLimiter;
  private readonly concurrency: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(opts: FredClientOptions) {
    if (!opts.apiKey) throw new Error("FredClient requires an apiKey");
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
    this.concurrency = opts.concurrency ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 45_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.limiter = new RateLimiter({
      capacity: opts.rateCapacity ?? DEFAULT_RATE_CAPACITY,
      windowMs: opts.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS,
      now: opts.now,
      sleep: opts.sleep,
    });
  }

  /**
   * Builds the request URL. The API key is injected here and ONLY here, and
   * never appears in `describe()` output — every error message, log line and
   * thrown stack quotes the redacted form. A 32-character FRED key leaking
   * into an exception that gets logged is a credential leak, and error paths
   * are exactly where that happens by accident.
   */
  private buildUrl(path: string, params: Record<string, string | number | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) search.set(key, String(value));
    }
    search.set("file_type", "json");
    search.set("api_key", this.apiKey);
    return `${this.baseUrl}${path}?${search.toString()}`;
  }

  /** Redacted request description, safe to put in errors and logs. */
  private describe(path: string, params: Record<string, string | number | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) search.set(key, String(value));
    }
    const query = search.toString();
    return query ? `${path}?${query}` : path;
  }

  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  private async request<T extends z.ZodTypeAny>(
    path: string,
    params: Record<string, string | number | undefined>,
    schema: T
  ): Promise<z.infer<T>> {
    const described = this.describe(path, params);
    return this.withSlot(async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        await this.limiter.acquire();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const res = await this.fetchImpl(this.buildUrl(path, params), {
            signal: controller.signal,
          });
          const body: unknown = await res.json().catch(() => undefined);

          // FRED signals every application error with a JSON envelope, and
          // pairs it with a non-2xx status. Parse the envelope first so a
          // definitive not-found is never mistaken for a transient 4xx.
          const parsedError = fredErrorSchema.safeParse(body);
          if (parsedError.success) {
            const { error_code, error_message } = parsedError.data;
            if (isNotFoundError(error_code, error_message)) {
              throw new FredNotFoundError(described, error_code, error_message);
            }
            // 429 is FRED's rate-limit rejection. It means our pacing was
            // wrong, not that the request was bad — back off and retry.
            if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
              lastErr = new FredApiError(
                `FRED ${res.status} on ${described}`,
                res.status,
                error_code,
                error_message
              );
              await this.sleep(backoffMs(attempt));
              continue;
            }
            throw new FredApiError(
              `FRED error ${error_code} on ${described}: ${error_message}`,
              res.status,
              error_code,
              error_message
            );
          }

          if (!res.ok) {
            if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
              lastErr = new FredApiError(`FRED ${res.status} on ${described}`, res.status);
              await this.sleep(backoffMs(attempt));
              continue;
            }
            throw new FredApiError(`FRED ${res.status} on ${described}`, res.status);
          }

          const parsed = schema.safeParse(body);
          if (!parsed.success) {
            throw new FredApiError(
              `FRED response failed validation: ${described}: ${parsed.error.message}`,
              res.status
            );
          }
          return parsed.data;
        } catch (err) {
          if (err instanceof FredApiError) throw err;
          lastErr = err;
          if (attempt < this.maxRetries && isRetryableTransport(err)) {
            await this.sleep(backoffMs(attempt));
            continue;
          }
          throw new FredApiError(
            `FRED request failed: ${described}`,
            undefined,
            undefined,
            undefined,
            err
          );
        } finally {
          clearTimeout(timer);
        }
      }
      throw new FredApiError(
        `FRED request failed after retries: ${described}`,
        undefined,
        undefined,
        undefined,
        lastErr
      );
    });
  }

  /**
   * Walks a paginated catalog endpoint. Pages are fetched SEQUENTIALLY, unlike
   * the World Bank client which fans them out — with a 120/min budget, a
   * parallel fan-out spends the whole minute's allowance in one burst and
   * stalls every other caller behind it.
   */
  private async fetchAllPages<T>(
    path: string,
    params: Record<string, string | number | undefined>,
    schema: z.ZodType<{ count: number; offset: number; limit: number }>,
    extract: (page: unknown) => T[],
    pageLimit: number
  ): Promise<T[]> {
    const rows: T[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.request(path, { ...params, limit: pageLimit, offset }, schema);
      const batch = extract(page);
      rows.push(...batch);
      offset += batch.length;
      if (batch.length === 0 || offset >= page.count) break;
    }
    return rows;
  }

  /** Metadata for one series. */
  async fetchSeries(seriesId: string): Promise<FredSeriesRow> {
    const res = await this.request("/series", { series_id: seriesId }, fredSeriesResponseSchema);
    const row = res.seriess[0];
    if (!row) {
      throw new FredNotFoundError(
        this.describe("/series", { series_id: seriesId }),
        400,
        "series lookup returned no rows"
      );
    }
    return row;
  }

  /**
   * Observations for one series.
   *
   * `realtimeStart` / `realtimeEnd` select the VINTAGE — the data as it stood
   * on that date, rather than as currently revised. Defaulting them to today
   * (FRED's own default) gives the latest revision; passing a past date is
   * what lets a published figure be reproduced exactly as it was cited.
   */
  async fetchObservations(
    seriesId: string,
    opts: {
      observationStart?: string;
      observationEnd?: string;
      realtimeStart?: string;
      realtimeEnd?: string;
      units?: string;
      frequency?: string;
      aggregationMethod?: string;
    } = {}
  ): Promise<FredObservationRow[]> {
    return this.fetchAllPages(
      "/series/observations",
      {
        series_id: seriesId,
        observation_start: opts.observationStart,
        observation_end: opts.observationEnd,
        realtime_start: opts.realtimeStart,
        realtime_end: opts.realtimeEnd,
        units: opts.units,
        frequency: opts.frequency,
        aggregation_method: opts.aggregationMethod,
      },
      fredObservationsResponseSchema,
      (page) => (page as { observations: FredObservationRow[] }).observations,
      FRED_MAX_OBSERVATION_LIMIT
    );
  }

  /**
   * One page of full-text search. Deliberately NOT auto-paginated: this backs
   * the interactive long-tail escape hatch, where the analyst wants the top
   * matches immediately, not every match eventually.
   */
  async searchSeries(opts: {
    searchText: string;
    searchType?: "full_text" | "series_id";
    tagNames?: string[];
    excludeTagNames?: string[];
    orderBy?: string;
    sortOrder?: "asc" | "desc";
    limit?: number;
    offset?: number;
  }): Promise<FredSeriesPage> {
    return this.request(
      "/series/search",
      {
        search_text: opts.searchText,
        search_type: opts.searchType,
        tag_names: opts.tagNames?.join(";"),
        exclude_tag_names: opts.excludeTagNames?.join(";"),
        order_by: opts.orderBy,
        sort_order: opts.sortOrder,
        limit: Math.min(opts.limit ?? FRED_MAX_CATALOG_LIMIT, FRED_MAX_CATALOG_LIMIT),
        offset: opts.offset ?? 0,
      },
      fredSeriesPageSchema
    );
  }

  /**
   * Every tag on a series. This is the only way to learn a series' geography
   * and — the reason it is on the critical path — its licence status, since
   * `copyrighted: citation required` is a tag and not a metadata field.
   */
  async fetchSeriesTags(seriesId: string): Promise<FredTagRow[]> {
    return this.fetchAllPages(
      "/series/tags",
      { series_id: seriesId },
      fredTagsResponseSchema,
      (page) => (page as { tags: FredTagRow[] }).tags,
      FRED_MAX_CATALOG_LIMIT
    );
  }

  /** Every release. ~few hundred rows; the spine of catalog enumeration. */
  async fetchReleases(): Promise<FredReleaseRow[]> {
    return this.fetchAllPages(
      "/releases",
      {},
      fredReleasesResponseSchema,
      (page) => (page as { releases: FredReleaseRow[] }).releases,
      FRED_MAX_CATALOG_LIMIT
    );
  }

  /** Every series belonging to one release. */
  async fetchReleaseSeries(
    releaseId: number,
    opts: { tagNames?: string[]; excludeTagNames?: string[] } = {}
  ): Promise<FredSeriesRow[]> {
    return this.fetchAllPages(
      "/release/series",
      {
        release_id: releaseId,
        tag_names: opts.tagNames?.join(";"),
        exclude_tag_names: opts.excludeTagNames?.join(";"),
      },
      fredSeriesPageSchema,
      (page) => (page as { seriess: FredSeriesRow[] }).seriess,
      FRED_MAX_CATALOG_LIMIT
    );
  }

  /** Every series matching ALL the given tags. */
  async fetchTagSeries(
    tagNames: string[],
    opts: { excludeTagNames?: string[] } = {}
  ): Promise<FredSeriesRow[]> {
    return this.fetchAllPages(
      "/tags/series",
      {
        tag_names: tagNames.join(";"),
        exclude_tag_names: opts.excludeTagNames?.join(";"),
      },
      fredSeriesPageSchema,
      (page) => (page as { seriess: FredSeriesRow[] }).seriess,
      FRED_MAX_CATALOG_LIMIT
    );
  }

  /** Upstream data providers behind FRED series (BEA, BLS, OECD, ...). */
  async fetchSources(): Promise<FredSourceRow[]> {
    return this.fetchAllPages(
      "/sources",
      {},
      fredSourcesResponseSchema,
      (page) => (page as { sources: FredSourceRow[] }).sources,
      FRED_MAX_CATALOG_LIMIT
    );
  }

  /**
   * The upstream publisher(s) behind one release (BLS, OECD, US BEA, ...) —
   * one call per release (331 total for the full catalog walk), never per
   * series. This is what `upstream_source_name` (schema.ts, added in Gate 1
   * for exactly this) is populated from.
   *
   * NOT paginated via `fetchAllPages` — unlike every other catalog endpoint,
   * `/release/sources` returns no `count`/`offset`/`limit` at all (confirmed
   * live: a first real sync run crashed on release_id=3 with those fields
   * coerced to NaN). A release's source list is small enough that FRED just
   * returns all of it in one response; `fredReleaseSourcesResponseSchema`
   * matches that actual shape instead of assuming uniform pagination.
   */
  async fetchReleaseSources(releaseId: number): Promise<FredSourceRow[]> {
    const res = await this.request(
      "/release/sources",
      { release_id: releaseId },
      fredReleaseSourcesResponseSchema
    );
    return res.sources;
  }

  /**
   * With `searchText`: one targeted, server-filtered lookup for a specific
   * tag (or handful of near-matches) — its own small result set, normally a
   * single page, nothing to lose across a boundary. This is the path every
   * real caller in this codebase uses now (Gate 3 review follow-up,
   * 2026-08-21): `geo-table-validation.ts`'s `fetchLiveGeoTags` and
   * `matchGeoCandidates` both confirm one specific tag name at a time
   * instead of enumerating the whole vocabulary.
   *
   * Without `searchText` (a full-group walk, e.g. all ~4,470 geo tags): a
   * live regression against FRED's OWN reported `count` found this walk is
   * reproducibly lossy — `order_by: series_count desc` (the default)
   * returned as little as 82% of the true count; `order_by: name` was
   * meaningfully better but STILL not complete (confirmed with `count`
   * stable across every page, ruling out live inserts/deletes — this is
   * FRED's pagination, not ours). An earlier fix tried unioning two
   * independently-ordered walks; that measurably narrows the gap but does
   * NOT close it, and shipping it as if it did would have been exactly the
   * "the check confirmed absence, not correctness" mistake this whole
   * table-validation mechanism exists to catch. So this mode now asserts
   * completeness against FRED's reported `count` and THROWS on any
   * shortfall, rather than silently returning a partial vocabulary — no
   * production call site should ever hit this path; it exists honestly
   * broken rather than quietly lossy, for whatever future caller reaches
   * for a full walk without knowing about this limitation.
   */
  async fetchTags(opts: { tagGroupId?: string; searchText?: string } = {}): Promise<FredTagRow[]> {
    const baseParams = { tag_group_id: opts.tagGroupId, search_text: opts.searchText };

    if (opts.searchText) {
      return this.fetchAllPages(
        "/tags",
        baseParams,
        fredTagsResponseSchema,
        (page) => (page as { tags: FredTagRow[] }).tags,
        FRED_MAX_CATALOG_LIMIT
      );
    }

    const rows: FredTagRow[] = [];
    let offset = 0;
    let reportedCount = 0;
    for (;;) {
      const page = await this.request(
        "/tags",
        {
          ...baseParams,
          order_by: "name",
          sort_order: "asc",
          limit: FRED_MAX_CATALOG_LIMIT,
          offset,
        },
        fredTagsResponseSchema
      );
      reportedCount = page.count;
      rows.push(...page.tags);
      offset += page.tags.length;
      if (page.tags.length === 0 || offset >= page.count) break;
    }

    const uniqueByName = new Map(rows.map((t) => [t.name, t]));
    if (uniqueByName.size !== reportedCount) {
      throw new Error(
        `fetchTags(${JSON.stringify(opts)}): FRED reported ${reportedCount} tags but a full ` +
          `order_by=name walk returned ${uniqueByName.size} unique names (${rows.length} rows, ` +
          `${rows.length - uniqueByName.size} duplicated across page boundaries) — FRED's own ` +
          `pagination is dropping rows for this query (Gate 3 review, 2026-08-21, a known live ` +
          `limitation). Use a targeted searchText lookup per known tag instead of a full-group walk.`
      );
    }
    return rows;
  }
}
