/**
 * Point 67 — a run stopped before its request goes out is not swallowed: `onNotStarted` fires so the chat can leave
 * its streaming state. A stop after the request went out stays silent, as before. The token comes from lib/api's
 * reader, and a 401 reaches the chat as the signed-out marker.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const tokenMock = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return { ...actual, getActiveClerkToken: tokenMock };
});

import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
  tokenMock.mockReset();
});

describe("runMoe — stopped before it started", () => {
  it("calls onNotStarted, not onError, and never sends the request", async () => {
    let releaseToken: (t: string | null) => void = () => {};
    tokenMock.mockImplementation(() => new Promise((r) => (releaseToken = r)));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const onNotStarted = vi.fn();
    const onError = vi.fn();

    const stop = runMoe({
      workspaceId: "ws-1",
      prompt: "Size it",
      apiBase: "http://localhost:8080",
      onNotStarted,
      onError,
    });
    stop();
    releaseToken("tok");

    await vi.waitFor(() => expect(onNotStarted).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stays silent when stopped after the request went out", async () => {
    tokenMock.mockResolvedValue("tok");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        })
    );
    const onNotStarted = vi.fn();
    const onError = vi.fn();

    const stop = runMoe({
      workspaceId: "ws-1",
      prompt: "Size it",
      apiBase: "http://localhost:8080",
      onNotStarted,
      onError,
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    stop();
    await new Promise((r) => setTimeout(r, 5));

    expect(onNotStarted).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("runMoe — the sign-in token", () => {
  it("reads the token through lib/api's getActiveClerkToken", async () => {
    tokenMock.mockResolvedValue("tok-from-bridge");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(new ReadableStream<Uint8Array>({ start: (c) => c.close() }), { status: 200 })
      );
    const stop = runMoe({ workspaceId: "ws-1", prompt: "Size it", apiBase: "http://x" });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    stop();
    const init = fetchSpy.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-from-bridge");
  });

  it("a 401 reaches onError as the signed-out marker", async () => {
    tokenMock.mockResolvedValue(null);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
    );
    const onError = vi.fn();
    runMoe({ workspaceId: "ws-1", prompt: "Size it", apiBase: "http://x", onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("signed_out"));
  });
});

describe("runMoe — the bench's tier", () => {
  const sentBody = async (tier?: "casual" | "serious") => {
    tokenMock.mockResolvedValue("tok");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(new ReadableStream<Uint8Array>({ start: (c) => c.close() }), { status: 200 })
      );
    runMoe({
      workspaceId: "ws-1",
      prompt: "Size it",
      apiBase: "http://localhost:8080",
      ...(tier ? { tier } : {}),
      onError: vi.fn(),
      onInterrupted: vi.fn(),
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    return JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
  };

  it("sends `tier` only when one is set, so every other turn keeps its wire shape", async () => {
    expect(await sentBody("serious")).toMatchObject({ prompt: "Size it", tier: "serious" });
    vi.restoreAllMocks();
    expect(await sentBody()).not.toHaveProperty("tier");
  });
});
