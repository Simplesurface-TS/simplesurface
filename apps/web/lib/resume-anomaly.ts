/**
 * Issue #3 — cold-resume round-identity anomaly beacon.
 *
 * Mirrors `reportSegmentAnomaly` (message-segments.ts) exactly — same
 * "the one observability sink live in prod is server stdout → Cloud
 * Logging" reasoning — applied to a different signal:
 * `resolveRoundContinuation`'s three possible outcomes when a cold-resume's
 * first frame arrives.
 *
 * Not logged: the happy path (both ids known and they agree) — that's every
 * ordinary resume and would be pure noise. What IS logged:
 *   - "round_mismatch_corrected" — both ids were known and DISAGREED, so the
 *     positional heuristic was caught being wrong and corrected. This is the
 *     direct evidence the fix is doing its job; expected to be rare.
 *   - "identity_unavailable" — either id was missing (pre-migration data, or
 *     the brief mixed-version window right after this deploy), so the
 *     decision fell back to today's heuristic. Expected to trend to zero
 *     within roughly one run's max resumable lifetime after deploy; if it
 *     doesn't, that's worth knowing on its own.
 *
 * sendBeacon-only (CPO ruling on #725, 2026-07-18) — this used to carry a
 * keepalive-fetch fallback for browsers without `navigator.sendBeacon`.
 * #725 found that exact fallback shape, on a sibling reporter
 * (model-list-anomaly.ts), firing a real unmocked `fetch()` on every render
 * under a blanket-mocked test — jsdom has no `sendBeacon`, so the fallback
 * branch always won there, intermittently starving a sibling test's
 * `waitFor` in the same worker. This reporter carries the identical latent
 * hazard (same fallback shape); dropped here pre-emptively rather than
 * waiting to hit the same flake. Tradeoff: a lost beacon in the rare
 * sendBeacon-failure case is acceptable; `sendBeacon` has shipped in every
 * evergreen browser since ~2015. A flaky suite is not acceptable.
 */

export type ResumeAnomalyReason = "round_mismatch_corrected" | "identity_unavailable";

export function reportResumeAnomaly(
  reason: ResumeAnomalyReason,
  detail: { runId: string; missingSide?: "hydrated" | "frame" }
): void {
  // eslint-disable-next-line no-console
  console.warn(`[moe] resume round-identity anomaly (${reason})`, detail);
  try {
    if (typeof window === "undefined") return;
    const body = JSON.stringify({
      reason,
      runId: detail.runId,
      missingSide: detail.missingSide,
    });
    const nav = window.navigator as Navigator & {
      sendBeacon?: (url: string, data?: BodyInit) => boolean;
    };
    if (typeof nav.sendBeacon === "function") {
      nav.sendBeacon("/api/moe-resume-anomaly", body);
    }
  } catch {
    /* telemetry is best-effort — never let it break the resume itself */
  }
}
