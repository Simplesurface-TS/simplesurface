/**
 * Sprint 2 / Item E — verify `runMoe` routes the `spend:settled` SSE frame to
 * `onSpendSettled`, coercing the payload defensively (balanceAfter may be null).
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

describe("runMoe — spend:settled routing (Item E)", () => {
  it("routes the settled spend to onSpendSettled", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }),
        JSON.stringify({
          type: "spend:settled",
          runId: "run-1",
          spentCredits: 3,
          balanceAfter: 97,
          balanceUsd: 9.66,
        }),
        JSON.stringify({ type: "run:completed", runId: "run-1", stopReason: "end_turn" }),
      ])
    );

    const onSpendSettled = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "size the EV market",
      apiBase: "http://localhost:8080",
      onSpendSettled,
    });

    await vi.waitFor(() => expect(onSpendSettled).toHaveBeenCalledTimes(1));
    expect(onSpendSettled.mock.calls[0][0]).toEqual({
      type: "spend:settled",
      runId: "run-1",
      spentCredits: 3,
      balanceAfter: 97,
      // The balance as the chip shows it, in the frame (walk 11 Nov): the chip moves with the charge.
      balanceUsd: 9.66,
    });
  });

  it("coerces a missing/non-numeric balanceAfter to null", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-2" }),
        JSON.stringify({ type: "spend:settled", runId: "run-2", spentCredits: 1 }),
        JSON.stringify({ type: "run:completed", runId: "run-2", stopReason: "end_turn" }),
      ])
    );

    const onSpendSettled = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onSpendSettled,
    });

    await vi.waitFor(() => expect(onSpendSettled).toHaveBeenCalledTimes(1));
    expect(onSpendSettled.mock.calls[0][0]).toEqual({
      type: "spend:settled",
      runId: "run-2",
      spentCredits: 1,
      balanceAfter: null,
      balanceUsd: null,
    });
  });
});
