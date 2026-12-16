/**
 * Cloud SQL IAM access-token cache.
 *
 * Sprint 16 Phase 2 D3 cycle 3 audit fix — separated from `db/index.ts`
 * because the previous in-place implementation hardcoded a 55-minute
 * cache TTL on the assumption that Cloud SQL IAM access tokens always
 * have a 1-hour lifetime. They don't: in some Cloud Run + metadata-
 * server configurations the access_token returned by google-auth-library
 * carries a shorter expiry. When the actual TTL is shorter than 55 min,
 * the cache hands stale tokens to postgres-js, every new connection
 * fails with PostgreSQL `28000` ("Cloud SQL IAM service account
 * authentication failed"), and downstream routes 500.
 *
 * This module trusts the auth library's reported `expiry_date` instead
 * of guessing. It also exposes a testable factory so unit tests can
 * inject a fake GoogleAuth client and assert cache behavior without
 * hitting GCP.

 */

import { GoogleAuth } from "google-auth-library";

const SAFETY_MARGIN_MS = 60_000;

interface CachedToken {
  /** The bearer token string handed to postgres-js as the password. */
  value: string;
  /** Server-reported expiry (ms since epoch) from `credentials.expiry_date`. */
  expiresAt: number;
}

/**
 * Minimal slice of GoogleAuth we exercise. Tests inject a fake that
 * implements just this surface; production passes the real GoogleAuth.
 */
export interface AuthLike {
  getClient(): Promise<AuthClientLike>;
}

/**
 * Minimal slice of the auth client we exercise. After `getAccessToken()`
 * returns, the client's `credentials` are populated with `access_token`
 * and `expiry_date`.
 */
export interface AuthClientLike {
  getAccessToken(): Promise<{ token?: string | null }>;
  credentials: {
    access_token?: string | null;
    expiry_date?: number | null;
  };
}

export interface IamTokenCacheOptions {
  /**
   * Factory returning the auth client. Defaults to a GoogleAuth
   * instance scoped for Cloud SQL Login. Tests inject a fake.
   */
  authFactory?: () => AuthLike;
  /** Clock override for test determinism. Defaults to Date.now. */
  now?: () => number;
  /**
   * Observability hook: invoked every time a fresh token is minted.
   * Production wires this to the structured logger so we have a
   * record of actual TTLs (the missing data that would have caught
   * this bug pre-emptively).
   */
  onMint?: (info: { expiresAt: number; ttlMs: number }) => void;
}

export interface IamTokenCache {
  /**
   * Returns a valid Cloud SQL IAM access token, minting a new one if
   * the cached token has expired (or is within the safety margin).
   */
  getToken(): Promise<string>;
}

/**
 * Build a fresh IAM token cache. Each call returns an independent cache
 * — share one instance across the whole app (the postgres-js password
 * callback is a single-instance closure) and let tests construct
 * isolated caches per case.
 */
export function createIamTokenCache(opts: IamTokenCacheOptions = {}): IamTokenCache {
  const now = opts.now ?? (() => Date.now());
  const authFactory = opts.authFactory ?? defaultAuthFactory;

  let cached: CachedToken | null = null;
  let auth: AuthLike | null = null;

  return {
    async getToken(): Promise<string> {
      const t = now();
      if (cached && cached.expiresAt - SAFETY_MARGIN_MS > t) {
        return cached.value;
      }
      if (!auth) {
        auth = authFactory();
      }
      const client = await auth.getClient();
      // Calling getAccessToken() is what populates client.credentials —
      // we discard the return value's `token` because the credentials
      // object is the canonical source for both fields (token + expiry).
      await client.getAccessToken();
      const accessToken = client.credentials.access_token;
      const expiresAt = client.credentials.expiry_date;
      if (!accessToken || !expiresAt) {
        throw new Error(
          "cloud_sql_iam_auth: malformed credentials response — missing access_token or expiry_date. " +
            "google-auth-library should populate both after getAccessToken(); the metadata server may have " +
            "returned an unexpected payload."
        );
      }
      cached = { value: accessToken, expiresAt };
      opts.onMint?.({ expiresAt, ttlMs: expiresAt - t });
      return accessToken;
    },
  };
}

function defaultAuthFactory(): AuthLike {
  return new GoogleAuth({
    scopes: ["https://www.googleapis.com/auth/sqlservice.login"],
  });
}

/** Exported for tests only — the safety margin between cached expiry and "stale". */
export const __SAFETY_MARGIN_MS_FOR_TESTS = SAFETY_MARGIN_MS;
