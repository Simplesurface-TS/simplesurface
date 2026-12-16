import type { z } from "zod";
import {
  wbResponseSchema,
  type WbCountryRow,
  type WbIndicatorRow,
  type WbMeta,
  type WbObservationRow,
  type WbSourceRow,
  wbCountryRowSchema,
  wbIndicatorRowSchema,
  wbObservationRowSchema,
  wbSourceRowSchema,
} from "./types.js";

export interface WbClientOptions {
  baseUrl?: string;
  /** Max concurrent in-flight requests. WB's practical ceiling is ~1000 req/min/IP. */
  concurrency?: number;
  /** A single large request was observed taking ~26s; default timeout is generous. */
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export type WbFrequency = "A" | "Q" | "M";

class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active++;
        resolve();
      });
    });
  }

  private release() {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }
}

export class WbApiError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "WbApiError";
  }
}

/**
 * WB's *definitive* "this indicator/source combination doesn't exist"
 * answer — a one-element `[{ message: [...] }]` array in place of the normal
 * `[meta, rows]` tuple. Distinct from `WbApiError` because callers need to
 * treat it differently: a transient failure (network, 5xx) says nothing
 * about whether data exists and should leave any prior state alone; this
 * says WB itself confirmed there's nothing here (verified live 2026-08-05:
 * some default-corpus indicators are catalogued under a source WB's data
 * endpoint doesn't actually serve them from — a pre-existing catalog/source
 * mismatch, separate from this fix).
 */
export class WbNotFoundError extends WbApiError {
  constructor(path: string, body: unknown) {
    super(`WB API reports not found: ${path}: ${JSON.stringify(body)}`);
    this.name = "WbNotFoundError";
  }
}

function isWbErrorResponse(json: unknown): boolean {
  return (
    Array.isArray(json) &&
    json.length === 1 &&
    typeof json[0] === "object" &&
    json[0] !== null &&
    "message" in json[0]
  );
}

const DEFAULT_BASE_URL = "https://api.worldbank.org/v2";

export class WbClient {
  private readonly baseUrl: string;
  private readonly semaphore: Semaphore;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: WbClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
    this.semaphore = new Semaphore(opts.concurrency ?? 8);
    this.timeoutMs = opts.timeoutMs ?? 45_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async requestRaw(path: string): Promise<unknown> {
    return this.semaphore.run(async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          // On retry, bust any edge/CDN cache: live testing (2026-07-30) found WB's
          // CDN negative-caches a transient 502/524 against the exact URL, so a
          // naive retry of the identical URL just replays the cached error forever.
          const url =
            attempt === 0
              ? `${this.baseUrl}${path}`
              : `${this.baseUrl}${this.joinSep(path, `_retry=${attempt}-${Date.now()}`)}`;
          const res = await this.fetchImpl(url, {
            signal: controller.signal,
          });
          if (!res.ok) {
            if (res.status >= 500 && attempt < this.maxRetries) {
              lastErr = new WbApiError(`WB API ${res.status} on ${path}`);
              await backoff(attempt);
              continue;
            }
            throw new WbApiError(`WB API ${res.status} on ${path}`);
          }
          return await res.json();
        } catch (err) {
          lastErr = err;
          if (attempt < this.maxRetries && isRetryable(err)) {
            await backoff(attempt);
            continue;
          }
          throw new WbApiError(`WB API request failed: ${path}`, err);
        } finally {
          clearTimeout(timer);
        }
      }
      throw new WbApiError(`WB API request failed after retries: ${path}`, lastErr);
    });
  }

  private async requestPage<T extends z.ZodTypeAny>(
    path: string,
    rowSchema: T
  ): Promise<{ meta: WbMeta; rows: z.infer<T>[] }> {
    const json = await this.requestRaw(path);
    if (isWbErrorResponse(json)) {
      throw new WbNotFoundError(path, json);
    }
    const parsed = wbResponseSchema(rowSchema).safeParse(json);
    if (!parsed.success) {
      throw new WbApiError(`WB API response failed validation: ${path}: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  private joinSep(path: string, extra: string): string {
    return path.includes("?") ? `${path}&${extra}` : `${path}?${extra}`;
  }

  /**
   * Fetches every page of a paginated WB catalog endpoint. Live testing
   * (2026-07-30) found WB's edge occasionally serves slightly inconsistent
   * snapshots across concurrently-fetched pages of the same request (a handful
   * of rows missing or duplicated at page boundaries). One pagination pass is
   * retried (up to 3 attempts total) if the fetched row count doesn't match the
   * server-reported total; the largest/most-complete attempt is kept.
   */
  private async fetchAllPages<T extends z.ZodTypeAny>(
    basePath: string,
    rowSchema: T
  ): Promise<z.infer<T>[]> {
    const { rows } = await this.fetchAllPagesWithMeta(basePath, rowSchema);
    return rows;
  }

  /**
   * Same as {@link fetchAllPages}, but also returns page 1's `meta` (which
   * carries `lastupdated`) — closeout brief item 1: `fetchSeries` used to
   * discard this and pay a second ~50-80s WB round-trip
   * (`fetchLastUpdated`) just to learn what this response already said.
   */
  private async fetchAllPagesWithMeta<T extends z.ZodTypeAny>(
    basePath: string,
    rowSchema: T
  ): Promise<{ rows: z.infer<T>[]; meta: WbMeta }> {
    let best: { rows: z.infer<T>[]; meta: WbMeta } | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { rows, expectedTotal, meta } = await this.fetchAllPagesOnce(
        basePath,
        rowSchema,
        attempt
      );
      if (!best || rows.length > best.rows.length) best = { rows, meta };
      if (rows.length === expectedTotal) break;
    }
    return best!;
  }

  private async fetchAllPagesOnce<T extends z.ZodTypeAny>(
    basePath: string,
    rowSchema: T,
    attempt: number
  ): Promise<{ rows: z.infer<T>[]; expectedTotal: number; meta: WbMeta }> {
    const bust = attempt > 0 ? `_pass=${attempt}-${Date.now()}` : undefined;
    const page1Path = bust
      ? this.joinSep(this.joinSep(basePath, "page=1"), bust)
      : this.joinSep(basePath, "page=1");
    const first = await this.requestPage(page1Path, rowSchema);
    const rows = [...first.rows];
    const totalPages = first.meta.pages || 1;
    if (totalPages > 1) {
      const pagePromises: Promise<z.infer<T>[]>[] = [];
      for (let page = 2; page <= totalPages; page++) {
        const pagePath = bust
          ? this.joinSep(this.joinSep(basePath, `page=${page}`), bust)
          : this.joinSep(basePath, `page=${page}`);
        pagePromises.push(this.requestPage(pagePath, rowSchema).then((r) => r.rows));
      }
      const rest = await Promise.all(pagePromises);
      for (const pageRows of rest) rows.push(...pageRows);
    }
    return { rows, expectedTotal: first.meta.total, meta: first.meta };
  }

  async fetchIndicators(
    opts: { source?: string; perPage?: number } = {}
  ): Promise<WbIndicatorRow[]> {
    const source = opts.source ? `&source=${opts.source}` : "";
    // NOTE: WB's edge WAF was observed live (2026-07-30) blocking per_page values
    // of 1000/2000/5000/20000 on this endpoint with a fast 502 waf-block.html
    // response, while per_page=500 consistently succeeded. 500 is used as the
    // safe default; per_page is exposed so this can be revisited if WB's WAF
    // behavior changes. See hand-back §6/§7 for the full probe transcript.
    const perPage = opts.perPage ?? 500;
    return this.fetchAllPages(
      `/indicator?format=json&per_page=${perPage}${source}`,
      wbIndicatorRowSchema
    );
  }

  async fetchSources(): Promise<WbSourceRow[]> {
    return this.fetchAllPages("/source?format=json&per_page=100", wbSourceRowSchema);
  }

  async fetchCountries(): Promise<WbCountryRow[]> {
    return this.fetchAllPages("/country?format=json&per_page=400", wbCountryRowSchema);
  }

  /**
   * Multi-country, semicolon-joined, batched observation fetch for a date
   * range. Returns `lastUpdated` straight from this same response's `meta`
   * (closeout brief item 1) — the WB series endpoint already reports it, so
   * a caller no longer needs a second `fetchLastUpdated` round-trip (each
   * ~50-80s) just to learn the timestamp this response already carried.
   */
  async fetchSeries(
    iso3s: string[],
    indicatorCode: string,
    opts: { dateRange?: string; perPage?: number; frequency?: WbFrequency; sourceId: string }
  ): Promise<{ rows: WbObservationRow[]; lastUpdated: string | null }> {
    const perPage = opts.perPage ?? 200;
    const dateParam = opts.dateRange ? `&date=${opts.dateRange}` : "";
    const frequencyParam =
      opts.frequency && opts.frequency !== "A" ? `&frequency=${opts.frequency}` : "";
    const sourceParam = `&source=${encodeURIComponent(opts.sourceId)}`;
    const { rows, meta } = await this.fetchAllPagesWithMeta(
      `/country/${iso3s.join(";")}/indicator/${indicatorCode}?format=json&per_page=${perPage}${dateParam}${frequencyParam}${sourceParam}`,
      wbObservationRowSchema
    );
    return { rows, lastUpdated: meta.lastupdated ?? null };
  }

  /**
   * Most-recent-*n*-values pass over all countries for one indicator — the
   * coverage warm strategy. `mrv=1` (the old default) asked WB for only the
   * single newest period; for any indicator on a reporting lag that period is
   * `null` and the whole country reads as "no data" even when last year's
   * value is sitting right there (brief `SPRINTER-BRIEF-SIMPLE-DATA-FIXUPS.md`
   * §1). `mrv` defaults to 5 so the warm pass can look back past a null
   * newest-period and find the actual latest published value. Paginated
   * (unlike the old single-page fetch) because 5x the periods per country can
   * comfortably exceed one page's `per_page` cap.
   *
   * No `frequency` param is ever sent: verified live (coverage brief §1b)
   * that WB's data endpoint returns zero rows when both `mrv` and `frequency`
   * are set (confirmed for QPSD/source 20) — coverage only needs the
   * annual-collapsed view anyway, since it's answering "does data exist",
   * not "at what frequency". `getSeries`/`fetchSeries` still passes
   * frequency for the real series fetch and is unaffected.
   *
   * `source=<sourceId>` isn't accepted by this endpoint for every catalogued
   * source — verified live (coverage brief §1c) that IDS (source 6)
   * indicators are real and served, just not filterable by `&source=6`; WB
   * answers not-found. On a `WbNotFoundError`, retry once with the source
   * hint dropped, since the indicator code is normally unambiguous on its
   * own. Only a not-found on *that* retry means the indicator is genuinely
   * absent.
   */
  async fetchMrv(
    indicatorCode: string,
    opts: { perPage?: number; sourceId: string; mrv?: number }
  ): Promise<WbObservationRow[]> {
    const perPage = opts.perPage ?? 400;
    const mrv = opts.mrv ?? 5;
    const basePath = `/country/all/indicator/${indicatorCode}?format=json&mrv=${mrv}&per_page=${perPage}`;
    try {
      return await this.fetchAllPages(
        `${basePath}&source=${encodeURIComponent(opts.sourceId)}`,
        wbObservationRowSchema
      );
    } catch (err) {
      if (err instanceof WbNotFoundError) {
        return await this.fetchAllPages(basePath, wbObservationRowSchema);
      }
      throw err;
    }
  }

  /** Fetches just the metadata (incl. lastupdated) for a single indicator/country pair, cheaply. */
  async fetchLastUpdated(
    indicatorCode: string,
    iso3: string,
    frequency: WbFrequency = "A",
    sourceId: string
  ): Promise<string | null> {
    const frequencyParam = frequency !== "A" ? `&frequency=${frequency}` : "";
    const sourceParam = `&source=${encodeURIComponent(sourceId)}`;
    const { meta } = await this.requestPage(
      `/country/${iso3}/indicator/${indicatorCode}?format=json&per_page=1&mrv=1${frequencyParam}${sourceParam}`,
      wbObservationRowSchema
    );
    return meta.lastupdated ?? null;
  }
}

function isRetryable(err: unknown): boolean {
  if (err instanceof WbApiError) return false;
  if (err instanceof Error && err.name === "AbortError") return true;
  return true;
}

async function backoff(attempt: number): Promise<void> {
  const delay = 500 * 2 ** attempt;
  await new Promise((resolve) => setTimeout(resolve, delay));
}
