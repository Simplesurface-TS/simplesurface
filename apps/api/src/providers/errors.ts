/**
 * Provider error classes + classification helpers.
 *
 * The orchestrator's outer try/catch catches whatever propagates
 * out of a provider. Two classes surface different downstream
 * behaviour:
 *
 *  - `ProviderOutageError` — LLM-side availability failure
 *    (HTTP 529 overload, 5xx, connection refused, socket timeout).
 *    The failover client catches this and flips to the backup
 *    provider for the current turn.
 *  - `ApiKeyNotConfigured` — operator/deploy misconfiguration.
 *    Thrown by the BYOK resolver when an env var or DB lookup
 *    can't find a key. Not retryable, not failoverable — the
 *    orchestrator surfaces it as a 503-class run error.
 *
 * Every OTHER error (HTTP 400 / 401 / 403 / Zod schema failure /
 * unexpected response shape) is caller/bug territory and passes
 * through unchanged. Those are OUR problems, not the provider's
 * availability.
 */

import type { ProviderName } from "./types.js";

/**
 * Thrown when the upstream LLM is unavailable in a way that
 * flipping to a secondary provider could recover. `cause` carries
 * the original error for observability; `httpStatus` is the
 * surfaced status when we can pluck one off the SDK error.
 */
export class ProviderOutageError extends Error {
  readonly provider: ProviderName;
  readonly httpStatus?: number;
  readonly cause?: unknown;

  constructor(
    provider: ProviderName,
    message: string,
    opts: { httpStatus?: number; cause?: unknown } = {}
  ) {
    super(`[${provider}] provider outage: ${message}`);
    this.name = "ProviderOutageError";
    this.provider = provider;
    this.httpStatus = opts.httpStatus;
    this.cause = opts.cause;
  }
}

/**
 * Thrown by `envKeyResolver` (and future DB resolvers) when the
 * requested API key can't be located. Intentionally distinct from
 * authentication failures (401 from the provider) — those are
 * runtime, this is config-time.
 */
export class ApiKeyNotConfigured extends Error {
  readonly provider: ProviderName;
  readonly orgId: string;

  constructor(provider: ProviderName, orgId: string, hint: string) {
    super(`api key for provider "${provider}" (org="${orgId}") is not configured — ${hint}`);
    this.name = "ApiKeyNotConfigured";
    this.provider = provider;
    this.orgId = orgId;
  }
}

/**
 * Node error codes we treat as outage-class. `undici` (Node's
 * built-in fetch transport) surfaces these for TCP-level and
 * socket-level failures that an outage-flip should recover.
 */
const OUTAGE_NODE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

/**
 * Inspect an unknown throwable and decide whether it's an LLM-side
 * outage (→ `ProviderOutageError`) or should propagate unchanged
 * (bad-request, auth, code-level bug). Shared by the Anthropic +
 * OpenAI providers so the taxonomy stays consistent.
 *
 * Caller passes the provider name so the wrapped error surfaces
 * which vendor failed, and the original error so we can carry it
 * on `cause` for observability.
 */
export function classifyError(err: unknown, provider: ProviderName): Error {
  if (err instanceof ProviderOutageError) return err;
  if (err instanceof ApiKeyNotConfigured) return err;

  const httpStatus = extractHttpStatus(err);
  if (typeof httpStatus === "number") {
    // 529 is Anthropic's "overloaded"; every 5xx + 529 is an
    // availability event, not a request-shape bug.
    if (httpStatus === 529 || (httpStatus >= 500 && httpStatus < 600)) {
      return new ProviderOutageError(provider, messageFor(err), {
        httpStatus,
        cause: err,
      });
    }
    // 400 / 401 / 403 / 404 / 422 → our bug or user's invalid key.
    // Pass through unchanged so the orchestrator can report it.
    return err instanceof Error ? err : new Error(String(err));
  }

  const code = extractNodeCode(err);
  if (code && OUTAGE_NODE_CODES.has(code)) {
    return new ProviderOutageError(provider, messageFor(err), { cause: err });
  }

  // Abort errors from AbortController are client-side cancellation,
  // not outage. Let them propagate so the orchestrator's abort path
  // can unwind cleanly.
  if (err instanceof Error && err.name === "AbortError") {
    return err;
  }

  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Inspect `err.status` (Anthropic SDK) and `err.response?.status`
 * (older SDK shapes). Returns undefined if neither is a number.
 */
function extractHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const any = err as { status?: unknown; response?: { status?: unknown } };
  if (typeof any.status === "number") return any.status;
  if (any.response && typeof any.response.status === "number") return any.response.status;
  return undefined;
}

function extractNodeCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const any = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof any.code === "string") return any.code;
  if (any.cause && typeof any.cause.code === "string") return any.cause.code;
  return undefined;
}

function messageFor(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Predicate mirroring `classifyError` without wrapping — useful
 * for tests and callers that just want to branch on "should I
 * flip providers?" without changing the error object.
 */
export function isOutageError(err: unknown): boolean {
  if (err instanceof ProviderOutageError) return true;
  const httpStatus = extractHttpStatus(err);
  if (typeof httpStatus === "number") {
    return httpStatus === 529 || (httpStatus >= 500 && httpStatus < 600);
  }
  const code = extractNodeCode(err);
  return !!code && OUTAGE_NODE_CODES.has(code);
}
