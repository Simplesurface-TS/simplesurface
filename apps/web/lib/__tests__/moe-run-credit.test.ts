/**
 * Run-lifecycle hardening (PR-2) — verify `runMoe` routes the two credit
 * lifecycle frames to their handlers with defensive coercion, WITHOUT
 * disturbing the existing text/completed paths.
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

describe("runMoe — credit lifecycle SSE routing (PR-2)", () => {
  it("routes credit:warning to its handler", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }),
        JSON.stringify({
          type: "credit:warning",
          runId: "run-1",
          balanceCredits: 4,
          reason: "low_balance",
        }),
        JSON.stringify({ type: "run:completed", runId: "run-1", stopReason: "end_turn" }),
      ])
    );

    const onCreditWarning = vi.fn();

    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "research everything",
      apiBase: "http://localhost:8080",
      onCreditWarning,
    });

    await vi.waitFor(() => expect(onCreditWarning).toHaveBeenCalledTimes(1));
    expect(onCreditWarning.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      balanceCredits: 4,
      reason: "low_balance",
    });
  });

  it("coerces malformed credit fields to 0 rather than throwing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-2" }),
        // Missing numeric fields — the dispatcher should coerce safely.
        JSON.stringify({ type: "credit:warning", runId: "run-2" }),
        JSON.stringify({ type: "run:completed", runId: "run-2", stopReason: "end_turn" }),
      ])
    );

    const onCreditWarning = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onCreditWarning,
    });

    await vi.waitFor(() => expect(onCreditWarning).toHaveBeenCalledTimes(1));
    expect(onCreditWarning.mock.calls[0][0]).toMatchObject({ runId: "run-2", balanceCredits: 0 });
  });

  it("callers that don't wire the handlers are unaffected (no throw)", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-3" }),
        JSON.stringify({
          type: "credit:warning",
          runId: "run-3",
          balanceCredits: 2,
          reason: "low_balance",
        }),
        JSON.stringify({ type: "run:completed", runId: "run-3", stopReason: "end_turn" }),
      ])
    );

    const onRunCompleted = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
  });
});
