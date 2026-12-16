// @vitest-environment jsdom
/**
 * Regression guard for the `/settings/billing` cold-load bug.
 *
 * Needs a DOM, so this file opts into jsdom — the web vitest root
 * environment is "node" (see vitest.config).
 *
 * hotfix-2026-07-24 — the ORIGINAL version of this file mocked
 * `window.Clerk` directly and every test pre-set it before calling
 * `apiFetch`. That's the exact state that was never broken: a real cold
 * load starts with `window.Clerk` not attached to the page AT ALL
 * (clerk-js is still a loading `<script>` tag), and the old
 * `getActiveClerkToken` returned `null` instantly in that state — no
 * wait, no retry, just a silent Authorization-less request. Every test
 * here failed to catch it because every test started from
 * `window.Clerk` already existing.
 *
 * The fix replaces `window.Clerk` polling with a registration seam
 * (`registerClerkTokenGetter`, called by `ClerkTokenBridge` once
 * Clerk's own `useAuth().isLoaded` flips true) that `apiFetch` awaits,
 * bounded. These tests exercise that seam directly — each one resets
 * the module (`vi.resetModules()` + fresh dynamic import) so the
 * module-level registration state from a prior test can't leak into
 * the next and mask a "call arrives before registration" cold start.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function lastFetchHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined;
  return (init?.headers as Record<string, string>) ?? {};
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("apiFetch — Clerk cold-load readiness", () => {
  it("reproduces the real cold load — no getter registered at call time, registration arrives shortly after — and carries Authorization on the FIRST fetch attempt", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");

    const fetchMock = vi.fn(async () => okJson({ provisioned: true }));
    vi.stubGlobal("fetch", fetchMock);

    // apiFetch is called with NOTHING registered yet — the exact shape
    // of a true cold load, where the on-mount fetch fires before
    // ClerkTokenBridge's effect has run. Registration lands 60ms later,
    // simulating clerk-js finishing its own load.
    setTimeout(() => {
      registerClerkTokenGetter(async () => "tok_ready");
    }, 60);

    const res = await apiFetch<{ provisioned: boolean }>("/user/credits");

    expect(res).toEqual({ provisioned: true });
    // Exactly one fetch — the bug this guards against needed a manual
    // Retry to succeed; a fixed cold load needs none.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastFetchHeaders(fetchMock)["Authorization"]).toBe("Bearer tok_ready");
  });

  it("signed-out user fails fast — no timeout wait once Clerk reports loaded with no session", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");

    const fetchMock = vi.fn(async () => okJson({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    // Fake time: "fast" is counted in the code's own timers, never in the
    // runner's wall clock (a busy CI runner is not the code being slow).
    vi.useFakeTimers();

    // ClerkTokenBridge registers a fixed `null` getter once
    // isLoaded && !isSignedIn — same 60ms cold-start delay as above.
    setTimeout(() => {
      registerClerkTokenGetter(async () => null);
    }, 60);

    let done = false;
    const call = apiFetch("/user/credits").then(() => {
      done = true;
    });
    // Bounded by Clerk's own (short) load time, not the 4s ceiling —
    // a signed-out user must never eat the full registration timeout:
    // with only 100 ms of the clock run, the call has already finished.
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toBe(true);
    await call;

    expect(lastFetchHeaders(fetchMock)["Authorization"]).toBeUndefined();
  });

  it("attaches the token immediately when the getter is already registered (warm load)", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");
    registerClerkTokenGetter(async () => "tok_warm");

    const fetchMock = vi.fn(async () => okJson({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/user/credits");

    expect(lastFetchHeaders(fetchMock)["Authorization"]).toBe("Bearer tok_warm");
  });

  it("never hangs — proceeds tokenless if registration never happens, and reports the pathological case exactly once via sendBeacon", async () => {
    vi.useFakeTimers();
    const { apiFetch } = await import("../api");
    // No registerClerkTokenGetter call at all: clerk-js never loads.

    const fetchMock = vi.fn(async () => okJson({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const sendBeaconMock = vi.fn(() => true);
    Object.defineProperty(window.navigator, "sendBeacon", {
      value: sendBeaconMock,
      writable: true,
      configurable: true,
    });

    const promise = apiFetch("/user/credits");
    await vi.advanceTimersByTimeAsync(4000);
    await promise;

    expect(lastFetchHeaders(fetchMock)["Authorization"]).toBeUndefined();
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock).toHaveBeenCalledWith("/api/clerk-readiness-timeout", expect.any(String));
  });
});

describe("apiFetch — a token-less 401 waits for Clerk and retries once (staging smoke, 22 Oct)", () => {
  function status(code: number, body: unknown = {}) {
    return { ok: code >= 200 && code < 300, status: code, json: async () => body };
  }

  it("slow Clerk: the first request goes out without a token and gets 401; once Clerk is ready it is retried with the token, and the caller only sees the answer", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.["Authorization"];
      return auth ? status(200, { orgName: "Acme" }) : status(401, { error: "unauthorized" });
    });
    vi.stubGlobal("fetch", fetchMock);

    const call = apiFetch<{ orgName: string }>("/org/summary");
    // Clerk's readiness wait (4 s) runs out: the request goes without a token.
    await vi.advanceTimersByTimeAsync(4_100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Clerk arrives later.
    registerClerkTokenGetter(async () => "tok_late");
    await vi.advanceTimersByTimeAsync(10);

    await expect(call).resolves.toEqual({ orgName: "Acme" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(lastFetchHeaders(fetchMock)["Authorization"]).toBe("Bearer tok_late");
  });

  it("a signed-out user keeps the 401 (no token to retry with), and nothing is retried", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");
    registerClerkTokenGetter(async () => null);
    const fetchMock = vi.fn(async () => status(401, { error: "unauthorized" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiFetch("/org/summary")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a 401 for a request that DID carry a token is not retried here", async () => {
    const { apiFetch, registerClerkTokenGetter } = await import("../api");
    registerClerkTokenGetter(async () => "tok_expired");
    const fetchMock = vi.fn(async () => status(401, { error: "unauthorized" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiFetch("/org/summary")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("apiFetch — the late-token wait follows the caller's abort (review of #910, N1)", () => {
  it("an aborted caller stops waiting for Clerk at once and retries nothing", async () => {
    const { apiFetch, LATE_CLERK_WAIT } = await import("../api");
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    LATE_CLERK_WAIT.ms = 30_000;
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: "unauthorized" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const call = apiFetch("/org/summary", { signal: controller.signal });
    const settled = call.then(
      () => "resolved",
      (e: { status?: number }) => e.status
    );
    await vi.advanceTimersByTimeAsync(4_100); // Clerk's readiness wait runs out: sent without a token, 401
    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    // Settled long before the 30 s wait would have ended, with the original 401, and no retry.
    await expect(settled).resolves.toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
