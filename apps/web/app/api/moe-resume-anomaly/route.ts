/**
 * Issue #3 — cold-resume round-identity anomaly beacon.
 *
 * Mirrors `app/api/moe-segment-anomaly/route.ts` exactly: the client POSTs a
 * tiny COUNTS-and-ids-only payload (no message content), we log one compact
 * line so Cloud Logging can aggregate it into a counter (see
 * `deploy/monitoring/apply-resume-identity-alert.sh`, issue #14). POST-only,
 * size-capped, never throws, returns 204, persists nothing.
 *
 * Gated (not in middleware's public list): only signed-in app sessions emit
 * these.
 */

import { NextResponse } from "next/server";

const MAX_BODY_BYTES = 2 * 1024;

interface ResumeAnomalyBody {
  reason?: unknown;
  runId?: unknown;
  missingSide?: unknown;
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });

    let parsed: ResumeAnomalyBody | null = null;
    try {
      parsed = JSON.parse(raw) as ResumeAnomalyBody;
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    const reason =
      parsed?.reason === "round_mismatch_corrected" || parsed?.reason === "identity_unavailable"
        ? parsed.reason
        : "unknown";
    const runId = typeof parsed?.runId === "string" ? parsed.runId.slice(0, 64) : "unknown";
    const missingSide =
      parsed?.missingSide === "hydrated" || parsed?.missingSide === "frame"
        ? parsed.missingSide
        : undefined;

    // eslint-disable-next-line no-console
    console.warn("[moe.resume_identity]", JSON.stringify({ reason, runId, missingSide }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[moe.resume_identity] handler error:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
