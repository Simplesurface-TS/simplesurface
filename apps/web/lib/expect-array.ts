/**
 * Shared response-shape guard (CPO ruling on #725, 2026-07-18).
 *
 * `apiFetch<T>()`'s generic is a compile-time assertion only. Any call site
 * that destructures an array field straight from a JSON response and hands
 * it to React state — then to a `.find()`/`.map()` consumer downstream —
 * crashes on a malformed response instead of degrading. `expectArray` is
 * the one place that trust boundary gets enforced: pass it the raw
 * response, the field name, and which endpoint it came from; get back a
 * guaranteed array (the real one, or `[]`), with a labelled anomaly
 * reported via `reportMalformedResponse` on the non-array path so the
 * degradation is a countable event, not a silent one.
 *
 * See malformed-response-anomaly.ts for the full rationale (this
 * generalizes #725's one-off `useVisibleModels` guard to every call site
 * that has the same shape).
 */

import { reportMalformedResponse } from "./malformed-response-anomaly";

export function expectArray<T>(res: unknown, field: string, opts: { endpoint: string }): T[] {
  const value = (res as Record<string, unknown> | null | undefined)?.[field];
  if (Array.isArray(value)) return value as T[];
  reportMalformedResponse({
    endpoint: opts.endpoint,
    field,
    rawKeys: res && typeof res === "object" ? Object.keys(res) : [],
  });
  return [];
}
