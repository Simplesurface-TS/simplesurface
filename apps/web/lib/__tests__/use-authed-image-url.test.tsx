// @vitest-environment jsdom

/**
 * Sprint 39E (B2) — useAuthedImageUrl hook.
 *
 * The proxy `GET /api/images/:id` requires Bearer auth, which a
 * native `<img src>` cannot carry. The hook fetches the bytes via
 * an Authorization header and hands `<img>` a `blob:` URL.
 *
 * Coverage:
 *   - Pass-through for non-proxy URLs (signed GCS URLs render
 *     directly).
 *   - Authed-fetch path produces a blob: URL on success.
 *   - Cleanup revokes the blob URL on unmount.
 *   - Error path surfaces an error so the consumer can show its
 *     fallback.
 *   - Null source returns `{url: null}` without firing a fetch.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

import { registerClerkTokenGetter } from "../api";
import { useAuthedImageUrl } from "../use-authed-image-url";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  // Registered token getter so apiFetch resolves a token.
  registerClerkTokenGetter(async () => "stub-bearer-token");

  // jsdom doesn't ship URL.createObjectURL / revokeObjectURL.
  let counter = 0;
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => `blob:test/${++counter}`,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useAuthedImageUrl", () => {
  it("returns null url when srcUrl is null without firing a fetch", async () => {
    const { result } = renderHook(() => useAuthedImageUrl(null));
    expect(result.current.url).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes through URLs that don't need auth (signed GCS URLs)", () => {
    const signed =
      "https://storage.googleapis.com/bucket/path?X-Goog-Signature=stuff&X-Goog-Expires=3600";
    const { result } = renderHook(() => useAuthedImageUrl(signed));
    expect(result.current.url).toBe(signed);
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches authed proxy URLs with a Bearer header and returns a blob: URL", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      blob: async () => new Blob(["hello"], { type: "image/png" }),
    });
    const proxy = "http://localhost:8080/api/images/abc";
    const { result } = renderHook(() => useAuthedImageUrl(proxy));
    expect(result.current.loading).toBe(true);
    expect(result.current.url).toBeNull();

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.url).toMatch(/^blob:test\//);
    expect(result.current.error).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callArgs = fetchMock.mock.calls[0]!;
    expect(callArgs[0]).toBe(proxy);
    const headers = (callArgs[1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer stub-bearer-token");
  });

  it("surfaces an error when the fetch returns non-2xx", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      blob: async () => new Blob([]),
    });
    const proxy = "http://localhost:8080/api/images/abc";
    const { result } = renderHook(() => useAuthedImageUrl(proxy));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).not.toBeNull();
    expect(result.current.url).toBeNull();
  });

  it("revokes the blob URL on unmount", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      blob: async () => new Blob(["hello"], { type: "image/png" }),
    });
    const proxy = "http://localhost:8080/api/images/abc";
    const { result, unmount } = renderHook(() => useAuthedImageUrl(proxy));

    await waitFor(() => {
      expect(result.current.url).toMatch(/^blob:test\//);
    });

    const revokeSpy = URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>;
    revokeSpy.mockClear();
    unmount();
    expect(revokeSpy).toHaveBeenCalled();
  });
});
