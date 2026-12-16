/**
 * `runMoe` routes `canvas:block-spawned` to onCanvasBlockSpawned. We drive a fake SSE stream through the real
 * parser and assert the handler fan-out.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Build a Response whose body streams the given SSE data frames. */
function sseResponse(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const f of frames) {
        controller.enqueue(enc.encode(`data: ${f}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

describe("runMoe — canvas:block-spawned routing (2026-05-29 image fix)", () => {
  // Regression for the bug where Moe said "image added to your canvas"
  // but nothing rendered: the dispatch guard whitelisted only
  // text/table/note and silently dropped `blockType: "image"` events
  // before they reached onCanvasBlockSpawned. All four block types must
  // now route through (and "chart", for a chart Moe draws from a table, C4).
  it.each(["text", "table", "note", "image", "chart"] as const)(
    "routes blockType=%s to onCanvasBlockSpawned",
    async (blockType) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        sseResponse([
          JSON.stringify({
            type: "canvas:block-spawned",
            blockId: "blk-1",
            blockType,
            content: { imageId: "img-1", gcsPath: "gs://b/x.png" },
            geometry: { x: 1, y: 2, width: 3, height: 4 },
            createdAt: "2026-05-29T00:00:00.000Z",
          }),
        ])
      );

      const onCanvasBlockSpawned = vi.fn();
      runMoe({
        workspaceId: "ws-1",
        token: "tok",
        prompt: "make a chart",
        apiBase: "http://localhost:8080",
        onCanvasBlockSpawned,
      });

      await vi.waitFor(() => expect(onCanvasBlockSpawned).toHaveBeenCalledTimes(1));
      expect(onCanvasBlockSpawned.mock.calls[0][0]).toMatchObject({ blockId: "blk-1", blockType });
    }
  );
});

describe("runMoe — C2 canvas frames", () => {
  it("routes canvas:block-changed, sends the canvas selection, and carries a spawn's near block", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({
          type: "canvas:block-spawned",
          blockId: "blk-2",
          blockType: "note",
          content: { text: "x" },
          geometry: { x: 1, y: 2, width: 3, height: 4, nearBlockId: "blk-1" },
          createdAt: "2026-10-28T00:00:00.000Z",
        }),
        JSON.stringify({
          type: "canvas:block-changed",
          blockId: "blk-1",
          action: "edit",
          blockType: "note",
          expectHash: "abc",
          content: { text: "Shorter." },
          sessionId: "run-1",
          sourceMessageSequenceNum: 2,
        }),
      ])
    );
    const onCanvasBlockSpawned = vi.fn();
    const onCanvasBlockChanged = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "shorten it",
      apiBase: "http://localhost:8080",
      canvasSelection: ["blk-1"],
      onCanvasBlockSpawned,
      onCanvasBlockChanged,
    });
    await vi.waitFor(() => expect(onCanvasBlockChanged).toHaveBeenCalledTimes(1));
    expect(onCanvasBlockChanged.mock.calls[0][0]).toEqual({
      blockId: "blk-1",
      action: "edit",
      blockType: "note",
      expectHash: "abc",
      title: undefined,
      content: { text: "Shorter." },
      nearBlockId: undefined,
      sessionId: "run-1",
      sourceMessageSequenceNum: 2,
    });
    expect(onCanvasBlockSpawned.mock.calls[0][0]).toMatchObject({ nearBlockId: "blk-1" });
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.canvasSelection).toEqual(["blk-1"]);
  });
});

describe("runMoe — C3 an ask from the canvas", () => {
  it("sends the blocks the ask is about, and a spawned block's who-asked (kept with its geometry)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      sseResponse([
        JSON.stringify({
          type: "canvas:block-spawned",
          blockId: "blk-3",
          blockType: "table",
          content: { columns: [], rows: [] },
          geometry: {
            x: 1,
            y: 2,
            width: 3,
            height: 4,
            nearBlockId: "blk-1",
            ask: { askedBy: "user-7" },
          },
          createdAt: "2026-10-28T00:00:00.000Z",
        }),
      ])
    );
    const onCanvasBlockSpawned = vi.fn();
    runMoe({
      workspaceId: "ws-1",
      token: "tok",
      prompt: "compare these",
      apiBase: "http://localhost:8080",
      canvasSelection: ["blk-1", "blk-2"],
      canvasAsk: { blockIds: ["blk-1", "blk-2"] },
      onCanvasBlockSpawned,
    });
    await vi.waitFor(() => expect(onCanvasBlockSpawned).toHaveBeenCalledTimes(1));
    expect(onCanvasBlockSpawned.mock.calls[0][0]).toMatchObject({
      nearBlockId: "blk-1",
      ask: { askedBy: "user-7" },
    });
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.canvasAsk).toEqual({ blockIds: ["blk-1", "blk-2"] });
  });
});
