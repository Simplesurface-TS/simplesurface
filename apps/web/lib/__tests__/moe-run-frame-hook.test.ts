/**
 * Issue #3 — `onFrame` fires for EVERY dispatched frame, with the raw parsed
 * event, BEFORE that frame's type-specific handler. This is what lets a
 * cold-resume caller learn the resumed stream's round identity
 * (`event.roundId`, tagged by the server on every frame — see
 * orchestrator.ts's `send` wrapper) at the earliest possible moment: the
 * first frame, regardless of its type.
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

describe("runMoe — onFrame (Issue #3)", () => {
  it("fires for every frame, carrying the raw event including roundId", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1", roundId: "round-a" }),
        JSON.stringify({ type: "text", content: "hi", roundId: "round-a" }),
        JSON.stringify({ type: "run:completed", runId: "run-1", roundId: "round-a" }),
      ])
    );

    const onFrame = vi.fn();
    const onRunCompleted = vi.fn();

    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onFrame,
      onRunCompleted,
    });

    await vi.waitFor(() => expect(onRunCompleted).toHaveBeenCalledTimes(1));
    expect(onFrame).toHaveBeenCalledTimes(3);
    expect(onFrame.mock.calls.map((c) => c[0].type)).toEqual([
      "run:started",
      "text",
      "run:completed",
    ]);
    expect(onFrame.mock.calls.every((c) => c[0].roundId === "round-a")).toBe(true);
  });

  it("fires BEFORE the frame's own type-specific handler, so a caller can act on roundId first", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }),
        JSON.stringify({ type: "text", content: "hi", roundId: "round-b" }),
        JSON.stringify({ type: "run:completed", runId: "run-1" }),
      ])
    );

    const order: string[] = [];
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onFrame: (event) => order.push(`onFrame:${event.type}`),
      onText: () => order.push("onText"),
      onRunCompleted: () => order.push("onRunCompleted"),
    });

    await vi.waitFor(() => expect(order).toContain("onRunCompleted"));
    const deltaIdx = order.indexOf("onText");
    const frameIdx = order.indexOf("onFrame:text");
    expect(frameIdx).toBeGreaterThanOrEqual(0);
    expect(deltaIdx).toBeGreaterThan(frameIdx);
  });

  it("an old/untagged frame (no roundId) still dispatches onFrame with the field simply absent", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }), // no roundId — pre-#3 shape
        JSON.stringify({ type: "run:completed", runId: "run-1" }),
      ])
    );

    const onFrame = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "x",
      apiBase: "http://localhost:8080",
      onFrame,
      onRunCompleted: () => {},
    });

    await vi.waitFor(() => expect(onFrame).toHaveBeenCalledTimes(2));
    expect(onFrame.mock.calls[0][0].roundId).toBeUndefined();
  });
});
