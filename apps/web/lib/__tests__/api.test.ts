// @vitest-environment jsdom

/**
 * apiFetch error contract.
 *
 * The landing edit-gate (copy-context.tsx) now branches on `err.status`
 * to tell a 403 (authenticated but not a platform admin → honest "not
 * an admin" copy) from a 5xx / network failure (transient → "refresh to
 * retry"). That only works if `apiFetch` attaches the HTTP status to the
 * Error it throws. This pins that contract so a future refactor of the
 * error path can't silently drop `.status` and regress the gate back to
 * the opaque "Admin check failed (API error)" message for every denial.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  apiDownloadDocument,
  ApiUnreachableError,
  forgetDocumentDownloads,
  LATE_CLERK_WAIT,
} from "../api";

afterEach(() => {
  forgetDocumentDownloads();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("apiFetch — thrown error carries HTTP status", () => {
  it("attaches status=403 and uses the stable error key as the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ error: "admin_required" }, 403))
    );
    await expect(apiFetch("/admin/me")).rejects.toMatchObject({
      message: "admin_required",
      status: 403,
    });
  });

  it("attaches status=500 and falls back to an HTTP message when no error field", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({}, 500)));
    await expect(apiFetch("/admin/me")).rejects.toMatchObject({
      message: "HTTP 500",
      status: 500,
    });
  });

  it("attaches status=401 for an unauthenticated call", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ error: "unauthorized" }, 401)));
    // Clerk never arrives in this file: don't sit out the token-less-401 wait (api-clerk-readiness.test.ts covers it).
    const saved = LATE_CLERK_WAIT.ms;
    LATE_CLERK_WAIT.ms = 0;
    try {
      await expect(apiFetch("/admin/me")).rejects.toMatchObject({
        message: "unauthorized",
        status: 401,
      });
    } finally {
      LATE_CLERK_WAIT.ms = saved;
    }
  });

  it("does not throw on a 2xx — returns the parsed body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ isAdmin: true, userId: "u1" }, 200))
    );
    await expect(apiFetch<{ isAdmin: boolean }>("/admin/me")).resolves.toEqual({
      isAdmin: true,
      userId: "u1",
    });
  });

  it("does not log when the error field is an object", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(
            { error: { formErrors: [], fieldErrors: { name: ["Workspace name is required"] } } },
            400
          )
        )
    );
    await expect(apiFetch("/workspaces", { method: "POST", token: "t" })).rejects.toMatchObject({
      message: "HTTP 400",
      status: 400,
    });
    expect(error.mock.calls.some((c) => String(c[0]).includes("non-string error field"))).toBe(
      false
    );
  });

  it("keeps a string error and does not log a non-string field", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: "invalid_request",
            details: { formErrors: [], fieldErrors: { name: ["Workspace name is required"] } },
          },
          400
        )
      )
    );
    await expect(apiFetch("/workspaces", { method: "POST", token: "t" })).rejects.toMatchObject({
      message: "invalid_request: name — Workspace name is required",
      status: 400,
    });
    expect(error.mock.calls.some((c) => String(c[0]).includes("non-string error field"))).toBe(
      false
    );
  });
});

/**
 * apiDownloadDocument — transient empty/5xx retry.
 *
 * The content endpoint can momentarily return a 200 with a 0-byte body
 * (or a retryable 502) for a just-uploaded object whose bytes aren't
 * readable yet; pdf.js then dead-ends with "The PDF file is empty".
 * These pin the client-side safety net: an empty body or a 5xx is
 * re-fetched, while a 4xx surfaces immediately and a clean first read
 * costs no retry. Fake timers drive the backoff so the suite doesn't
 * sleep.
 */
describe("apiFetch — the API could not be reached (S4 D21)", () => {
  it("replaces the browser's raw 'Failed to fetch' with a plain message and does not retry", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    const err = await apiFetch("/workspaces", { method: "POST", body: "{}", token: "t" }).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(ApiUnreachableError);
    expect((err as Error).message).toBe(
      "Couldn't reach Simplesurface. Check your connection and try again."
    );
    // A POST may have landed before the connection died — never repeat it.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lets a deliberate abort through untouched", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    await expect(apiFetch("/workspaces", { token: "t" })).rejects.toBe(abort);
  });
});

describe("apiDownloadDocument — transient empty/5xx retry", () => {
  it("returns bytes on the first read without retrying", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", fetchMock);

    const buf = await apiDownloadDocument("ws", "doc", "tok");

    expect(new Uint8Array(buf)).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a transient empty 200 then returns the bytes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(new ArrayBuffer(0))) // transient empty
      .mockResolvedValueOnce(new Response(new Uint8Array([4, 5, 6])));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();

    const p = apiDownloadDocument("ws", "doc", "tok");
    await vi.advanceTimersByTimeAsync(1000);
    const buf = await p;

    expect(new Uint8Array(buf)).toEqual(new Uint8Array([4, 5, 6]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a transient 502 then returns the bytes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "document_content_unavailable" }, 502))
      .mockResolvedValueOnce(new Response(new Uint8Array([7, 8])));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();

    const p = apiDownloadDocument("ws", "doc", "tok");
    await vi.advanceTimersByTimeAsync(1000);
    const buf = await p;

    expect(new Uint8Array(buf)).toEqual(new Uint8Array([7, 8]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 4xx — surfaces the error immediately", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: "document_not_found" }, 404));
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiDownloadDocument("ws", "doc", "tok")).rejects.toThrow("document_not_found");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 501 (or 400/403/404): one request, and the refusal is remembered for a remount (walk H9)", async () => {
    for (const status of [501, 400, 403, 404]) {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(jsonResponse({ error: "document_download_requires_gcs" }, status));
      vi.stubGlobal("fetch", fetchMock);
      const doc = `doc-${status}`;
      await expect(apiDownloadDocument("ws", doc, "tok")).rejects.toMatchObject({ status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // A second viewer mount for the same document within the window doesn't ask again.
      await expect(apiDownloadDocument("ws", doc, "tok")).rejects.toMatchObject({ status });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("two viewers asking for the same document at once share one request (walk H9)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", fetchMock);
    const [a, b] = await Promise.all([
      apiDownloadDocument("ws", "shared", "tok"),
      apiDownloadDocument("ws", "shared", "tok"),
    ]);
    expect(a.byteLength).toBe(3);
    expect(b.byteLength).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
