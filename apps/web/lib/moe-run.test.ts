/**
 * Tests for the Moe SSE parser.
 *
 * We feed fabricated server-sent events into a harness that
 * mirrors what `runMoe` does internally and assert the right
 * callbacks fire with the right payloads. This gives us a
 * safety net when we migrate from the hand-rolled parser to
 * Vercel AI SDK v5.
 *
 * The `runMoeImpl` function isn't exported, so we re-implement
 * the dispatch contract here. If we ever refactor moe-run.ts,
 * this file must be updated in lockstep — the reward is the
 * ability to unit test without spinning up a fetch mock.
 */

import { describe, expect, it, vi } from "vitest";
import type { MoeRunEvents } from "./moe-run";
import { parseBlockVerification } from "./moe-run";

// Copy of the private `dispatch` function inside moe-run.ts.
// If this diverges from the source, the tests are meaningless —
// we keep them lock-stepped because the SSE event-type wire
// format is our contract with the backend.
function dispatch(event: Record<string, unknown>, opts: MoeRunEvents) {
  const type = event.type as string | undefined;
  switch (type) {
    case "run:started":
      opts.onRunStarted?.(String(event.runId ?? ""));
      return;
    case "run:completed":
      opts.onRunCompleted?.({
        runId: String(event.runId ?? ""),
        stopReason: (event.stopReason as string | null | undefined) ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        sources: ((event.sources as any[] | undefined) ?? []) as never,
        // Sprint 12.6 (D2.4): fallbackUsed flag added to onRunCompleted
        // payload to drive the "via fallback" badge in Moe's header.
        fallbackUsed: Boolean(event.fallbackUsed ?? event.fallback_used ?? false),
      });
      return;
    case "run:errored":
      opts.onError?.(String(event.error ?? "unknown error"));
      return;
    case "text":
      opts.onText?.(String(event.content ?? ""));
      return;
    case "tool_call:completed":
      opts.onToolCall?.({
        name: String(event.name ?? ""),
        tool_use_id: String(event.tool_use_id ?? ""),
        input: event.input,
        output: event.output,
        latency_ms: typeof event.latency_ms === "number" ? event.latency_ms : undefined,
      });
      return;
  }
}

describe("dispatch", () => {
  it("routes run:started to onRunStarted with the run id", () => {
    const onRunStarted = vi.fn();
    dispatch({ type: "run:started", runId: "abc-123" }, { onRunStarted });
    expect(onRunStarted).toHaveBeenCalledWith("abc-123");
  });

  it("routes text events to onText", () => {
    const onText = vi.fn();
    dispatch({ type: "text", content: "hello " }, { onText });
    dispatch({ type: "text", content: "world" }, { onText });
    expect(onText).toHaveBeenNthCalledWith(1, "hello ");
    expect(onText).toHaveBeenNthCalledWith(2, "world");
  });

  it("routes tool_call:completed with output + latency", () => {
    const onToolCall = vi.fn();
    dispatch(
      {
        type: "tool_call:completed",
        name: "web_search",
        tool_use_id: "tu_1",
        output: { sources: [] },
        latency_ms: 1234,
      },
      { onToolCall }
    );
    expect(onToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "web_search",
        latency_ms: 1234,
      })
    );
  });

  it("routes run:completed with sources array defaulting to []", () => {
    const onRunCompleted = vi.fn();
    dispatch({ type: "run:completed", runId: "r1", stopReason: "end_turn" }, { onRunCompleted });
    expect(onRunCompleted).toHaveBeenCalledWith({
      runId: "r1",
      stopReason: "end_turn",
      sources: [],
      // Sprint 12.6 (D2.4): fallbackUsed flag defaults to false
      // when the event omits it (older runs / mocks).
      fallbackUsed: false,
    });
  });

  it("routes run:errored to onError", () => {
    const onError = vi.fn();
    dispatch({ type: "run:errored", error: "overloaded" }, { onError });
    expect(onError).toHaveBeenCalledWith("overloaded");
  });

  it("ignores unknown event types", () => {
    const onText = vi.fn();
    const onToolCall = vi.fn();
    const onError = vi.fn();
    dispatch({ type: "something_new" }, { onText, onToolCall, onError });
    expect(onText).not.toHaveBeenCalled();
    expect(onToolCall).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("skill events do nothing when no handler is wired (backward-compat)", () => {
    // Existing chat consumers that don't handle skill events must
    // not break when the orchestrator emits them.
    const onText = vi.fn();
    expect(() =>
      dispatch({ type: "skill:started", skillRunId: "abc", skillName: "research" }, { onText })
    ).not.toThrow();
    expect(onText).not.toHaveBeenCalled();
  });
});

// ── Sprint 36 hardening — 422 multimodal_not_supported surfacing ───
//
// The orchestrator returns 422 with `{ error: "multimodal_not_supported" }`
// when image attachments are sent against a non-vision model
// configuration. The web side surfaces this via the existing 4xx
// fall-through in `runMoe`'s fetch handler — onError fires with the
// error string from the JSON body. moe-prompt.tsx then renders
// that as an `isError: true` chat row (the existing toast pattern
// for unrecoverable errors).

describe("runMoe — HTTP 4xx surfacing (Sprint 36 hardening)", () => {
  it("calls onError with the server-supplied error code on 422 multimodal_not_supported", async () => {
    const { runMoe } = await import("./moe-run");
    const onError = vi.fn();

    // Mock the global fetch so the runMoe driver hits a 422 with
    // the structured error body shape the orchestrator emits.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "multimodal_not_supported",
            message:
              "Image attachments require a vision-capable model, but the workspace's current model configuration is text-only.",
            modelId: "non-vision-fake",
          }),
          { status: 422, headers: { "Content-Type": "application/json" } }
        )
    ) as typeof fetch;

    try {
      runMoe({
        workspaceId: "ws-1",
        prompt: "What's in this picture?",
        attachments: [{ mediaType: "image/png", dataBase64: "fake" }],
        token: "test-token",
        onError,
      });

      // runMoe is fire-and-forget; let the microtask queue drain so
      // the fetch promise rejects + onError fires before we assert.
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(onError).toHaveBeenCalledTimes(1);
      // The 4xx handler in moe-run.ts pulls `j.error` from the JSON
      // body when present, so analysts / ops see the specific
      // structured code rather than the generic "422 Unprocessable
      // Entity" status text.
      expect(onError).toHaveBeenCalledWith("multimodal_not_supported");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("falls back to the status text when the 4xx body is not JSON", async () => {
    // Forward-compat / robustness — a non-JSON 4xx body (a proxy
    // returning a plain text error, say) still surfaces a humane
    // string via onError.
    const { runMoe } = await import("./moe-run");
    const onError = vi.fn();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async () =>
        new Response("plain text body", {
          status: 422,
          statusText: "Unprocessable Entity",
        })
    ) as typeof fetch;

    try {
      runMoe({
        workspaceId: "ws-1",
        prompt: "irrelevant",
        token: "test-token",
        onError,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith("422 Unprocessable Entity");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("parseBlockVerification (Phase 8 / Inc 8.1)", () => {
  it("parses a well-formed verification payload", () => {
    expect(
      parseBlockVerification({
        confidence: "med",
        verifiedSourceCount: 7,
        itemsGrounded: 5,
        itemsTotal: 8,
      })
    ).toEqual({ confidence: "med", verifiedSourceCount: 7, itemsGrounded: 5, itemsTotal: 8 });
  });

  it("returns undefined for absent / non-object input (badge suppressed)", () => {
    expect(parseBlockVerification(undefined)).toBeUndefined();
    expect(parseBlockVerification(null)).toBeUndefined();
    expect(parseBlockVerification(42)).toBeUndefined();
    expect(parseBlockVerification("nope")).toBeUndefined();
  });

  it("returns undefined when the confidence tier is unknown/missing (never fabricates a tier)", () => {
    expect(parseBlockVerification({ verifiedSourceCount: 1 })).toBeUndefined();
    expect(
      parseBlockVerification({ confidence: "very-sure", verifiedSourceCount: 1 })
    ).toBeUndefined();
  });

  it("coerces malformed/negative counts to non-negative integers", () => {
    expect(
      parseBlockVerification({
        confidence: "low",
        verifiedSourceCount: "x",
        itemsGrounded: -3,
        itemsTotal: 4.9,
      })
    ).toEqual({ confidence: "low", verifiedSourceCount: 0, itemsGrounded: 0, itemsTotal: 4 });
  });

  it("clamps itemsGrounded to itemsTotal (density can never read e.g. '5/2')", () => {
    expect(
      parseBlockVerification({
        confidence: "med",
        verifiedSourceCount: 3,
        itemsGrounded: 5,
        itemsTotal: 2,
      })
    ).toEqual({ confidence: "med", verifiedSourceCount: 3, itemsGrounded: 2, itemsTotal: 2 });
  });
});
