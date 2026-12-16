"use client";

/**
 * Sprint 17.6.3b — typed 429 / rate-limit errors for Moe runs.
 *
 * # Why this file exists
 *
 * Pre-17.6.3b, a 429 from POST /workspaces/:id/moe/run surfaced in
 * the chat as a generic `Error("daily_token_cap_exceeded")` — the
 * user saw the literal error code with no context on what failed,
 * how much budget was consumed, or when it resets. Two distinct
 * 429 flavors collapsed into one opaque string:
 *
 *   1. Daily token cap exhausted (per-user UTC-day budget). The
 *      orchestrator emits this BEFORE running anything, with a
 *      `Retry-After` header pointing at UTC midnight and a body
 *      shape carrying { usedTokens, capTokens, retryAfterSec }.
 *      See apps/api/src/lib/cost-caps.ts.
 *
 *   2. Per-minute @fastify/rate-limit ceiling (120 req/min/user,
 *      per server.ts:126). Body shape is the plugin's default
 *      `{ statusCode: 429, error: "Too Many Requests", message }`
 *      with `Retry-After` set to seconds-until-window-rolls.
 *      Hits during burst usage on the chat surface, not on the
 *      durable cap.
 *
 * Both are 429s but the analyst-facing remediation is opposite:
 *   - Daily cap: "you're done for today, comes back at <midnight>"
 *   - Per-min:   "slow down, retry in N seconds"
 *
 * This module:
 *   - Defines `MoeRateLimitError` carrying the parsed flavor + remediation.
 *   - Exposes `parseRateLimitResponse(resp)` that the SSE driver and
 *     other Moe-callsites use to convert a 429 into a typed throw.
 *   - Exports a small `formatRateLimitMessage(err)` so the chat surface
 *     and any future toast share one phrasing.
 *
 * # Why typed-error rather than custom event channel
 *
 * `runMoe` already funnels everything (HTTP failure, malformed SSE
 * frame, AbortError) through `onError(message: string)` to keep the
 * event surface narrow. Introducing a separate `onRateLimit` channel
 * would force every caller to wire a second handler purely to render
 * a friendlier string. Instead we let `runMoe` throw the typed error
 * and let the caller `instanceof`-narrow inside `onError` — zero new
 * surface for callers that don't care, full structured info for
 * callers that do.
 */

export type RateLimitFlavor = "daily-cap" | "per-minute" | "concurrent-runs" | "unknown";

export interface RateLimitDetails {
  flavor: RateLimitFlavor;
  /** Seconds until the window unblocks. From `Retry-After` header. */
  retryAfterSec: number | null;
  /** Daily-cap flavor only — tokens already consumed today. */
  usedTokens?: number;
  /** Daily-cap flavor only — the configured daily ceiling. */
  capTokens?: number;
  /** Raw error code from the response body, if any. */
  errorCode?: string;
  /** The server's own plain sentence, when it sends one (the concurrent-runs refusal does). */
  serverMessage?: string;
  /** Original response status (always 429 for instances of this). */
  status: number;
}

export class MoeRateLimitError extends Error {
  readonly details: RateLimitDetails;

  constructor(details: RateLimitDetails) {
    super(buildErrorString(details));
    this.name = "MoeRateLimitError";
    this.details = details;
    // Preserve the prototype across the Error subclass dance — the
    // standard ES2015 Error class breaks the prototype chain in
    // transpiled code if you don't restore it explicitly.
    Object.setPrototypeOf(this, MoeRateLimitError.prototype);
  }
}

function buildErrorString(d: RateLimitDetails): string {
  // Used only as the underlying Error.message — the chat surface
  // reaches for `formatRateLimitMessage` for the analyst-facing
  // copy. Keep this short and machine-friendly for log parsing.
  return `${d.flavor === "daily-cap" ? "daily-token-cap-exceeded" : d.errorCode || "rate-limited"} (status ${d.status})`;
}

/**
 * Inspect a fetch Response that has status 429 and produce a typed
 * MoeRateLimitError. The caller is responsible for first checking
 * `resp.status === 429` so we don't try to consume a body twice on
 * the happy path.
 *
 * The function is async because we read the JSON body — never throws
 * (a malformed body falls through to flavor=unknown with no metadata).
 */
export async function parseRateLimitResponse(resp: Response): Promise<MoeRateLimitError> {
  const retryAfterHeader = resp.headers.get("Retry-After");
  const retryAfterSec = retryAfterHeader ? parseRetryAfter(retryAfterHeader) : null;

  let body: Record<string, unknown> = {};
  try {
    body = (await resp.json()) as Record<string, unknown>;
  } catch {
    // Empty body or non-JSON — leave body empty.
  }

  const errorCode = typeof body.error === "string" ? body.error : undefined;

  // Daily-cap path is identifiable by the orchestrator's specific
  // error code. Anything else under 429 is the @fastify/rate-limit
  // global ceiling unless we hear otherwise from a future server.
  let flavor: RateLimitFlavor;
  if (errorCode === "daily_token_cap_exceeded") {
    flavor = "daily-cap";
  } else if (errorCode === "too_many_concurrent_runs") {
    flavor = "concurrent-runs";
  } else if (
    errorCode === "rate_limited" ||
    (typeof body.statusCode === "number" && body.statusCode === 429)
  ) {
    // The API's one limiter refusal (apps/api/src/lib/rate-limit-buckets.ts), or the plugin's bare default.
    flavor = "per-minute";
  } else if (errorCode) {
    flavor = "unknown";
  } else {
    flavor = "unknown";
  }

  const details: RateLimitDetails = {
    flavor,
    retryAfterSec,
    errorCode,
    status: resp.status,
  };
  if (typeof body.message === "string" && body.message.trim() && flavor === "concurrent-runs")
    details.serverMessage = body.message.trim();
  if (typeof body.usedTokens === "number") details.usedTokens = body.usedTokens;
  if (typeof body.capTokens === "number") details.capTokens = body.capTokens;

  return new MoeRateLimitError(details);
}

/**
 * `Retry-After` per RFC 9110 is either a delta-seconds integer or
 * an HTTP-date. Our backend always emits the integer form, but we
 * tolerate the HTTP-date form for forward-compat with reverse
 * proxies that rewrite. Returns null on parse failure.
 */
function parseRetryAfter(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = parseInt(trimmed, 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const t = Date.parse(trimmed);
  if (!Number.isFinite(t)) return null;
  const delta = Math.ceil((t - Date.now()) / 1000);
  return delta >= 0 ? delta : 0;
}

/**
 * Format a rate-limit error for the analyst-facing chat marker.
 * Mirrors the existing `(cancelled)` / error-marker tone in
 * `moe-prompt.tsx` — short, no apology, action-oriented.
 *
 * Four flavors:
 *   - daily-cap → "You've reached today's limit on Moe. It resets in <human duration>."
 *   - concurrent-runs → the server's sentence: another of the analyst's questions is still running.
 *   - per-minute → "Too many requests — try again in <N>s."
 *   - unknown → "Rate limited — try again in <N>s." (or "shortly" if no Retry-After).
 */
export function formatRateLimitMessage(err: MoeRateLimitError): string {
  const { flavor, retryAfterSec, serverMessage } = err.details;

  if (flavor === "daily-cap") {
    const resetsIn = retryAfterSec ? humanizeDuration(retryAfterSec) : "later today";
    return `You've reached today's limit on Moe. It resets in ${resetsIn}.`;
  }

  if (flavor === "concurrent-runs") {
    return serverMessage ?? CONCURRENT_RUNS_LINE;
  }

  if (flavor === "per-minute") {
    if (retryAfterSec && retryAfterSec > 0) {
      return `Too many requests — try again in ${retryAfterSec}s.`;
    }
    return `Too many requests — try again shortly.`;
  }

  // unknown — be conservative on copy.
  if (retryAfterSec && retryAfterSec > 0) {
    return `Rate limited — try again in ${retryAfterSec}s.`;
  }
  return `Rate limited — try again shortly.`;
}

/** What the chat says when another of the analyst's questions is still running (the server's own sentence wins). */
const CONCURRENT_RUNS_LINE =
  "Another of your questions is still running. Ask this one when it finishes.";

function humanizeDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(seconds / 3600);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(seconds / 86400);
  return `${days}d`;
}
