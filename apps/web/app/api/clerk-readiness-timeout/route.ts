/**
 * Countable observability beacon for the pathological case in
 * `lib/api.ts`'s Clerk-readiness wait: `apiFetch` blocks (bounded) on
 * `ClerkTokenBridge` registering a token getter, which happens once
 * `useAuth().isLoaded` flips true. If that registration NEVER happens
 * within the timeout — clerk-js failed to load, was blocked, or never
 * initializes — every fetch on the page proceeds tokenless and the user
 * sees "couldn't load" errors app-wide with no server-side trace (a
 * missing-Authorization 401 isn't logged at WARN by the auth plugin, and
 * apiFetch is a client seam the API never sees a partial request from).
 * This beacon is the only signal we have for that specific failure mode.
 *
 * `@sentry/nextjs` is wired into this repo's config files but has no
 * `NEXT_PUBLIC_SENTRY_DSN` set anywhere in deploy/cloudbuild.yaml, so
 * the client SDK never initializes in this deployment (see
 * `next.config.ts`'s `disable: !process.env.NEXT_PUBLIC_SENTRY_DSN`) —
 * a raw `Sentry.captureMessage` call here would be exactly the dead
 * pipe `lib/message-segments.ts` already documented and moved off of.
 * Mirrors that fix (and `app/api/checkout-reconciliation-anomaly`)
 * exactly: client `sendBeacon`s a tiny counts-only payload, we log one
 * compact line so Cloud Logging can aggregate it into a counter.
 * POST-only, size-capped, never throws, returns 204, persists nothing.
 */

import { NextResponse } from "next/server";

const MAX_BODY_BYTES = 1 * 1024;

interface ClerkReadinessTimeoutBody {
  timeoutMs?: unknown;
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });

    let parsed: ClerkReadinessTimeoutBody | null = null;
    try {
      parsed = JSON.parse(raw) as ClerkReadinessTimeoutBody;
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    const timeoutMs = typeof parsed?.timeoutMs === "number" ? parsed.timeoutMs : "unknown";

    // eslint-disable-next-line no-console
    console.warn("[auth.clerk_readiness_timeout]", JSON.stringify({ timeoutMs }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[auth.clerk_readiness_timeout] handler error:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
