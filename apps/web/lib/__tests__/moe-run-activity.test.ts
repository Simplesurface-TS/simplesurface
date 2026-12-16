/**
 * Phase 0b — verify `runMoe` routes the new `activity` SSE frame to
 * `onActivity` with normalized fields, WITHOUT disturbing the existing
 * `tool_call:*` → onToolCall path (the activity trace is additive).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function sseResponse(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const f of frames) controller.enqueue(enc.encode(`data: ${f}\n\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

describe("runMoe — activity SSE routing (Phase 0b)", () => {
  it("routes activity frames to onActivity and tool_call frames to onToolCall", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }),
        JSON.stringify({
          type: "activity",
          phase: "run",
          round: 1,
          action: "reflect",
          label: "Analyzing the request",
          elapsedMs: 5,
          sourcesSoFar: 0,
        }),
        JSON.stringify({
          type: "activity",
          phase: "run",
          round: 1,
          action: "search",
          label: "Searching the web (2 queries)",
          elapsedMs: 42,
          sourcesSoFar: 0,
        }),
        JSON.stringify({
          type: "tool_call:completed",
          tool_use_id: "tu-1",
          name: "web_search",
          output: { sources: [] },
        }),
        JSON.stringify({
          type: "activity",
          phase: "run",
          round: 2,
          action: "complete",
          label: "Done",
          elapsedMs: 900,
          sourcesSoFar: 2,
        }),
        JSON.stringify({ type: "run:completed", runId: "run-1", stopReason: "end_turn" }),
      ])
    );

    const onActivity = vi.fn();
    const onToolCall = vi.fn();

    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "size the EV market",
      apiBase: "http://localhost:8080",
      onActivity,
      onToolCall,
    });

    await vi.waitFor(() => expect(onActivity).toHaveBeenCalledTimes(3));

    // Additive: the tool_call frame still reached onToolCall.
    expect(onToolCall).toHaveBeenCalledTimes(1);
    expect(onToolCall.mock.calls[0][0]).toMatchObject({ name: "web_search", tool_use_id: "tu-1" });

    // Activity frames arrived in order with normalized fields.
    const actions = onActivity.mock.calls.map((c) => c[0].action);
    expect(actions).toEqual(["reflect", "search", "complete"]);
    expect(onActivity.mock.calls[1][0]).toMatchObject({
      round: 1,
      action: "search",
      label: "Searching the web (2 queries)",
      elapsedMs: 42,
      sourcesSoFar: 0,
    });
    expect(onActivity.mock.calls[2][0]).toMatchObject({ action: "complete", sourcesSoFar: 2 });
  });

  it("defaults malformed activity fields rather than throwing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-2" }),
        // Missing numbers + action; the dispatcher should coerce safely.
        JSON.stringify({ type: "activity", label: "weird" }),
        JSON.stringify({ type: "run:completed", runId: "run-2", stopReason: "end_turn" }),
      ])
    );

    const onActivity = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onActivity,
    });

    await vi.waitFor(() => expect(onActivity).toHaveBeenCalledTimes(1));
    expect(onActivity.mock.calls[0][0]).toMatchObject({
      phase: "run",
      round: 0,
      action: "reflect",
      label: "weird",
      elapsedMs: 0,
      sourcesSoFar: 0,
    });
  });

  it("keeps the step fields (stepId, kind, count) and defaults malformed ones", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-3" }),
        JSON.stringify({
          type: "activity",
          round: 1,
          action: "search",
          label: "Searching German capsule sales 2024; reading statista.com",
          stepId: "r1",
          kind: "round",
        }),
        JSON.stringify({
          type: "activity",
          round: 1,
          action: "search",
          label: "12 results",
          stepId: "s1",
          kind: "search",
          count: 12,
        }),
        JSON.stringify({ type: "activity", label: "odd", stepId: 4, kind: "thinking", count: -1 }),
        JSON.stringify({ type: "run:completed", runId: "run-3", stopReason: "end_turn" }),
      ])
    );
    const onActivity = vi.fn();
    runMoe({ workspaceId: "ws-1", token: "tok", prompt: "x", apiBase: "http://x", onActivity });
    await vi.waitFor(() => expect(onActivity).toHaveBeenCalledTimes(3));
    expect(onActivity.mock.calls[0][0]).toMatchObject({ stepId: "r1", kind: "round" });
    expect(onActivity.mock.calls[1][0]).toMatchObject({ stepId: "s1", kind: "search", count: 12 });
    // A malformed step id or kind: the strip numbers the step and treats it as a note.
    const odd = onActivity.mock.calls[2][0];
    expect(odd.stepId).toBe("");
    expect(odd.kind).toBe("note");
    expect(odd.count).toBeUndefined();
  });

  it("routes activity:phrased and run:summary; skips ones without the needed fields", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-4" }),
        JSON.stringify({
          type: "activity:phrased",
          runId: "run-4",
          stepId: "r1",
          text: " Comparing shares ",
        }),
        JSON.stringify({ type: "activity:phrased", runId: "run-4", stepId: "r2", text: "" }),
        JSON.stringify({
          type: "run:summary",
          runId: "run-4",
          elapsedMs: 37000,
          searches: 10,
          reads: 4,
          sources: 18,
          claims: 12,
          priceUsd: 0.13,
          charged: false,
          steps: [
            { kind: "search", text: "Searched German capsule sales" },
            { kind: "bogus", text: "dropped" },
          ],
        }),
        JSON.stringify({ type: "run:summary", runId: "run-4" }),
        JSON.stringify({ type: "run:completed", runId: "run-4", stopReason: "end_turn" }),
      ])
    );
    const onActivityPhrased = vi.fn();
    const onRunSummary = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://x",
      onActivityPhrased,
      onRunSummary,
      onRunCompleted,
    });
    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onActivityPhrased).toHaveBeenCalledTimes(1);
    expect(onActivityPhrased).toHaveBeenCalledWith({
      type: "activity:phrased",
      runId: "run-4",
      stepId: "r1",
      text: "Comparing shares",
    });
    expect(onRunSummary).toHaveBeenCalledTimes(1);
    expect(onRunSummary.mock.calls[0][0]).toEqual({
      elapsedMs: 37000,
      searches: 10,
      reads: 4,
      sources: 18,
      claims: 12,
      priceUsd: 0.13,
      charged: false,
      steps: [{ kind: "search", text: "Searched German capsule sales" }],
    });
  });

  it("ignores frames the server no longer sends (they reach no handler and break nothing)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-5" }),
        JSON.stringify({ type: "tool_call:started", tool_use_id: "t", name: "web_search" }),
        JSON.stringify({ type: "text_delta", content: "preview" }),
        JSON.stringify({ type: "run:retry", attempt: 1, reason: "busy" }),
        JSON.stringify({ type: "text", content: "Answer." }),
        JSON.stringify({ type: "run:completed", runId: "run-5", stopReason: "end_turn" }),
      ])
    );
    const onText = vi.fn();
    const onToolCall = vi.fn();
    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://x",
      onText,
      onToolCall,
      onRunCompleted,
    });
    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["Answer."]);
    expect(onToolCall).not.toHaveBeenCalled();
  });
});
