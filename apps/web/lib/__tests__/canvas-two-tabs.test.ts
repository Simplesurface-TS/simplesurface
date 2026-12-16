/**
 * H4 — two tabs of the same person can't wipe Moe's work. Each tab is its own canvas store (a fresh module), talking
 * to one fake canvas server that keeps a version and the tombstones, and answers a stale save with 409 as the real one
 * does (routes/canvas). The stale tab's save after Moe placed a block, or changed one, in the other tab keeps Moe's
 * work; a block either tab deleted stays deleted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasBlock, CanvasConnection } from "@simplesurface/shared";

const WS = "ws-two-tabs";

function note(id: string, content: string, updatedAt: string): CanvasBlock {
  return {
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    data: { type: "note", content, category: "insight", collapsed: false },
    tags: [],
    locked: false,
    createdAt: "2026-10-29T09:00:00.000Z",
    updatedAt,
  };
}

/** The canvas row as the server keeps it. */
type Row = {
  blocks: CanvasBlock[];
  connections: CanvasConnection[];
  deleted: Set<string>;
  version: number;
};
let row: Row;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** GET and PUT /workspaces/:id/canvas, with the real route's version rule and tombstone deltas. */
function serve(): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init): Promise<Response> => {
    const method = (init as RequestInit | undefined)?.method ?? "GET";
    if (method === "GET")
      return json({
        workspaceId: WS,
        blocks: row.blocks,
        connections: row.connections,
        viewport: { zoom: 1, panX: 0, panY: 0 },
        deletedBlockIds: [...row.deleted],
        version: row.version,
        updatedAt: null,
        userId: "me",
      });
    const body = JSON.parse(String((init as RequestInit).body)) as {
      blocks: CanvasBlock[];
      connections: CanvasConnection[];
      version: number;
      deletedBlockIdsAdded?: string[];
      deletedBlockIdsRemoved?: string[];
    };
    if (row.version >= body.version) return json({ error: "Version conflict" }, 409);
    for (const id of body.deletedBlockIdsAdded ?? []) row.deleted.add(id);
    for (const id of body.deletedBlockIdsRemoved ?? []) row.deleted.delete(id);
    row = { ...row, blocks: body.blocks, connections: body.connections, version: body.version };
    return json({ workspaceId: WS, version: row.version, updatedAt: new Date().toISOString() });
  });
}

/** A tab: its own canvas store, loaded from the server. */
async function openTab() {
  vi.resetModules();
  const api = await import("../api");
  api.registerClerkTokenGetter(async () => "test-token");
  const { useCanvasStore } = await import("../canvas-store");
  await useCanvasStore.getState().loadCanvas(WS);
  return useCanvasStore;
}

beforeEach(() => {
  // @ts-expect-error jsdom-free global attachment (see canvas-store.test.ts).
  globalThis.window = globalThis;
  row = {
    blocks: [
      note("b1", "Analyst's note", "2026-10-29T09:00:00.000Z"),
      note("b2", "Second", "2026-10-29T09:00:00.000Z"),
    ],
    connections: [],
    deleted: new Set(),
    version: 1,
  };
  serve();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("two tabs of the same person", () => {
  it("a stale tab's save after Moe placed a block in the other tab keeps Moe's block", async () => {
    const stale = await openTab();
    const asking = await openTab();
    // Moe places a block in the asking tab, which saves it (K4: the asker's own canvas row).
    asking.getState().addBlock(note("moe-1", "Moe's table note", "2026-10-29T10:00:00.000Z"));
    await asking.getState().saveCanvas();
    expect(row.blocks.map((b) => b.id)).toEqual(["b1", "b2", "moe-1"]);

    // The stale tab, which never saw it, edits its own block and saves.
    stale.getState().updateBlock("b2", { x: 300 });
    await stale.getState().saveCanvas();

    expect(row.blocks.map((b) => b.id).sort()).toEqual(["b1", "b2", "moe-1"]);
    expect(row.blocks.find((b) => b.id === "b2")!.x).toBe(300);
    // The stale tab shows Moe's block too, and its save is in.
    expect(stale.getState().blocks.map((b) => b.id)).toContain("moe-1");
    expect(stale.getState().isDirty).toBe(false);
    expect(stale.getState().version).toBe(row.version);
  });

  it("a stale tab's save after Moe changed a block in the other tab keeps Moe's change", async () => {
    const stale = await openTab();
    const asking = await openTab();
    // Moe rewrites b1 in the asking tab (change_on_canvas), which saves.
    asking.getState().updateBlock("b1", {
      data: { type: "note", content: "Moe's shorter note", category: "insight", collapsed: false },
    });
    await asking.getState().saveCanvas();

    // The stale tab moves b2 and saves: b1 keeps Moe's words.
    stale.getState().updateBlock("b2", { y: 500 });
    await stale.getState().saveCanvas();

    const b1 = row.blocks.find((b) => b.id === "b1")!;
    expect((b1.data as { content: string }).content).toBe("Moe's shorter note");
    expect(row.blocks.find((b) => b.id === "b2")!.y).toBe(500);
    expect(
      (stale.getState().blocks.find((b) => b.id === "b1")!.data as { content: string }).content
    ).toBe("Moe's shorter note");
  });

  it("a block either tab deleted stays deleted", async () => {
    const stale = await openTab();
    const asking = await openTab();
    // Moe removes b1 in the asking tab (a tombstone); the stale tab deletes b2.
    asking.getState().removeBlock("b1");
    await asking.getState().saveCanvas();
    stale.getState().removeBlock("b2");
    await stale.getState().saveCanvas();

    expect(row.blocks.map((b) => b.id)).toEqual([]);
    expect([...row.deleted].sort()).toEqual(["b1", "b2"]);
    expect(stale.getState().deletedBlockIds).toContain("b1");
  });
});

describe("mergeCanvases", () => {
  it("keeps the newer copy of a block on both sides, and each side's new blocks", async () => {
    const { mergeCanvases } = await import("../canvas-store");
    const old = note("b1", "old", "2026-10-29T09:00:00.000Z");
    const newer = note("b1", "newer", "2026-10-29T11:00:00.000Z");
    const merged = mergeCanvases(
      {
        blocks: [old, note("mine", "m", "2026-10-29T09:00:00.000Z")],
        connections: [],
        deletedBlockIds: [],
        restored: [],
      },
      {
        blocks: [newer, note("theirs", "t", "2026-10-29T09:00:00.000Z")],
        connections: [],
        deletedBlockIds: [],
      }
    );
    expect(merged.blocks.map((b) => [b.id, (b.data as { content: string }).content])).toEqual([
      ["b1", "newer"],
      ["mine", "m"],
      ["theirs", "t"],
    ]);
  });

  it("a block I restored (undo) stays though the other side's tombstone names it", async () => {
    const { mergeCanvases } = await import("../canvas-store");
    const b = note("b1", "back", "2026-10-29T09:00:00.000Z");
    const merged = mergeCanvases(
      { blocks: [b], connections: [], deletedBlockIds: [], restored: ["b1"] },
      { blocks: [], connections: [], deletedBlockIds: ["b1"] }
    );
    expect(merged.blocks.map((x) => x.id)).toEqual(["b1"]);
  });
});
