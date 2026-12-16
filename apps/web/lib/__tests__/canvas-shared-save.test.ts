/**
 * A shared block's words reach the other canvases while its author types (PRD, Canvas: "the change shows on every
 * canvas it is on within about a second"). An edit to one of my shared blocks saves SHARED_SAVE_MS after the typing
 * pauses (once per pause), at once when I leave the editor, and never twice for one change; every other edit keeps the
 * SAVE_MS pause. The canvas PUT is the one writer: the server moves the shared row and tells the other canvases.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { CanvasBlock, SharedBlockEntry } from "@simplesurface/shared";
import { registerClerkTokenGetter } from "../api";
import { SAVE_MS, SHARED_MAX_WAIT_MS, SHARED_SAVE_MS, useCanvasStore } from "../canvas-store";

const WS = "ws-shared-save";
const ME = "user-me";
const NOW = "2026-11-11T10:00:00.000Z";

function block(id: string, content = "<p>hi</p>"): CanvasBlock {
  return {
    id,
    type: "text",
    x: 0,
    y: 0,
    width: 360,
    height: 120,
    data: { type: "text", content },
    tags: [],
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
    author: ME,
  };
}

function entry(b: CanvasBlock, authorId: string): SharedBlockEntry {
  return {
    blockId: b.id,
    authorId,
    authorName: authorId,
    authorHere: true,
    block: b,
    links: [],
    version: 1,
    sharedAt: NOW,
    updatedAt: NOW,
  };
}

const ok = () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

let fetchSpy: MockInstance<typeof fetch>;
const puts = () =>
  fetchSpy.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "PUT");
const sentContent = (i: number, id: string) => {
  const body = JSON.parse((puts()[i]![1] as RequestInit).body as string) as {
    blocks: CanvasBlock[];
  };
  return (body.blocks.find((b) => b.id === id)!.data as { content: string }).content;
};
const type = (id: string, content: string) =>
  useCanvasStore.getState().updateBlock(id, { data: { type: "text", content } });

beforeEach(() => {
  vi.useFakeTimers();
  // @ts-expect-error jsdom-free global attachment (see canvas-store.test.ts).
  globalThis.window = globalThis;
  registerClerkTokenGetter(async () => "test-token");
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => ok());
  useCanvasStore.getState().reset();
  useCanvasStore.setState({
    workspaceId: WS,
    me: ME,
    blocks: [block("shared-1"), block("plain-1")],
    blockCount: 2,
    fetchStatus: "ok",
  });
  // The Shared list: shared-1 is mine; other-1 is someone else's (not on my canvas: no placement).
  useCanvasStore
    .getState()
    .setForeign([entry(block("shared-1"), ME), entry(block("other-1"), "user-priya")], []);
});

afterEach(() => {
  useCanvasStore.getState().reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("saving my shared block's words as I type", () => {
  it("knows which of the Shared list's blocks are mine", () => {
    expect(useCanvasStore.getState().ownSharedIds).toEqual(["shared-1"]);
  });

  it("sends once per pause, SHARED_SAVE_MS after the last keystroke, with the latest words", async () => {
    for (const text of ["<p>h</p>", "<p>he</p>", "<p>hel</p>"]) {
      type("shared-1", text);
      await vi.advanceTimersByTimeAsync(150);
    }
    expect(puts()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS - 150);
    expect(puts()).toHaveLength(1);
    expect(sentContent(0, "shared-1")).toBe("<p>hel</p>");

    // A second burst after the pause: one more save.
    type("shared-1", "<p>hell</p>");
    type("shared-1", "<p>hello</p>");
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS);
    expect(puts()).toHaveLength(2);
    expect(sentContent(1, "shared-1")).toBe("<p>hello</p>");

    // Nothing more without another edit.
    await vi.advanceTimersByTimeAsync(SAVE_MS * 2);
    expect(puts()).toHaveLength(2);
  });

  it("typing without a pause still sends about every SHARED_MAX_WAIT_MS, then once after the pause", async () => {
    // An edit every 200 ms for 3 s (t = 0, 200, ..., 3000).
    const saveTimes: number[] = [];
    let t = 0;
    for (let i = 0; t <= 3000; i++, t += 200) {
      type("shared-1", `<p>${i}</p>`);
      const before = puts().length;
      await vi.advanceTimersByTimeAsync(200);
      if (puts().length > before) saveTimes.push(t + 200);
    }
    // Saves at 1000, 2000 and 3000 ms, each with the words typed just before it.
    expect(saveTimes).toEqual([SHARED_MAX_WAIT_MS, 2 * SHARED_MAX_WAIT_MS, 3 * SHARED_MAX_WAIT_MS]);
    expect([0, 1, 2].map((i) => sentContent(i, "shared-1"))).toEqual([
      "<p>4</p>",
      "<p>9</p>",
      "<p>14</p>",
    ]);

    // The last edit (t = 3000) goes out once, SHARED_SAVE_MS after it, and nothing follows.
    await vi.advanceTimersByTimeAsync(SAVE_MS * 2);
    expect(puts()).toHaveLength(4);
    expect(sentContent(3, "shared-1")).toBe("<p>15</p>");
  });

  it("leaves a block that is not shared on the SAVE_MS pause", async () => {
    type("plain-1", "<p>x</p>");
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS);
    expect(puts()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SAVE_MS - SHARED_SAVE_MS);
    expect(puts()).toHaveLength(1);
  });

  it("a pan right after typing does not push the shared save back to SAVE_MS", async () => {
    type("shared-1", "<p>moved</p>");
    useCanvasStore.getState().setViewport({ zoom: 1, panX: 10, panY: 0 });
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS);
    expect(puts()).toHaveLength(1);
  });

  it("leaving the editor saves at once, and the pause's timer does not save it again", async () => {
    type("shared-1", "<p>last words</p>");
    useCanvasStore.getState().saveSharedNow("shared-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toHaveLength(1);
    expect(sentContent(0, "shared-1")).toBe("<p>last words</p>");
    await vi.advanceTimersByTimeAsync(SAVE_MS * 2);
    expect(puts()).toHaveLength(1);
  });

  it("leaving the editor with nothing waiting sends nothing", async () => {
    useCanvasStore.getState().saveSharedNow("shared-1");
    await vi.advanceTimersByTimeAsync(SAVE_MS * 2);
    expect(puts()).toHaveLength(0);
  });

  it("an edit whose save found the last one still on its way is saved when that one lands", async () => {
    let land: () => void = () => {};
    fetchSpy.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (land = () => resolve(ok())))
    );
    type("shared-1", "<p>one</p>");
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS);
    expect(puts()).toHaveLength(1); // on its way, slowly

    type("shared-1", "<p>one two</p>");
    await vi.advanceTimersByTimeAsync(SHARED_SAVE_MS); // this save finds the canvas busy
    expect(puts()).toHaveLength(1);

    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toHaveLength(2);
    expect(sentContent(1, "shared-1")).toBe("<p>one two</p>");
    expect(useCanvasStore.getState().isDirty).toBe(false);
  });
});
