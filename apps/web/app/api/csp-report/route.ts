/**
 * CSP violation sink — report-only rollout (2026-06-02 security audit).
 *
 * The web tier ships a `Content-Security-Policy-Report-Only` header (see
 * next.config.ts) whose `report-uri` points here. Browsers POST a JSON
 * violation report to this route whenever a resource WOULD be blocked by
 * the policy — but, because it's report-only, nothing is actually
 * blocked. This lets us discover every origin the real policy is missing
 * (Clerk / Razorpay / OnlyOffice / fonts / images / Sentry) BEFORE we
 * switch to an enforcing `Content-Security-Policy`, instead of finding
 * out by breaking auth or checkout in production.
 *
 * What this does: parse the report, log a compact one-line summary to
 * stdout (captured by Cloud Run → Cloud Logging, where we can aggregate
 * `violated-directive` + `blocked-uri` to build the allowlist), and
 * return 204. It deliberately does NOT persist anything or fan out to a
 * third party — it's a temporary measurement endpoint, not a feature.
 *
 * Hardening:
 *   - POST only; everything else 405.
 *   - Body is read defensively with a size cap so a malformed or hostile
 *     payload can't blow up the function.
 *   - Public (added to middleware's isPublicRoute) because browsers send
 *     CSP reports without credentials; a Clerk gate would 401 them.
 */

import { NextResponse } from "next/server";

// Browsers cap CSP reports well under this; anything larger is junk we
// don't want to buffer or parse.
const MAX_BODY_BYTES = 16 * 1024;

interface CspReportBody {
  "csp-report"?: {
    "document-uri"?: string;
    "violated-directive"?: string;
    "effective-directive"?: string;
    "blocked-uri"?: string;
    "script-sample"?: string;
  };
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) {
      // Oversized — ack without parsing so we don't waste cycles.
      return new NextResponse(null, { status: 204 });
    }

    let parsed: CspReportBody | null = null;
    try {
      parsed = JSON.parse(raw) as CspReportBody;
    } catch {
      // Some browsers post `application/reports+json` (an array under a
      // different shape); if it doesn't parse as the legacy report-uri
      // body, log the raw head and move on rather than 500.
      console.warn("[csp-report] unparseable report (head):", raw.slice(0, 300));
      return new NextResponse(null, { status: 204 });
    }

    const r = parsed?.["csp-report"];
    if (r) {
      // One compact line per violation — easy to grep/aggregate in
      // Cloud Logging. `blocked-uri` + `effective-directive` are what we
      // need to extend the allowlist.
      console.warn(
        "[csp-report]",
        JSON.stringify({
          directive: r["effective-directive"] ?? r["violated-directive"] ?? "?",
          blocked: r["blocked-uri"] ?? "?",
          document: r["document-uri"] ?? "?",
        })
      );
    } else {
      console.warn("[csp-report] report with no csp-report body (head):", raw.slice(0, 300));
    }
  } catch (err) {
    // Never let the measurement endpoint throw — it's not worth a 500.
    console.warn("[csp-report] handler error:", err instanceof Error ? err.message : String(err));
  }

  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
