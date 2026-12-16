/**
 * Release #73 — the run request carries `workspace` (the facts only the web knows, for Moe's briefing), and the SSE
 * `run:ack` frame reaches `onAck`. Drives the real `runMoe` against a mocked `fetch`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { runMoe } from "../moe-run";
import { buildWorkspaceFacts } from "../moe-workspace-facts";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function sse(frames: Array<Record<string, unknown>>): Response {
  const body = frames.map((f, i) => `id: ${i + 1}\ndata: ${JSON.stringify(f)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("runMoe — release #73", () => {
  it("sends the workspace facts and hands the Ack to onAck", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { type: "run:started", runId: "r1" },
        { type: "run:ack", text: "Looking up the market size in two industry reports." },
        { type: "text", content: "About €1.9B." },
        { type: "run:completed", runId: "r1", sources: [] },
      ])
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const workspace = {
      openTabs: [
        {
          documentId: "11111111-1111-4111-8111-111111111111",
          lastActiveAt: "2026-10-08T10:00:00.000Z",
        },
      ],
      docPanelOpen: true,
      canvasOpen: false,
    };
    const onAck = vi.fn();
    const done = new Promise<void>((resolve) => {
      runMoe({
        workspaceId: "ws-1",
        prompt: "How big is the market?",
        token: "t",
        workspace,
        onAck,
        onRunCompleted: () => resolve(),
      });
    });
    await done;
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body)).workspace).toEqual(workspace);
    expect(onAck).toHaveBeenCalledWith({
      text: "Looking up the market size in two industry reports.",
    });
  });
});

describe("buildWorkspaceFacts", () => {
  it("orders tabs most recent first, drops non-documents, caps at 20", () => {
    const tabs = Array.from({ length: 25 }, (_, i) => ({
      docId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      format: "docx" as const,
      openedAt: i,
      lastActiveAt: 1_000 + i,
      live: true,
    }));
    const facts = buildWorkspaceFacts({
      openTabs: [
        ...tabs,
        { docId: "draft", format: "docx", openedAt: 0, lastActiveAt: 9e12, live: true },
      ],
      docPanelOpen: false,
      canvasVisible: true,
    });
    expect(facts.openTabs).toHaveLength(20);
    expect(facts.openTabs[0]!.documentId).toBe("00000000-0000-4000-8000-000000000024");
    expect(facts.canvasOpen).toBe(true);
    expect(facts.docPanelOpen).toBe(false);
  });
});
