/**
 * Cron OIDC authentication.
 *
 * Cloud Scheduler invokes our daily jobs with an OIDC token in the
 * `Authorization: Bearer <jwt>` header. The token is GOOGLE-signed
 * for a dedicated `blitz-v3-cron` service account, with an `aud`
 * claim we control via the job's `--oidc-token-audience`.
 *
 * Why this lives OUTSIDE the Clerk plugin:
 *   - The Clerk plugin (plugins/clerk-auth.ts) verifies Clerk session
 *     JWTs on the SAME Authorization header. A Google OIDC token is
 *     not a Clerk token; muxing two trust roots onto one header inside
 *     the most security-critical plugin would widen its blast radius.
 *     Cron routes mount under /internal (no global authenticate hook)
 *     and call this verifier directly, exactly like
 *     routes/internal/test-cleanup.ts self-gates on a shared secret.
 *
 * The gate is three checks, ALL required:
 *   1. The token is genuinely Google-signed AND its `aud` matches our
 *      configured audience (google-auth-library verifies the signature
 *      against Google's rotating JWKS and the audience in one call).
 *   2. `email_verified === true`.
 *   3. `email` equals our dedicated cron service account.
 *
 * An attacker cannot forge a Google-signed token for our service
 * account, so reaching this route from the public internet is harmless
 * without one — the same security model as test-cleanup.
 *
 * Config (read from env at call time; injectable for tests):
 *   CRON_OIDC_AUDIENCE          — the audience string the job mints
 *   CRON_SERVICE_ACCOUNT_EMAIL  — the cron SA the token must carry
 *
 * Fail closed: if either is unset, EVERY call is rejected. We never
 * want a missing env var to silently open the route.
 */

import { OAuth2Client } from "google-auth-library";
import type { FastifyRequest } from "fastify";

/** Minimal shape we read off a verified Google OIDC token. */
export interface CronOidcPayload {
  email?: string;
  email_verified?: boolean | string;
  aud?: string | string[];
  sub?: string;
}

/**
 * Verify a Google OIDC id token against `audience` and return its
 * payload. Default implementation uses a shared OAuth2Client (it caches
 * Google's certs internally). Tests inject a stub so the verifier path
 * runs without a real network call.
 */
export type OidcVerifier = (idToken: string, audience: string) => Promise<CronOidcPayload | null>;

const sharedClient = new OAuth2Client();
const defaultVerifier: OidcVerifier = async (idToken, audience) => {
  const ticket = await sharedClient.verifyIdToken({ idToken, audience });
  return (ticket.getPayload() as CronOidcPayload | undefined) ?? null;
};

export interface CronAuthOptions {
  audience?: string;
  serviceAccountEmail?: string;
  verifier?: OidcVerifier;
}

export interface CronAuthResult {
  ok: boolean;
  /** Stable, log-safe reason a request was rejected. */
  reason?:
    | "missing_config"
    | "missing_token"
    | "invalid_token"
    | "email_not_verified"
    | "wrong_service_account";
}

function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  const header = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

/**
 * Authenticate a Cloud Scheduler request. Returns `{ ok: true }` only
 * when the bearer token is a Google-signed OIDC token for the
 * configured cron service account with the configured audience. Never
 * throws — verifier failures collapse to `invalid_token` so the route
 * can answer with a single uniform 401.
 */
export async function authenticateCronRequest(
  request: FastifyRequest,
  options: CronAuthOptions = {}
): Promise<CronAuthResult> {
  const audience = options.audience ?? process.env.CRON_OIDC_AUDIENCE;
  const serviceAccountEmail = options.serviceAccountEmail ?? process.env.CRON_SERVICE_ACCOUNT_EMAIL;

  // Fail closed when unconfigured — a missing env var must reject,
  // never open the route.
  if (!audience || !serviceAccountEmail) {
    return { ok: false, reason: "missing_config" };
  }

  const token = extractBearerToken(request.headers.authorization);
  if (!token) {
    return { ok: false, reason: "missing_token" };
  }

  const verify = options.verifier ?? defaultVerifier;
  let payload: CronOidcPayload | null;
  try {
    payload = await verify(token, audience);
  } catch {
    // Bad signature, wrong audience, expired, malformed — all the same
    // to us: not a token we trust.
    return { ok: false, reason: "invalid_token" };
  }
  if (!payload) {
    return { ok: false, reason: "invalid_token" };
  }

  // Google encodes email_verified as a boolean on SA OIDC tokens, but
  // tolerate the string "true" some token shapes use.
  const emailVerified = payload.email_verified === true || payload.email_verified === "true";
  if (!emailVerified) {
    return { ok: false, reason: "email_not_verified" };
  }

  if (payload.email !== serviceAccountEmail) {
    return { ok: false, reason: "wrong_service_account" };
  }

  return { ok: true };
}
