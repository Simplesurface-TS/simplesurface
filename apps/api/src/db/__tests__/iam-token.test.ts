/**
 * Sprint 16 Phase 2 D3 cycle 3 audit fix — Cloud SQL IAM token cache tests.
 *
 * Locks the three behaviors that, taken together, prevent the cycle 3
 * staging fault from recurring:
 *
 *   1. Respects server-reported expiry_date — second call within
 *      validity returns the cached token without re-minting.
 *   2. Honors the 60s safety margin — when remaining time is <60s,
 *      treats the cached token as stale and re-mints (the actual
 *      failure mode that bit us: cache said "valid" while the token
 *      was within seconds of expiry server-side).
 *   3. Re-mints after expiry — once wallclock has passed expiresAt,
 *      the next call invokes the auth chain again.
 *
 * The fake auth client mirrors the slice of google-auth-library that
 * `createIamTokenCache` actually touches (`getClient()`, `getAccessToken()`,
 * `credentials.{access_token,expiry_date}`). No real GCP calls.
 */

import { describe, expect, it } from "vitest";
import { createIamTokenCache, type AuthClientLike, type AuthLike } from "../iam-token.js";

interface FakeAuthOptions {
  /** Lifetime to bake into each minted token's expiry_date (ms). */
  ttlMs: number;
  /**
   * Optional clock used to compute `expiry_date = now() + ttlMs` at
   * mint time. Defaults to a fixed start so tests are deterministic
   * even if they share a fake.
   */
  now?: () => number;
  /** Each minted token gets a unique value so tests can distinguish reuse from re-mint. */
  tokenPrefix?: string;
}

interface FakeAuth {
  auth: AuthLike;
  /** Number of times getClient() has been called. */
  getClientCalls: number;
  /** Number of times getAccessToken() has been called. */
  getAccessTokenCalls: number;
  /** All tokens ever minted, in order. */
  mintedTokens: string[];
}

function makeFakeAuth(opts: FakeAuthOptions): FakeAuth {
  const now = opts.now ?? (() => 1_000_000);
  const prefix = opts.tokenPrefix ?? "tok";
  const state: FakeAuth = {
    getClientCalls: 0,
    getAccessTokenCalls: 0,
    mintedTokens: [],
    auth: {
      async getClient(): Promise<AuthClientLike> {
        state.getClientCalls += 1;
        const client: AuthClientLike = {
          credentials: {},
          async getAccessToken() {
            state.getAccessTokenCalls += 1;
            const token = `${prefix}-${state.getAccessTokenCalls}`;
            const expiry = now() + opts.ttlMs;
            client.credentials.access_token = token;
            client.credentials.expiry_date = expiry;
            state.mintedTokens.push(token);
            return { token };
          },
        };
        return client;
      },
    },
  };
  return state;
}

describe("createIamTokenCache", () => {
  it("respects server-reported expiry_date — second call returns cached token without re-minting", async () => {
    let nowMs = 1_000_000;
    const fake = makeFakeAuth({ ttlMs: 30 * 60_000, now: () => nowMs });
    const cache = createIamTokenCache({
      authFactory: () => fake.auth,
      now: () => nowMs,
    });

    const first = await cache.getToken();
    // Advance clock 10 minutes — well within the 30-min token lifetime
    // and well clear of the 60s safety margin.
    nowMs += 10 * 60_000;
    const second = await cache.getToken();

    expect(first).toBe("tok-1");
    expect(second).toBe("tok-1");
    expect(fake.getAccessTokenCalls).toBe(1);
    expect(fake.mintedTokens).toEqual(["tok-1"]);
  });

  it("honors the 60s safety margin — treats <60s remaining as expired and re-mints", async () => {
    // This is the load-bearing case for the cycle 3 fault: the cached
    // token's server-reported expiry was within seconds of "now", but
    // the old 55-min hardcoded TTL kept handing it to postgres-js.
    let nowMs = 1_000_000;
    const fake = makeFakeAuth({ ttlMs: 30 * 60_000, now: () => nowMs });
    const cache = createIamTokenCache({
      authFactory: () => fake.auth,
      now: () => nowMs,
    });

    const first = await cache.getToken();
    expect(first).toBe("tok-1");

    // Advance clock so only 30 seconds remain on the cached token —
    // inside the 60s safety margin. The cache MUST re-mint.
    nowMs += 30 * 60_000 - 30_000;
    const second = await cache.getToken();

    expect(second).toBe("tok-2");
    expect(fake.getAccessTokenCalls).toBe(2);
    expect(fake.mintedTokens).toEqual(["tok-1", "tok-2"]);
  });

  it("re-mints after the cached token has fully expired", async () => {
    let nowMs = 1_000_000;
    const fake = makeFakeAuth({ ttlMs: 30 * 60_000, now: () => nowMs });
    const cache = createIamTokenCache({
      authFactory: () => fake.auth,
      now: () => nowMs,
    });

    const first = await cache.getToken();
    expect(first).toBe("tok-1");

    // Advance clock past the token's expiry_date entirely (35 min
    // when TTL was 30 min). Cache must re-mint.
    nowMs += 35 * 60_000;
    const second = await cache.getToken();

    expect(second).toBe("tok-2");
    expect(fake.getAccessTokenCalls).toBe(2);

    // And another call shortly after stays cached on the fresh token.
    nowMs += 60_000;
    const third = await cache.getToken();

    expect(third).toBe("tok-2");
    expect(fake.getAccessTokenCalls).toBe(2);
  });

  it("invokes onMint with the actual ttlMs (the observability hook)", async () => {
    // The audit lesson the consultant called out: had we logged actual
    // ttlMs values from day 1, the 30-min-vs-55-min mismatch would
    // have surfaced before staging took the hit. Lock the hook so it
    // can't silently regress.
    const nowMs = 1_000_000;
    const fake = makeFakeAuth({ ttlMs: 30 * 60_000, now: () => nowMs });
    const mints: Array<{ expiresAt: number; ttlMs: number }> = [];
    const cache = createIamTokenCache({
      authFactory: () => fake.auth,
      now: () => nowMs,
      onMint: (info) => mints.push(info),
    });

    await cache.getToken();
    expect(mints).toHaveLength(1);
    expect(mints[0]?.ttlMs).toBe(30 * 60_000);
    expect(mints[0]?.expiresAt).toBe(nowMs + 30 * 60_000);
  });

  it("throws a descriptive error when credentials response is malformed", async () => {
    // Defensive: if google-auth-library ever changes its response shape
    // (or the metadata server returns garbage), we want a clear error
    // rather than handing postgres-js `undefined` as the password.
    const malformedAuth: AuthLike = {
      async getClient() {
        return {
          credentials: {},
          async getAccessToken() {
            // Don't populate credentials — simulate a broken response.
            return { token: null };
          },
        };
      },
    };
    const cache = createIamTokenCache({ authFactory: () => malformedAuth });
    await expect(cache.getToken()).rejects.toThrow(/cloud_sql_iam_auth: malformed credentials/);
  });
});
