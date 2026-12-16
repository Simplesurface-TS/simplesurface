/**
 * Shared malformed-response anomaly beacon (CPO ruling on #725, 2026-07-18).
 *
 * One endpoint for every `expectArray` call site (see
 * apps/web/lib/expect-array.ts, apps/web/lib/malformed-response-anomaly.ts).
 * Mirrors `app/api/moe-resume-anomaly/route.ts` exactly: the client POSTs a
 * tiny endpoint/field/keys-only payload (no response content), we log one
 * compact line so Cloud Logging can aggregate it into a single counter
 * across every call site, labelled by `endpoint`/`field` for triage.
 * POST-only, size-capped, never throws, returns 204, persists nothing.
 *
 * Gated (not in middleware's public list): only signed-in app sessions emit
 * these.
 */

import { NextResponse } from "next/server";

const MAX_BODY_BYTES = 2 * 1024;
const MAX_KEYS = 20;

interface MalformedResponseBody {
  endpoint?: unknown;
  field?: unknown;
  rawKeys?: unknown;
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });

    let parsed: MalformedResponseBody | null = null;
    try {
      parsed = JSON.parse(raw) as MalformedResponseBody;
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    const endpoint =
      typeof parsed?.endpoint === "string" ? parsed.endpoint.slice(0, 128) : "unknown";
    const field = typeof parsed?.field === "string" ? parsed.field.slice(0, 64) : "unknown";
    const rawKeys = Array.isArray(parsed?.rawKeys)
      ? parsed.rawKeys.filter((k): k is string => typeof k === "string").slice(0, MAX_KEYS)
      : [];

    // eslint-disable-next-line no-console
    console.warn("[moe.malformed_response]", JSON.stringify({ endpoint, field, rawKeys }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[moe.malformed_response] handler error:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
