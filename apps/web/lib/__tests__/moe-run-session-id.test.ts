/**
 * Sprint 8 — verify that `runMoe` threads the `sessionId` option
 * into the POST body. This is the contract the moe-prompt
 * multi-turn flow depends on: when `currentRunId` is set, the
 * next send carries that runId as `sessionId` so the backend
 * treats the run as a continuation.
 *
 * We don't exercise the full stream parser here (moe-run.test.ts
 * covers that); just the request-construction step.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runMoe — sessionId threading (Sprint 8)", () => {
  it("includes sessionId in the POST body when provided", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      // Return a stream that immediately ends so runMoe's async
      // impl resolves without the caller having to assert events.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    });

    const stop = runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "follow up on that",
      sessionId: "run-xyz",
      apiBase: "http://localhost:8080",
    });

    // Poll for the fetch to have fired — runMoe is fire-and-forget.
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());

    stop();

    const call = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(call[0]).toBe("http://localhost:8080/workspaces/ws-1/moe/run");
    const body = JSON.parse((call[1].body as string) ?? "{}");
    expect(body.sessionId).toBe("run-xyz");
    expect(body.prompt).toBe("follow up on that");
  });

  it("omits sessionId from the body when not provided (undefined serialises out)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(new ReadableStream<Uint8Array>({ start: (c) => c.close() }), {
        status: 200,
      });
    });
    const stop = runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "fresh start",
      apiBase: "http://localhost:8080",
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    stop();
    const call = fetchSpy.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse((call[1].body as string) ?? "{}");
    expect(body.sessionId).toBeUndefined();
  });
});
