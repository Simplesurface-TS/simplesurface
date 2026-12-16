/**
 * #27+E2+mismatch+World-3 reconciliation — countable observability beacon.
 *
 * Mirrors `app/api/moe-resume-anomaly/route.ts` exactly: the client POSTs a
 * tiny counts-and-ids-only payload, we log one compact line so Cloud
 * Logging can aggregate it into a counter. POST-only, size-capped, never
 * throws, returns 204, persists nothing.
 *
 * Two reasons, both "honest degradation, not silent":
 *   - "poll_exhausted" — the bounded ~48s poll against subscriptionStatus
 *     never resolved to active/failed. Expected to be rare; a sustained
 *     nonzero rate means the webhook path is slow or stuck, worth paging on.
 *   - "failed" — RazorPay's own status resolved to halted/cancelled. Lets
 *     the mismatch-hint failure path (which cannot actually diagnose WHY a
 *     mandate failed — see checkout-reconciliation-sync.tsx) be trended
 *     over time even though today's copy is a heuristic, not a diagnosis.
 */

import { NextResponse } from "next/server";

const MAX_BODY_BYTES = 2 * 1024;

interface ReconciliationAnomalyBody {
  reason?: unknown;
  tier?: unknown;
  currency?: unknown;
}

export async function POST(req: Request): Promise<NextResponse> {
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return new NextResponse(null, { status: 204 });

    let parsed: ReconciliationAnomalyBody | null = null;
    try {
      parsed = JSON.parse(raw) as ReconciliationAnomalyBody;
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    const reason =
      parsed?.reason === "poll_exhausted" || parsed?.reason === "failed"
        ? parsed.reason
        : "unknown";
    const tier = typeof parsed?.tier === "string" ? parsed.tier.slice(0, 32) : "unknown";
    const currency = typeof parsed?.currency === "string" ? parsed.currency.slice(0, 8) : "unknown";

    // eslint-disable-next-line no-console
    console.warn("[payments.checkout_reconciliation]", JSON.stringify({ reason, tier, currency }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[payments.checkout_reconciliation] handler error:",
      err instanceof Error ? err.message : String(err)
    );
  }
  return new NextResponse(null, { status: 204 });
}

export function GET(): NextResponse {
  return new NextResponse(null, { status: 405 });
}
