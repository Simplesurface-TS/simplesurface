// @vitest-environment jsdom
/**
 * A bench set runs 20-60 minutes in one tab and Clerk's session tokens live about a minute. Every request reads the
 * token when it is sent (never once at the start); a 401 is retried ONCE with a token Clerk is made to mint anew; a
 * getter that throws is asked again with the cache skipped before the answer is "no token".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = (fetchMock: ReturnType<typeof vi.fn>, n: number): string | undefined =>
  ((fetchMock.mock.calls[n]?.[1] as RequestInit).headers as Record<string, string>).Authorization;

const emptyStream = () =>
  new Response(new ReadableStream<Uint8Array>({ start: (c) => c.close() }), { status: 200 });

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a long run's tokens", { timeout: 30_000 }, () => {
  it("each turn's request carries the token Clerk holds when it is sent", async () => {
    const { registerClerkTokenGetter } = await import("../api");
    const { runMoe } = await import("../moe-run");
    let current = "tok-turn-1";
    registerClerkTokenGetter(async () => current);
    const fetchMock = vi.fn(async () => emptyStream());
    vi.stubGlobal("fetch", fetchMock);

    const stopOne = runMoe({ workspaceId: "ws", prompt: "one", apiBase: "http://x" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1), { timeout: 15_000 });
    stopOne();
    current = "tok-turn-2"; // 40 minutes later
    const stopTwo = runMoe({ workspaceId: "ws", prompt: "two", apiBase: "http://x" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 15_000 });
    stopTwo();

    expect(auth(fetchMock, 0)).toBe("Bearer tok-turn-1");
    expect(auth(fetchMock, 1)).toBe("Bearer tok-turn-2");
  });

  it("a turn refused with 401 is sent once more with a freshly minted token", async () => {
    const { registerClerkTokenGetter } = await import("../api");
    const { runMoe } = await import("../moe-run");
    const getter = vi.fn(async (o?: { skipCache?: boolean }) =>
      o?.skipCache ? "tok-new" : "tok-stale"
    );
    registerClerkTokenGetter(getter);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "invalid_token" }), { status: 401 })
      )
      .mockResolvedValueOnce(emptyStream());
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();

    const stop = runMoe({ workspaceId: "ws", prompt: "late turn", apiBase: "http://x", onError });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 15_000 });
    stop();

    expect(auth(fetchMock, 0)).toBe("Bearer tok-stale");
    expect(auth(fetchMock, 1)).toBe("Bearer tok-new");
    expect(onError).not.toHaveBeenCalledWith("signed_out");
  });

  it("a second 401 is final: the turn fails as signed out, after one retry only", async () => {
    const { registerClerkTokenGetter } = await import("../api");
    const { runMoe } = await import("../moe-run");
    registerClerkTokenGetter(async (o) => (o?.skipCache ? "tok-new" : "tok-stale"));
    const fetchMock = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();

    runMoe({ workspaceId: "ws", prompt: "x", apiBase: "http://x", onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("signed_out"), { timeout: 15_000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("apiFetch retries a 401 once with a fresh token (and not with the same one)", async () => {
    const { registerClerkTokenGetter, apiFetch } = await import("../api");
    registerClerkTokenGetter(async (o) => (o?.skipCache ? "tok-new" : "tok-stale"));
    const ok = { ok: true, status: 200, json: async () => ({ fine: true }) };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ error: "invalid_token" }),
      })
      .mockResolvedValueOnce(ok);
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("/admin/moe/bench/runs")).resolves.toEqual({ fine: true });
    expect(auth(fetchMock, 0)).toBe("Bearer tok-stale");
    expect(auth(fetchMock, 1)).toBe("Bearer tok-new");

    // Clerk has nothing newer to give: no pointless second request.
    registerClerkTokenGetter(async () => "same");
    const refused = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: "invalid_token" }),
    }));
    vi.stubGlobal("fetch", refused);
    await expect(apiFetch("/x")).rejects.toThrow();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it("a getter that throws is asked again with the cache skipped before the user reads as signed out", async () => {
    const { registerClerkTokenGetter, getActiveClerkToken } = await import("../api");
    const getter = vi
      .fn<(o?: { skipCache?: boolean }) => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("refresh failed in a background tab"))
      .mockResolvedValueOnce("tok-recovered");
    registerClerkTokenGetter(getter);
    await expect(getActiveClerkToken()).resolves.toBe("tok-recovered");
    expect(getter).toHaveBeenLastCalledWith({ skipCache: true });
  });
});
