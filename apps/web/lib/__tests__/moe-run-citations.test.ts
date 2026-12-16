/**
 * Phase 1c — verify `runMoe` routes the `citations:labeled` SSE frame to
 * `onCitationsLabeled`, filtering malformed entries defensively.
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

describe("runMoe — citations:labeled routing (Phase 1c)", () => {
  it("routes grounding labels to onCitationsLabeled, dropping malformed entries", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({ type: "run:started", runId: "run-1" }),
        JSON.stringify({
          type: "citations:labeled",
          runId: "run-1",
          labels: [
            { toolUseId: "tu-1", label: "grounded" },
            { toolUseId: "tu-2", label: "inferred" },
            { toolUseId: "tu-3", label: "bogus" }, // invalid label → dropped
            { label: "grounded" }, // missing toolUseId → dropped
          ],
        }),
        JSON.stringify({ type: "run:completed", runId: "run-1", stopReason: "end_turn" }),
      ])
    );

    const onCitationsLabeled = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "size the EV market",
      apiBase: "http://localhost:8080",
      onCitationsLabeled,
    });

    await vi.waitFor(() => expect(onCitationsLabeled).toHaveBeenCalledTimes(1));
    expect(onCitationsLabeled.mock.calls[0][0]).toEqual({
      type: "citations:labeled",
      runId: "run-1",
      labels: [
        { toolUseId: "tu-1", label: "grounded" },
        { toolUseId: "tu-2", label: "inferred" },
      ],
    });
  });
});
