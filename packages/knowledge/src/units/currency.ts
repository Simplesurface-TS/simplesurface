/**
 * Currency normalization to USD — Sprint 16 Phase 1 §3.7.
 *
 * Per CTPO Q7:
 *   - Sync-on-write fetch from exchangerate.host (free tier; no auth)
 *   - 24h in-memory cache keyed by (from-currency, YYYY-MM-DD)
 *   - On provider failure (timeout, 5xx, network): return fallback
 *     signal `{ source: 'fallback', fxRate: NaN }`. Skill calling
 *     code uses this signal to write the fact with
 *     `fx_rate_at_write: null` + emit a soft warning toast — the skill
 *     does NOT fail.
 *   - Phase 1.5's Trigger.dev cron warmer will pre-fetch common
 *     pairs daily and persist to the `fx_rates` Postgres table;
 *     §3.7 ships in-memory only.
 *
 * Determinism note (per spec §11):
 *   FX rate is captured AT FACT-WRITE TIME via this function. The
 *   captured rate is stored on the fact's `fx_rate_at_write`
 *   field for replay purposes. Re-running an eval against an old
 *   fact must use that stored rate, not a re-fetched live rate.
 */

import type { Iso4217 } from "../types.js";

import { getCachedRate, setCachedRate } from "./currency-fx-cache.js";

export interface NormalizationResult {
  /** USD-equivalent dollar amount (NOT millions). */
  usd: number;
  /** FX rate used. NaN when source='fallback'. */
  fxRate: number;
  /** Where the rate came from. */
  source: "cache" | "exchangerate.host" | "fallback";
}

const FETCH_TIMEOUT_MS = 5_000;
const PROVIDER_BASE = "https://api.exchangerate.host";

/**
 * Normalize an amount in `fromCurrency` to USD on `atDate`.
 *
 * Pseudocode:
 *   1. If from === 'USD' → identity (rate=1, source='cache').
 *   2. Look up in-memory cache → return if hit (source='cache').
 *   3. HTTP GET exchangerate.host → cache + return (source='exchangerate.host').
 *   4. On fetch failure → return fallback (source='fallback', fxRate=NaN).
 *      Caller writes fact with `fx_rate_at_write: null`.
 */
export async function normalizeToUsd(
  amount: number,
  fromCurrency: Iso4217 | string,
  atDate: string
): Promise<NormalizationResult> {
  const from = (fromCurrency as string).toUpperCase();

  // 1. USD pass-through
  if (from === "USD") {
    return { usd: amount, fxRate: 1, source: "cache" };
  }

  // 2. Cache hit
  const cached = getCachedRate(from, atDate);
  if (cached !== null) {
    return { usd: amount * cached, fxRate: cached, source: "cache" };
  }

  // 3. Live fetch
  try {
    const rate = await fetchRate(from, atDate);
    setCachedRate(from, atDate, rate);
    return { usd: amount * rate, fxRate: rate, source: "exchangerate.host" };
  } catch (err) {
    // 4. Fallback. Skills detect `source === 'fallback'` and write
    //    fact with fx_rate_at_write: null per Q7.
    // eslint-disable-next-line no-console
    console.warn(
      `[currency] FX provider unavailable for ${from}@${atDate.slice(0, 10)}; ` +
        `returning fallback (skill should write fx_rate_at_write: null). ` +
        `cause=${err instanceof Error ? err.message : String(err)}`
    );
    return { usd: amount, fxRate: Number.NaN, source: "fallback" };
  }
}

async function fetchRate(from: string, atDate: string): Promise<number> {
  const day = atDate.slice(0, 10);
  // exchangerate.host endpoint shape: GET /YYYY-MM-DD?base=FROM&symbols=USD
  // Returns: { base: "FROM", date: "YYYY-MM-DD", rates: { USD: <rate> }, ... }
  const url = `${PROVIDER_BASE}/${day}?base=${encodeURIComponent(from)}&symbols=USD`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`exchangerate_host_status_${res.status}`);
    }
    const body = (await res.json()) as { rates?: { USD?: number }; success?: boolean };
    const rate = body.rates?.USD;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
      throw new Error("exchangerate_host_malformed_rate");
    }
    return rate;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Test-only — exposed for the eval harness in Sprint 17. Phase 1
 * tests use this to seed the cache without HTTP fetches.
 */
export { setCachedRate as _seedFxCache } from "./currency-fx-cache.js";
export { _clearFxCache, _cacheSize } from "./currency-fx-cache.js";
