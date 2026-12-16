/**
 * Sprint 2 / Item J — segment-validation anomaly beacon.
 *
 * WHY THIS EXISTS: PR #607 added client-side detection + salvage for
 * malformed / raw-chip-HTML Moe chat segments and claimed the anomaly was
 * "observable in production" via `globalThis.Sentry?.captureMessage`. It was
 * not. The Next Sentry SDK never assigns `globalThis.Sentry`, AND no
 * `NEXT_PUBLIC_SENTRY_DSN` is configured in the deploy — so `Sentry.init` is a
 * no-op and the duck-typed call was always `undefined`. PostHog is likewise
 * unconfigured in prod. The "monitored-unreproduced" raw-chip-HTML bug was, in
 * fact, never monitored: the only signal was a `console.warn` in the user's own
 * browser, which nothing aggregates.
 *
 * The one observability sink that IS live in prod is server stdout → Cloud
 * Logging. This route is the working replacement: the client POSTs a tiny
 * COUNTS-ONLY payload (no message text — privacy-safe), and we log one compact
 * line so `moe.segment_validation` anomalies can finally be aggregated in Cloud
 * Logging and the producer localized. Mirrors the csp-report sink: POST-only,
 * size-capped, never throws, returns 204, persists nothing.
 *
 * Gated (not in middleware's public list): only signed-in app sessions emit
 * these, and the app fetch carries Clerk cookies. A conservative default vs the
 * uncredentialed CSP sink — no open unauthenticated write surface.
 */

import { NextResponse } from "next/server";

// Counts + a short context string — anything larger than this is junk.
const MAX_BODY_BYTES = 2 * 1024;

interface SegmentAnomalyBody {
  context?: unknown;
  salvaged?: unknown;
  suspiciousChipHtml?: unknown;
}

function asCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });

    let parsed: SegmentAnomalyBody | null = null;
    try {
      parsed = JSON.parse(raw) as SegmentAnomalyBody;
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    // Compact, greppable, COUNTS ONLY — never the segment text (which could
    // carry analyst content). `context` is a short producer tag (e.g.
    // "hydrate:assistant"); truncated defensively.
    const context = typeof parsed?.context === "string" ? parsed.context.slice(0, 64) : "unknown";
    // eslint-disable-next-line no-console
    console.warn(
      "[moe.segment_validation]",
      JSON.stringify({
        context,
        salvaged: asCount(parsed?.salvaged),
        chipHtml: asCount(parsed?.suspiciousChipHtml),
      })
    );
  } catch (err) {
    // Never let the measurement endpoint throw — it's not worth a 500.
    // eslint-disable-next-line no-console
    console.warn(
      "[moe.segment_validation] handler error:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
