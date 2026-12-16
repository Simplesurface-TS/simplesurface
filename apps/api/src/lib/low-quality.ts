/**
 * `MOE_LOW_QUALITY_FILTER` feature flag (F2).
 *
 * Gates the low-quality source filter — the stricter sibling of soft-deny.
 * Where soft-deny keeps an aggregator's body in context (usable to reason,
 * never cited), a `low_quality` domain (obvious junk: social UGC, content
 * farms) is DROPPED from web_search results entirely, so it never reaches the
 * model, the citation list, OR the search budget. With the flag off, the
 * low-quality domain list is inert and search behaviour is byte-for-byte
 * today's. Read at CALL time so a runtime flip takes effect.
 */
export function isLowQualityFilterEnabled(): boolean {
  return process.env.MOE_LOW_QUALITY_FILTER === "1";
}
