/**
 * Moe Studio v1 — per-provider BYOK key validators (Phase B4).
 *
 * Each provider validator makes ONE cheap test call against the
 * provider's API to verify the supplied key actually works. The
 * route uses this on POST to fail-soft before we persist a bad key
 * (and to populate `validated_at` / `validation_error` so the
 * Settings page can render the right state).
 *
 * # Failure semantics
 *
 * All validators return a discriminated union — `{ ok: true }` on
 * success, `{ ok: false, error }` on every other path. We NEVER
 * throw; the caller turns a `{ ok: false }` into a 400 with the
 * human message, and `{ ok: true }` into a 200 + DB write. This
 * keeps the failure path predictable from the route's POV and
 * means a flaky provider doesn't surface as a 500 in our error
 * monitor.
 *
 * # Never leak the key
 *
 * The `error` strings are intentionally generic — they describe the
 * failure shape (401, 403, network, malformed) but never include the
 * supplied key (or any prefix of it). The provider's own error body
 * is NOT echoed back to the user because some providers (notably
 * Anthropic and Groq) include the request id or a partial header
 * value in error responses, and we don't want any of that surfacing
 * in our error trail.
 *
 * # 10s timeout
 *
 * Every fetch is wrapped in an AbortSignal with a 10s timeout. The
 * Settings page blocks on this call (it's a synchronous "save +
 * validate" flow), so 10s is the upper bound the analyst sees before
 * we give up and render the validation-error path.
 *
 * # Gemini Vertex AI
 *
 * The Gemini validator mints a short-lived access token from the
 * supplied service-account JSON (via `google-auth-library`'s JWT
 * strategy — same path the run-time inference provider uses) and
 * pings Vertex AI's `generateContent` endpoint with a 1-token request.
 * This catches IAM-denied, wrong-project, and Vertex-API-not-enabled
 * setups at save-time rather than at first-use.
 */

import { JWT } from "google-auth-library";

import type { MoeStudioProvider } from "@simplesurface/shared";

/** Timeout for every provider validation call. 10s upper bound. */
const VALIDATION_TIMEOUT_MS = 10_000;

/**
 * Tagged union — every validator returns one of these shapes.
 * `validatedAt` is only present on success, so callers don't have
 * to stamp it themselves at every call site.
 */
export type ValidationResult = { ok: true; validatedAt: string } | { ok: false; error: string };

/**
 * Shape of the key payload accepted by `validateProviderKey`.
 *
 * Either `apiKey` (string-key providers) OR `serviceAccount` (Gemini
 * via Vertex AI) will be set — never both, never neither. Enforced
 * at the route layer by the zod schema; this function asserts the
 * right shape per provider and bails with `{ ok: false }` if the
 * route sent the wrong combination.
 */
export interface KeyData {
  apiKey?: string;
  serviceAccount?: Record<string, unknown>;
}

/**
 * Dispatch by provider. Returns a `ValidationResult` — see top-of-
 * file for failure semantics.
 *
 * The provider arg is the same enum as `user_api_keys.provider`
 * and `MoeStudioProvider` from shared. Any new provider added to
 * the enum must add its branch here AND the CHECK constraint in
 * the B1 migration.
 */
export async function validateProviderKey(
  provider: MoeStudioProvider,
  keyData: KeyData
): Promise<ValidationResult> {
  switch (provider) {
    case "anthropic":
      return validateAnthropic(keyData.apiKey);
    case "openai":
      return validateOpenAI(keyData.apiKey);
    case "gemini":
      return validateGemini(keyData.serviceAccount);
    case "groq":
      return validateGroq(keyData.apiKey);
    case "fireworks":
      return validateFireworks(keyData.apiKey);
    case "perplexity":
      return validatePerplexity(keyData.apiKey);
    default: {
      // Exhaustiveness check — if a new provider lands on the enum
      // and someone forgets to wire a validator here, the TS
      // compiler flags `_exhaustive: never` at build time.
      const _exhaustive: never = provider;
      return { ok: false, error: `Unsupported provider: ${String(_exhaustive)}` };
    }
  }
}

/* ── helpers ──────────────────────────────────────────────────── */

/**
 * Build an `AbortSignal` that fires after `VALIDATION_TIMEOUT_MS`.
 * Returns the controller so callers can clear the timer once the
 * fetch settles (otherwise the timer keeps the process alive in
 * test environments).
 */
function timeoutSignal(): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), VALIDATION_TIMEOUT_MS);
  return { signal: controller.signal, clear: () => clearTimeout(t) };
}

/**
 * Wrap a fetch in a typed try/catch that distinguishes the three
 * outcomes we care about:
 *   - HTTP 2xx → caller handles success path
 *   - HTTP non-2xx → mapped to a generic auth-or-quota error
 *   - network error / abort → mapped to a "can't reach <provider>" error
 *
 * The provider's response body is NEVER echoed — see top-of-file.
 */
async function safeFetch(
  providerName: string,
  url: string,
  init: RequestInit
): Promise<ValidationResult> {
  const { signal, clear } = timeoutSignal();
  try {
    const res = await fetch(url, { ...init, signal });
    if (res.ok) {
      // Drain the body so the connection can return to the pool —
      // we don't care about the response content for a validation
      // ping, only the status code.
      await res.text().catch(() => undefined);
      return { ok: true, validatedAt: new Date().toISOString() };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: `The ${providerName} API rejected the supplied key (HTTP ${res.status}). Please double-check it.`,
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        error: `${providerName} is rate-limiting validation requests (HTTP 429). Try again in a moment.`,
      };
    }
    return {
      ok: false,
      error: `${providerName} returned an unexpected HTTP ${res.status} during key validation.`,
    };
  } catch {
    // AbortError / TypeError / DNS errors all funnel here — we
    // collapse them into one user-facing message because the
    // distinction doesn't help the analyst fix their setup.
    return {
      ok: false,
      error: `Could not reach ${providerName} — check your network or the key.`,
    };
  } finally {
    clear();
  }
}

/* ── per-provider validators ──────────────────────────────────── */

/**
 * Anthropic — POST /v1/messages with a 1-token claude-haiku-4-5
 * call. Anthropic doesn't expose a free "is this key valid" endpoint
 * (no /models, no /me); a single-token POST is the cheapest path
 * that meaningfully exercises auth.
 *
 * Auth header is `x-api-key` (not Bearer) and the SDK requires the
 * `anthropic-version` header on every call.
 */
async function validateAnthropic(apiKey: string | undefined): Promise<ValidationResult> {
  if (!apiKey) {
    return { ok: false, error: "Missing apiKey for anthropic provider." };
  }
  return safeFetch("Anthropic", "https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
}

/**
 * OpenAI — GET /v1/models. Cheapest possible validation: lists
 * model ids, no tokens billed, fast.
 */
async function validateOpenAI(apiKey: string | undefined): Promise<ValidationResult> {
  if (!apiKey) {
    return { ok: false, error: "Missing apiKey for openai provider." };
  }
  return safeFetch("OpenAI", "https://api.openai.com/v1/models", {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}` },
  });
}

/**
 * Region used for the Vertex validation ping.
 */
const VERTEX_VALIDATION_REGION = "us-central1";
const VERTEX_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
/**
 * Cheap, broadly-available Gemini model on Vertex. Used only for a
 * 1-token ping — we never read the candidate text. Picked to match a
 * model that's enabled by default on any Vertex-AI-enabled project.
 */
const VERTEX_VALIDATION_MODEL = "gemini-2.5-flash";

/**
 * Gemini (Vertex AI) — structural validation + real auth ping.
 *
 * Step 1: assert the service-account JSON has the fields needed to
 * mint a token (`type`, `project_id`, `private_key_id`,
 * `private_key`, `client_email`, `token_uri`) and that the
 * private_key looks PEM-encoded. Catches paste-errors before we hit
 * the network.
 *
 * Step 2: mint a short-lived OAuth2 access token via
 * `google-auth-library`'s JWT strategy.
 *
 * Step 3: POST `generateContent` with `maxOutputTokens: 1` against
 * the cheapest Gemini model. Map the response status:
 *   - 200 → ok
 *   - 401/403 → IAM denied / API not enabled (most common: missing
 *     "Vertex AI User" role on the SA)
 *   - 404 → Vertex unavailable in this region/project (most common:
 *     Vertex AI API not enabled on the project)
 *   - other non-2xx → generic rejection
 *
 * Token-mint failures (invalid PEM, revoked key, malformed JWT)
 * surface as a "could not authenticate" error before the Vertex ping
 * even runs.
 */
async function validateGemini(
  serviceAccount: Record<string, unknown> | undefined
): Promise<ValidationResult> {
  if (!serviceAccount) {
    return {
      ok: false,
      error: "Gemini requires a Vertex AI service-account JSON in the `serviceAccount` field.",
    };
  }
  const required = [
    "type",
    "project_id",
    "private_key_id",
    "private_key",
    "client_email",
    "token_uri",
  ];
  const missing = required.filter((k) => typeof serviceAccount[k] !== "string");
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Service-account JSON is missing required fields: ${missing.join(", ")}`,
    };
  }
  if (serviceAccount.type !== "service_account") {
    return {
      ok: false,
      error: 'Service-account JSON `type` field must be "service_account".',
    };
  }
  const privateKey = serviceAccount.private_key as string;
  if (!privateKey.includes("BEGIN PRIVATE KEY")) {
    return {
      ok: false,
      error: "Service-account `private_key` does not look like a PEM-encoded key.",
    };
  }

  // Mint an access token. A failure here means the SA-JSON is
  // structurally valid but the private_key can't be used to sign a
  // JWT (corrupted PEM, revoked key, etc.) — collapse into a single
  // generic error; the auth-library's own message can leak
  // private_key_id or project_id which we don't want to surface.
  const clientEmail = serviceAccount.client_email as string;
  const projectId = serviceAccount.project_id as string;
  let accessToken: string | null | undefined;
  try {
    const jwt = new JWT({
      email: clientEmail,
      key: privateKey,
      scopes: [VERTEX_SCOPE],
    });
    const tokenResponse = await jwt.authorize();
    accessToken = tokenResponse.access_token;
  } catch {
    return {
      ok: false,
      error:
        "Could not authenticate to Google with the supplied service account. Check the `private_key` and that the service account has not been revoked.",
    };
  }
  if (!accessToken) {
    return {
      ok: false,
      error:
        "Could not authenticate to Google with the supplied service account. Check the `private_key` and that the service account has not been revoked.",
    };
  }

  // Ping Vertex with a 1-token generateContent call. Reuse the
  // same timeout-signal helper that the bearer-key validators use.
  const region = VERTEX_VALIDATION_REGION;
  const url =
    `https://${region}-aiplatform.googleapis.com/v1/projects/${projectId}` +
    `/locations/${region}/publishers/google/models/${VERTEX_VALIDATION_MODEL}:generateContent`;
  const { signal, clear } = timeoutSignal();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "ping" }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
      signal,
    });
    if (res.ok) {
      await res.text().catch(() => undefined);
      return { ok: true, validatedAt: new Date().toISOString() };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error:
          "Vertex AI rejected the service account (HTTP " +
          res.status +
          "). Ensure the service account has the 'Vertex AI User' role and that the Vertex AI API is enabled on the project.",
      };
    }
    if (res.status === 404) {
      return {
        ok: false,
        error:
          "Vertex AI is not available for this project or region (HTTP 404). Check that the Vertex AI API is enabled on the project.",
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        error: "Vertex AI is rate-limiting validation requests (HTTP 429). Try again in a moment.",
      };
    }
    return {
      ok: false,
      error: `Vertex AI rejected the credentials (HTTP ${res.status}).`,
    };
  } catch {
    return {
      ok: false,
      error: "Could not reach Vertex AI — check your network or the service-account configuration.",
    };
  } finally {
    clear();
  }
}

/**
 * Groq — GET /openai/v1/models. Groq exposes an OpenAI-compatible
 * surface; the models list is the cheapest validation path.
 */
async function validateGroq(apiKey: string | undefined): Promise<ValidationResult> {
  if (!apiKey) {
    return { ok: false, error: "Missing apiKey for groq provider." };
  }
  return safeFetch("Groq", "https://api.groq.com/openai/v1/models", {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}` },
  });
}

/**
 * Fireworks — GET /inference/v1/models. Same pattern as Groq —
 * OpenAI-compatible surface, list models for cheap validation.
 */
async function validateFireworks(apiKey: string | undefined): Promise<ValidationResult> {
  if (!apiKey) {
    return { ok: false, error: "Missing apiKey for fireworks provider." };
  }
  return safeFetch("Fireworks", "https://api.fireworks.ai/inference/v1/models", {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}` },
  });
}

/**
 * Perplexity — POST /chat/completions with `sonar` model + 1
 * max-token. Perplexity has no /models endpoint, so a minimal
 * completion is the cheapest valid exercise of auth.
 */
async function validatePerplexity(apiKey: string | undefined): Promise<ValidationResult> {
  if (!apiKey) {
    return { ok: false, error: "Missing apiKey for perplexity provider." };
  }
  return safeFetch("Perplexity", "https://api.perplexity.ai/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "sonar",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    }),
  });
}
