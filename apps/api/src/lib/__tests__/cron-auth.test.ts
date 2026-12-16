/**
 * Tests for the cron OIDC verifier (lib/cron-auth.ts).
 *
 * The real Google signature check is provided by google-auth-library
 * and exercised at runtime; here we inject a stub verifier so we can
 * lock in OUR gate logic deterministically and offline:
 *   - fail closed when unconfigured
 *   - reject a missing / malformed token
 *   - require email_verified
 *   - require the exact cron service account
 */

import { describe, expect, it, vi } from "vitest";
import type { FastifyRequest } from "fastify";
import { authenticateCronRequest, type CronOidcPayload, type OidcVerifier } from "../cron-auth.js";

const AUD = "https://api.example.test";
const SA = "blitz-v3-cron@your-gcp-project.iam.gserviceaccount.com";

function reqWith(authorization?: string): FastifyRequest {
  return { headers: authorization ? { authorization } : {} } as unknown as FastifyRequest;
}

function stubVerifier(payload: CronOidcPayload | null): OidcVerifier {
  return vi.fn(async () => payload);
}

const goodPayload: CronOidcPayload = { email: SA, email_verified: true, aud: AUD, sub: "123" };

describe("authenticateCronRequest", () => {
  it("fails closed when audience is unset", async () => {
    const res = await authenticateCronRequest(reqWith(`Bearer x`), {
      serviceAccountEmail: SA,
      verifier: stubVerifier(goodPayload),
    });
    expect(res).toEqual({ ok: false, reason: "missing_config" });
  });

  it("fails closed when service account is unset", async () => {
    const res = await authenticateCronRequest(reqWith(`Bearer x`), {
      audience: AUD,
      verifier: stubVerifier(goodPayload),
    });
    expect(res).toEqual({ ok: false, reason: "missing_config" });
  });

  it("rejects a request with no Authorization header", async () => {
    const verifier = stubVerifier(goodPayload);
    const res = await authenticateCronRequest(reqWith(undefined), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier,
    });
    expect(res).toEqual({ ok: false, reason: "missing_token" });
    // The verifier must not even run without a token.
    expect(verifier).not.toHaveBeenCalled();
  });

  it("rejects a non-Bearer Authorization header", async () => {
    const res = await authenticateCronRequest(reqWith("token abc"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier: stubVerifier(goodPayload),
    });
    expect(res).toEqual({ ok: false, reason: "missing_token" });
  });

  it("accepts a Google-signed token for the cron service account", async () => {
    const verifier = stubVerifier(goodPayload);
    const res = await authenticateCronRequest(reqWith("Bearer good.jwt.token"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier,
    });
    expect(res).toEqual({ ok: true });
    // Audience is passed through to the verifier so the signature check
    // binds the token to OUR service.
    expect(verifier).toHaveBeenCalledWith("good.jwt.token", AUD);
  });

  it("accepts email_verified encoded as the string 'true'", async () => {
    const res = await authenticateCronRequest(reqWith("Bearer good"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier: stubVerifier({ ...goodPayload, email_verified: "true" }),
    });
    expect(res).toEqual({ ok: true });
  });

  it("rejects a token from a different service account", async () => {
    const res = await authenticateCronRequest(reqWith("Bearer good"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier: stubVerifier({ ...goodPayload, email: "attacker@evil.iam.gserviceaccount.com" }),
    });
    expect(res).toEqual({ ok: false, reason: "wrong_service_account" });
  });

  it("rejects a token whose email is not verified", async () => {
    const res = await authenticateCronRequest(reqWith("Bearer good"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier: stubVerifier({ ...goodPayload, email_verified: false }),
    });
    expect(res).toEqual({ ok: false, reason: "email_not_verified" });
  });

  it("treats a verifier that throws (bad signature / wrong aud / expired) as invalid_token", async () => {
    const verifier: OidcVerifier = vi.fn(async () => {
      throw new Error("Wrong recipient, payload audience != requiredAudience");
    });
    const res = await authenticateCronRequest(reqWith("Bearer forged"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier,
    });
    expect(res).toEqual({ ok: false, reason: "invalid_token" });
  });

  it("treats a verifier that returns null as invalid_token", async () => {
    const res = await authenticateCronRequest(reqWith("Bearer empty"), {
      audience: AUD,
      serviceAccountEmail: SA,
      verifier: stubVerifier(null),
    });
    expect(res).toEqual({ ok: false, reason: "invalid_token" });
  });
});
