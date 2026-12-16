/**
 * Shared malformed-response anomaly beacon (CPO ruling on #725, 2026-07-18).
 *
 * `apiFetch<T>()`'s generic is a compile-time assertion only — nothing
 * validates the wire shape actually matches `T`. Several call sites
 * destructure a field straight into React state and hand it to a `.find()`
 * consumer downstream (`useVisibleModels` → `models`, `listAgents` →
 * `agents`, `useAllWorkspaceSources`/`useWorkspaceSourcesLibrary` → `rows`).
 * A malformed response (proxy hiccup, an error body that happens to parse as
 * JSON, version skew) previously left that field `undefined`, crashing the
 * first consumer that calls `.find`/`.map`/etc on it.
 *
 * #725 first built a one-off guard + reporter + endpoint scoped to
 * `useVisibleModels` alone. The CPO's ruling generalizes it: ONE validator
 * (`expectArray`, expect-array.ts) + ONE reporter (this file) + ONE endpoint
 * (`/api/moe-malformed-response`) + ONE metric/alert, labelled by
 * `endpoint`/`field` so Cloud Logging can distinguish call sites while a
 * single alert policy covers all of them — present and future — instead of
 * each site inventing its own beacon (the exact fragmentation #19 spent an
 * engagement unwinding on the billing side: seven swallow-points, seven
 * unmonitorable log lines).
 *
 * sendBeacon-only, deliberately — no keepalive-fetch fallback. #725 found
 * that the fallback (present on this reporter's siblings, resume-anomaly.ts
 * and message-segments.ts's reportSegmentAnomaly) fires a REAL, unmocked
 * `fetch()` on every render in any jsdom test that mounts a consuming
 * component under a blanket `apiFetch` mock — jsdom has no
 * `navigator.sendBeacon`, so the fallback branch always wins there, and
 * those live network attempts intermittently starved a sibling test's
 * `waitFor` in the same worker. `sendBeacon` has shipped in every evergreen
 * browser since ~2015; the tradeoff is a lost beacon in the rare
 * sendBeacon-failure case, which is acceptable — a flaky suite is not. Per
 * the same ruling, the two existing reporters were retrofitted to drop
 * their fallback too (same latent hazard, just not yet triggered by their
 * narrower trigger conditions).
 */

export function reportMalformedResponse(detail: {
  endpoint: string;
  field: string;
  rawKeys: string[];
}): void {
  // eslint-disable-next-line no-console
  console.warn("[moe] malformed response anomaly", detail);
  try {
    if (typeof window === "undefined") return;
    const nav = window.navigator as Navigator & {
      sendBeacon?: (url: string, data?: BodyInit) => boolean;
    };
    if (typeof nav.sendBeacon === "function") {
      nav.sendBeacon(
        "/api/moe-malformed-response",
        JSON.stringify({ endpoint: detail.endpoint, field: detail.field, rawKeys: detail.rawKeys })
      );
    }
  } catch {
    /* telemetry is best-effort — never let it break the caller */
  }
}
