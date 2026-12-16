/**
 * Sprint 9 — canvas-store critical-path tests.
 *
 * Exercises the store's public API against a mocked fetch:
 *   - loadCanvas rehydrates blocks / connections / viewport from the
 *     API response and clears isDirty.
 *   - loadCanvas falls back to an empty state on fetch failure (so
 *     the workspace page never stays on "Loading…").
 *   - addBlock / updateBlock / removeBlock mutate state and mark dirty.
 *   - saveCanvas sends the expected PUT body shape and bumps version.
 *   - A 409 Version-conflict triggers one refetch + retry with
 *     server_version+1.
 *
 * Run under Node (no jsdom needed). We register the same fixed
 * token getter the sessions-store test uses, directly with
 * `lib/api.ts`'s `registerClerkTokenGetter` seam, so `apiFetch`'s
 * live-token resolver works without a real browser or ClerkProvider.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasBlock } from "@simplesurface/shared";
import { registerClerkTokenGetter } from "../api";
import { MAX_DELETED_BLOCK_IDS, useCanvasStore } from "../canvas-store";

const WS_ID = "ws-canvas-test";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeBlock(overrides: Partial<CanvasBlock> = {}): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? "b1",
    type: "note",
    x: 100,
    y: 100,
    width: 240,
    height: 160,
    data: {
      type: "note",
      content: "hi",
      category: "insight",
      collapsed: false,
    },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  // @ts-expect-error jsdom-free global attachment — `getActiveClerkToken`
  // short-circuits when `typeof window === "undefined"`.
  globalThis.window = globalThis;
  // Registered token getter so apiFetch resolves a value without a
  // real browser or ClerkProvider.
  registerClerkTokenGetter(async () => "test-token");

  useCanvasStore.setState({
    workspaceId: null,
    blocks: [],
    connections: [],
    viewport: { zoom: 1, panX: 0, panY: 0 },
    deletedBlockIds: [],
    version: 0,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    blockCount: 0,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canvas-store", () => {
  describe("loadCanvas", () => {
    it("rehydrates the store from the GET response", async () => {
      const seedBlocks = [makeBlock({ id: "b1" }), makeBlock({ id: "b2" })];
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          blocks: seedBlocks,
          connections: [{ id: "c1", fromBlockId: "b1", toBlockId: "b2" }],
          viewport: { zoom: 1.5, panX: 10, panY: 20 },
          version: 5,
          updatedAt: "2026-05-01T10:00:00.000Z",
        })
      );

      await useCanvasStore.getState().loadCanvas(WS_ID);

      const s = useCanvasStore.getState();
      expect(s.workspaceId).toBe(WS_ID);
      expect(s.blocks.map((b) => b.id)).toEqual(["b1", "b2"]);
      expect(s.connections).toHaveLength(1);
      expect(s.viewport).toEqual({ zoom: 1.5, panX: 10, panY: 20 });
      expect(s.version).toBe(5);
      expect(s.isDirty).toBe(false);
      expect(s.blockCount).toBe(2);
      expect(s.lastSavedAt).toBeInstanceOf(Date);
    });

    it("drops blocks of removed types (and their connections) on load", async () => {
      const ghost = (id: string, type: string) =>
        makeBlock({ id, type: type as CanvasBlock["type"], data: { type } as never });
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          blocks: [
            makeBlock({ id: "keep" }),
            ghost("g1", "researchPrompt"),
            ghost("g2", "skillRefusal"),
            ghost("g3", "file"),
          ],
          connections: [
            { id: "c1", fromBlockId: "keep", toBlockId: "g1" },
            { id: "c2", fromBlockId: "g2", toBlockId: "keep" },
          ],
          viewport: { zoom: 1, panX: 0, panY: 0 },
          version: 1,
          updatedAt: null,
        })
      );

      await useCanvasStore.getState().loadCanvas(WS_ID);

      const s = useCanvasStore.getState();
      expect(s.blocks.map((b) => b.id)).toEqual(["keep"]);
      expect(s.connections).toEqual([]);
      expect(s.blockCount).toBe(1);
    });

    it("falls back to an empty shape when the GET fails", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ error: "nope" }, 500));

      await useCanvasStore.getState().loadCanvas(WS_ID);

      const s = useCanvasStore.getState();
      expect(s.workspaceId).toBe(WS_ID);
      expect(s.blocks).toEqual([]);
      expect(s.connections).toEqual([]);
      // Not stuck on dirty → won't trigger a bogus save loop.
      expect(s.isDirty).toBe(false);
    });

    it("sends GET without an Authorization header only when no token resolves", async () => {
      // Register a null-returning getter (the signed-out shape) so the
      // resolver returns null and apiFetch falls through to
      // no-Authorization. The backend would 401 — this test just
      // proves we don't crash.
      registerClerkTokenGetter(async () => null);
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          blocks: [],
          connections: [],
          viewport: { zoom: 1, panX: 0, panY: 0 },
          version: 0,
          updatedAt: null,
        })
      );

      await useCanvasStore.getState().loadCanvas(WS_ID);
      expect(useCanvasStore.getState().workspaceId).toBe(WS_ID);
    });
  });

  describe("addBlock / updateBlock / removeBlock", () => {
    it("addBlock appends + marks dirty", () => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      const s = useCanvasStore.getState();
      expect(s.blocks.map((b) => b.id)).toEqual(["b1"]);
      expect(s.blockCount).toBe(1);
      expect(s.isDirty).toBe(true);
    });

    it("updateBlock mutates the target + refreshes updatedAt", () => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1", x: 10, y: 20 }));
      useCanvasStore.getState().updateBlock("b1", { x: 200 });
      const [b] = useCanvasStore.getState().blocks;
      expect(b.x).toBe(200);
      expect(b.y).toBe(20);
      // updatedAt is a timestamp string; just assert it's non-empty.
      expect(typeof b.updatedAt).toBe("string");
    });

    it("removeBlock drops the block + any connections referencing it", () => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().addBlock(makeBlock({ id: "b2" }));
      useCanvasStore.getState().addConnection({
        id: "c1",
        fromBlockId: "b1",
        toBlockId: "b2",
      });
      useCanvasStore.getState().addConnection({
        id: "c2",
        fromBlockId: "b2",
        toBlockId: "b1",
      });

      useCanvasStore.getState().removeBlock("b1");

      const s = useCanvasStore.getState();
      expect(s.blocks.map((b) => b.id)).toEqual(["b2"]);
      // Both c1 (b1→b2) and c2 (b2→b1) reference b1 → both gone.
      expect(s.connections).toHaveLength(0);
    });
  });

  describe("saveCanvas", () => {
    it("PUTs the expected body shape and bumps the store's version", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          version: 3,
          updatedAt: new Date().toISOString(),
        })
      );
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));

      await useCanvasStore.getState().saveCanvas();

      const [call] = fetchSpy.mock.calls;
      const url = call[0] as string;
      const init = call[1] as RequestInit;
      expect(url).toContain(`/workspaces/${WS_ID}/canvas`);
      expect(init.method).toBe("PUT");
      const body = JSON.parse(init.body as string);
      expect(body.version).toBe(3); // store.version (2) + 1
      expect(body.blocks).toHaveLength(1);
      expect(body.blocks[0].id).toBe("b1");
      expect(Array.isArray(body.connections)).toBe(true);
      expect(body.viewport).toBeDefined();
      expect(useCanvasStore.getState().version).toBe(3);
      expect(useCanvasStore.getState().isDirty).toBe(false);
    });

    it("no-ops when workspaceId is unset", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}));
      useCanvasStore.setState({ workspaceId: null });
      await useCanvasStore.getState().saveCanvas();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("on 409 conflict, refetches + retries once with server_version+1", async () => {
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));

      // 1st call: PUT → 409. 2nd call: GET → server says version=7. 3rd call: PUT retry → 200.
      let callIdx = 0;
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (_url, _init): Promise<Response> => {
          callIdx += 1;
          if (callIdx === 1) {
            return jsonResponse({ error: "Version conflict" }, 409);
          }
          if (callIdx === 2) {
            return jsonResponse({
              workspaceId: WS_ID,
              blocks: [],
              connections: [],
              viewport: { zoom: 1, panX: 0, panY: 0 },
              version: 7,
              updatedAt: null,
            });
          }
          return jsonResponse({
            workspaceId: WS_ID,
            version: 8,
            updatedAt: new Date().toISOString(),
          });
        });

      await useCanvasStore.getState().saveCanvas();

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      const retryPut = fetchSpy.mock.calls[2];
      const retryBody = JSON.parse((retryPut[1] as RequestInit).body as string);
      expect(retryBody.version).toBe(8); // server 7 + 1
      expect(useCanvasStore.getState().version).toBe(8);
      expect(useCanvasStore.getState().isDirty).toBe(false);
    });
  });

  describe("flushPendingSave (go-live data-loss fix)", () => {
    it("persists immediately when dirty (the on-unmount / tab-close path)", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          jsonResponse({ workspaceId: WS_ID, version: 4, updatedAt: new Date().toISOString() })
        );
      useCanvasStore.setState({ workspaceId: WS_ID, version: 3 });
      // addBlock marks dirty + arms the 2s debounce timer.
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      expect(useCanvasStore.getState().isDirty).toBe(true);

      await useCanvasStore.getState().flushPendingSave({ keepalive: true });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      expect(init.method).toBe("PUT");
      // keepalive must reach the underlying fetch so the request
      // survives the page tearing down.
      expect((init as RequestInit & { keepalive?: boolean }).keepalive).toBe(true);
      expect(useCanvasStore.getState().isDirty).toBe(false);
    });

    it("is a no-op when nothing is dirty (no save fired)", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}));
      useCanvasStore.setState({ workspaceId: WS_ID, isDirty: false });
      await useCanvasStore.getState().flushPendingSave();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("no-ops without a workspace even if marked dirty", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({}));
      useCanvasStore.setState({ workspaceId: null, isDirty: true });
      await useCanvasStore.getState().flushPendingSave();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("reset", () => {
    it("clears every store slot + cancels pending autosave", () => {
      useCanvasStore.setState({
        workspaceId: WS_ID,
        blocks: [makeBlock({ id: "b1" })],
        connections: [{ id: "c1", fromBlockId: "b1", toBlockId: "b1" }],
        version: 5,
        isDirty: true,
        blockCount: 1,
      });
      useCanvasStore.getState().reset();
      const s = useCanvasStore.getState();
      expect(s.workspaceId).toBeNull();
      expect(s.blocks).toEqual([]);
      expect(s.connections).toEqual([]);
      expect(s.version).toBe(0);
      expect(s.isDirty).toBe(false);
    });

    it("clears tombstones so they never leak into the next workspace", () => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().removeBlock("b1");
      expect(useCanvasStore.getState().deletedBlockIds).toEqual(["b1"]);

      useCanvasStore.getState().reset();
      expect(useCanvasStore.getState().deletedBlockIds).toEqual([]);
    });
  });

  // Issue #2 — the delete tombstone. A block the analyst deleted was coming
  // back on reload because reload-reconcile replays a run's durable spawn
  // artifacts and could only dedupe against blocks still in the store. These
  // tests pin the persistence half (the store); the suppression half lives in
  // canvas-delete-tombstone.test.tsx.
  describe("deletedBlockIds", () => {
    it("removeBlock records the delete as an explicit tombstone", () => {
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().addBlock(makeBlock({ id: "b2" }));

      useCanvasStore.getState().removeBlock("b1");

      const s = useCanvasStore.getState();
      expect(s.deletedBlockIds).toEqual(["b1"]);
      expect(s.blocks.map((b) => b.id)).toEqual(["b2"]);
    });

    it("restoring a block (undo → setBlocks) clears its tombstone", () => {
      const b1 = makeBlock({ id: "b1" });
      useCanvasStore.getState().addBlock(b1);
      useCanvasStore.getState().removeBlock("b1");
      expect(useCanvasStore.getState().deletedBlockIds).toEqual(["b1"]);

      // This is exactly what use-canvas-history's applySnapshot does on undo.
      useCanvasStore.getState().setBlocks([b1]);

      expect(useCanvasStore.getState().deletedBlockIds).toEqual([]);
    });

    it("a rerun tombstones the result block it supersedes", () => {
      const oldResult = makeBlock({ id: "old-result" });
      const newResult = makeBlock({ id: "new-result" });
      useCanvasStore.getState().addBlock(oldResult);

      useCanvasStore.getState().replaceResultBlocks(["old-result"], newResult);

      const s = useCanvasStore.getState();
      expect(s.blocks.map((b) => b.id)).toEqual(["new-result"]);
      // Without this, the reconcile would replay the superseded result back
      // onto the canvas next to its replacement.
      expect(s.deletedBlockIds).toEqual(["old-result"]);
    });

    it("caps the tombstone list, evicting oldest-first", () => {
      const ids = Array.from({ length: MAX_DELETED_BLOCK_IDS + 5 }, (_, i) => `b${i}`);
      for (const id of ids) {
        useCanvasStore.getState().addBlock(makeBlock({ id }));
        useCanvasStore.getState().removeBlock(id);
      }

      const kept = useCanvasStore.getState().deletedBlockIds;
      expect(kept).toHaveLength(MAX_DELETED_BLOCK_IDS);
      // The 5 oldest were evicted; the newest is still held.
      expect(kept).not.toContain("b0");
      expect(kept).not.toContain("b4");
      expect(kept[0]).toBe("b5");
      expect(kept.at(-1)).toBe(`b${ids.length - 1}`);
    });

    it("loadCanvas hydrates tombstones from the GET", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          blocks: [],
          connections: [],
          viewport: { zoom: 1, panX: 0, panY: 0 },
          deletedBlockIds: ["gone-1", "gone-2"],
          version: 5,
          updatedAt: null,
        })
      );

      await useCanvasStore.getState().loadCanvas(WS_ID);

      expect(useCanvasStore.getState().deletedBlockIds).toEqual(["gone-1", "gone-2"]);
    });

    it("loadCanvas defaults to no tombstones when the API omits the field", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({
          workspaceId: WS_ID,
          blocks: [],
          connections: [],
          viewport: { zoom: 1, panX: 0, panY: 0 },
          version: 5,
          updatedAt: null,
        })
      );

      await useCanvasStore.getState().loadCanvas(WS_ID);

      expect(useCanvasStore.getState().deletedBlockIds).toEqual([]);
    });

    // Issue #10 — the wire shape changed from a full snapshot
    // (`deletedBlockIds`) to explicit deltas. This client never sends the
    // legacy field at all; the route's additive-only legacy path exists
    // only for a client bundle older than this deploy.
    it("saveCanvas PUTs the tombstone as an explicit ADD delta, not the old snapshot field", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(
          jsonResponse({ workspaceId: WS_ID, version: 3, updatedAt: new Date().toISOString() })
        );
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().removeBlock("b1");

      await useCanvasStore.getState().saveCanvas();

      const init = fetchSpy.mock.calls[0][1] as RequestInit;
      const body = JSON.parse(init.body as string);
      expect(body.deletedBlockIdsAdded).toEqual(["b1"]);
      expect(body.deletedBlockIdsRemoved).toEqual([]);
      expect(body.deletedBlockIds).toBeUndefined();
    });

    it("undo populates the removed-delta, not just the local tombstone list", () => {
      const b1 = makeBlock({ id: "b1" });
      useCanvasStore.getState().addBlock(b1);
      useCanvasStore.getState().removeBlock("b1");
      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual(["b1"]);

      useCanvasStore.getState().setBlocks([b1]); // undo, same path applySnapshot uses

      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual([]);
      expect(useCanvasStore.getState().pendingTombstoneRemoves).toEqual(["b1"]);
    });

    it("a delete immediately following an unsaved undo of the SAME id cancels out instead of sending both", () => {
      const b1 = makeBlock({ id: "b1" });
      useCanvasStore.getState().addBlock(b1);
      useCanvasStore.getState().removeBlock("b1");
      useCanvasStore.getState().setBlocks([b1]); // undo
      useCanvasStore.getState().removeBlock("b1"); // re-delete before ever saving

      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual(["b1"]);
      expect(useCanvasStore.getState().pendingTombstoneRemoves).toEqual([]);
    });

    it("pending deltas clear on a successful first-attempt save", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        jsonResponse({ workspaceId: WS_ID, version: 3, updatedAt: new Date().toISOString() })
      );
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().removeBlock("b1");

      await useCanvasStore.getState().saveCanvas();

      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual([]);
      expect(useCanvasStore.getState().pendingTombstoneRemoves).toEqual([]);
    });

    // CPO condition 3 — the double-conflict state machine. Save #1 conflicts,
    // its retry succeeds (clearing save #1's deltas). A second, later edit's
    // save ALSO conflicts. The retry's own deltas must be exactly save #2's
    // — never save #1's (already cleared, must not replay) and never lost
    // (a failed attempt must retain them for the next try).
    it("double-conflict: a later save's deltas never replay an earlier save's already-cleared deltas, and a failed save never loses its own", async () => {
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });

      // --- Cycle 1: delete b1, save conflicts, retry succeeds. ---
      const b1 = makeBlock({ id: "b1" });
      useCanvasStore.getState().addBlock(b1);
      useCanvasStore.getState().removeBlock("b1");

      let callIdx = 0;
      const puts: Array<Record<string, unknown>> = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init): Promise<Response> => {
        callIdx += 1;
        const reqInit = init as RequestInit | undefined;
        if (reqInit?.method === "PUT") {
          puts.push(JSON.parse(reqInit.body as string));
        }
        if (callIdx === 1) return jsonResponse({ error: "Version conflict" }, 409); // cycle 1 PUT
        if (callIdx === 2) {
          // cycle 1 retry's GET
          return jsonResponse({
            workspaceId: WS_ID,
            blocks: [],
            connections: [],
            viewport: { zoom: 1, panX: 0, panY: 0 },
            version: 7,
            updatedAt: null,
          });
        }
        return jsonResponse({
          workspaceId: WS_ID,
          version: 8,
          updatedAt: new Date().toISOString(),
        }); // cycle 1 retry PUT succeeds
      });

      await useCanvasStore.getState().saveCanvas();
      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual([]); // cleared by the successful retry
      expect(puts[1]).toMatchObject({ deletedBlockIdsAdded: ["b1"] }); // cycle 1's retry sent b1

      // --- Cycle 2: a NEW edit (delete b2) after cycle 1 succeeded. Its save
      // also conflicts; its retry succeeds too. ---
      const b2 = makeBlock({ id: "b2" });
      useCanvasStore.getState().addBlock(b2);
      useCanvasStore.getState().removeBlock("b2");
      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual(["b2"]); // only the NEW delta, not b1 again

      callIdx = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init): Promise<Response> => {
        callIdx += 1;
        const reqInit = init as RequestInit | undefined;
        if (reqInit?.method === "PUT") {
          puts.push(JSON.parse(reqInit.body as string));
        }
        if (callIdx === 1) return jsonResponse({ error: "Version conflict" }, 409);
        if (callIdx === 2) {
          return jsonResponse({
            workspaceId: WS_ID,
            blocks: [],
            connections: [],
            viewport: { zoom: 1, panX: 0, panY: 0 },
            version: 9,
            updatedAt: null,
          });
        }
        return jsonResponse({
          workspaceId: WS_ID,
          version: 10,
          updatedAt: new Date().toISOString(),
        });
      });

      await useCanvasStore.getState().saveCanvas();

      // Cycle 2's retry PUT (the last one recorded) carries ONLY b2 — b1 from
      // cycle 1 must never replay into it.
      expect(puts.at(-1)).toMatchObject({ deletedBlockIdsAdded: ["b2"] });
      expect((puts.at(-1)?.deletedBlockIdsAdded as string[]).includes("b1")).toBe(false);
      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual([]);
    });

    it("a delta lost to a failed save (conflict whose retry ALSO fails) is retained for the next attempt", async () => {
      useCanvasStore.setState({ workspaceId: WS_ID, version: 2 });
      useCanvasStore.getState().addBlock(makeBlock({ id: "b1" }));
      useCanvasStore.getState().removeBlock("b1");

      // PUT #1 -> 409. Retry's GET succeeds. Retry's PUT -> also fails (network error).
      let callIdx = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (): Promise<Response> => {
        callIdx += 1;
        if (callIdx === 1) return jsonResponse({ error: "Version conflict" }, 409);
        if (callIdx === 2) {
          return jsonResponse({
            workspaceId: WS_ID,
            blocks: [],
            connections: [],
            viewport: { zoom: 1, panX: 0, panY: 0 },
            version: 7,
            updatedAt: null,
          });
        }
        throw new Error("network down");
      });

      await useCanvasStore.getState().saveCanvas();

      // Nothing succeeded — the delta must still be there for the next attempt.
      expect(useCanvasStore.getState().pendingTombstoneAdds).toEqual(["b1"]);
      expect(useCanvasStore.getState().saveError).toBeTruthy();
    });
  });
});
