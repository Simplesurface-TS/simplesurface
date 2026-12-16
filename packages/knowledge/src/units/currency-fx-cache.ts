/**
 * In-memory FX-rate cache for the skill runtime.
 *
 * Per CTPO Q7: 24-hour-keyed cache (one rate per (from→USD, day))
 * populated lazily on the first sync write of a currency-pair-day,
 * then served from RAM for subsequent same-day calls in the same
 * process. Phase 1.5's Trigger.dev cron warmer will pre-fetch common
 * pairs daily and persist to the `fx_rates` Postgres table; this
 * runtime cache will read from that table at startup as a Phase 1.5
 * optimization.
 *
 * Phase 1 deliberately keeps the cache process-local — when Cloud Run
 * scales to multiple instances, each instance pays one fetch per
 * pair-day (acceptable cold-start cost; Phase 1.5 warmer eliminates).
 *
 * Key shape: `${fromCurrency}:USD:${YYYY-MM-DD}` (we always normalize
 * TO USD per spec §7).
 */

interface CacheEntry {
  rate: number;
  /** epoch-ms; entries auto-expire at insertedAt + 24h. */
  insertedAt: number;
}

const TTL_MS = 24 * 60 * 60 * 1000;

const cache = new Map<string, CacheEntry>();

function buildKey(from: string, isoDate: string): string {
  // Normalize: take the YYYY-MM-DD prefix only; same currency-pair-day
  // requested with different timestamps must hit the same cache key.
  const day = isoDate.slice(0, 10);
  return `${from.toUpperCase()}:USD:${day}`;
}

export function getCachedRate(from: string, isoDate: string): number | null {
  const key = buildKey(from, isoDate);
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.insertedAt > TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.rate;
}

export function setCachedRate(from: string, isoDate: string, rate: number): void {
  const key = buildKey(from, isoDate);
  cache.set(key, { rate, insertedAt: Date.now() });
}

/** Test-only — clears the in-memory cache between tests. */
export function _clearFxCache(): void {
  cache.clear();
}

/** Test-only — peek at the cache without mutating. */
export function _cacheSize(): number {
  return cache.size;
}
