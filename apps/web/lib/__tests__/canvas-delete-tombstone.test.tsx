// @vitest-environment jsdom

/**
 * Issue #2 — a canvas block the analyst deleted came back to life when the
 * workspace was reopened within the reconcile window (~1h).
 *
 * `reconcileRunCanvasArtifacts` replays a run's durable canvas spawn artifacts
 * through `onCanvasBlockSpawned` so that blocks a run produced while no client
 * was attached (never autosaved) still land on the canvas. Its only dedupe was
 * "is this block already in the store?" — which a deliberately-deleted block
 * also fails, so the delete was undone on every reload.
 *
 * The fix records the delete as an explicit tombstone on the canvas row and has
 * the spawn handler honour it. `useCanvasBlockSpawnHandler` is the SINGLE choke
 * point both replay paths (live SSE and the reload reconcile) funnel through,
 * so the check lives there and nowhere else.
 *
 * These tests pin the suppression half. The persistence half (removeBlock →
 * tombstone → PUT → GET → store) is covered in canvas-store.test.ts.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";

import { useCanvasBlockSpawnHandler } from "../canvas-block-spawn-handler";
import { useCanvasStore } from "../canvas-store";
import type { CanvasBlockSpawnedPayload } from "../moe-run";

const SPAWNED_ID = "3b247c59-f37d-48c4-bb30-7cd26c2f0fdb";

function spawnEvent(blockId: string): CanvasBlockSpawnedPayload {
  return {
    blockId,
    blockType: "note",
    content: { text: "Replayed on reload", category: "insight" },
    geometry: { x: 0, y: 0, width: 640, height: 280 },
    createdAt: "2026-07-14T10:00:00.000Z",
  } as CanvasBlockSpawnedPayload;
}

/** Drive a reconcile/SSE replay through the real handler. */
function replay(blockId: string) {
  const { result } = renderHook(() => useCanvasBlockSpawnHandler());
  result.current.onCanvasBlockSpawned!(spawnEvent(blockId));
}

beforeEach(() => {
  useCanvasStore.setState({
    workspaceId: "ws-test",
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
    pendingFocusBlockId: null,
  });
});

describe("Issue #2 — deleted canvas blocks stay deleted across a reload", () => {
  it("does not replay a block the analyst deleted", () => {
    // Reload: the canvas GET rehydrated the tombstone, the block itself is
    // (correctly) absent from `blocks`. The reconcile now replays the run.
    useCanvasStore.setState({ deletedBlockIds: [SPAWNED_ID] });

    replay(SPAWNED_ID);

    expect(useCanvasStore.getState().blocks).toEqual([]);
  });

  it("still replays a block that was never deleted — no over-suppression", () => {
    // The whole reason the reconcile exists: this run produced a block while no
    // client was attached, so it was never autosaved. Absent from `blocks` and
    // absent from the tombstones → it must land.
    replay(SPAWNED_ID);

    const s = useCanvasStore.getState();
    expect(s.blocks.map((b) => b.id)).toEqual([SPAWNED_ID]);
  });

  it("replays a block again once the delete is undone — the full lifecycle", () => {
    // 1. A live run spawns the block.
    replay(SPAWNED_ID);
    const block = useCanvasStore.getState().blocks[0];

    // 2. The analyst deletes it.
    useCanvasStore.getState().removeBlock(SPAWNED_ID);
    expect(useCanvasStore.getState().deletedBlockIds).toEqual([SPAWNED_ID]);

    // 3. Reload — the reconcile replays the run's artifacts. Suppressed.
    useCanvasStore.setState({ blocks: [], blockCount: 0 });
    replay(SPAWNED_ID);
    expect(useCanvasStore.getState().blocks).toEqual([]);

    // 4. Undo restores the block through setBlocks (use-canvas-history's
    //    applySnapshot), which clears the tombstone.
    useCanvasStore.getState().setBlocks([block]);
    expect(useCanvasStore.getState().deletedBlockIds).toEqual([]);

    // 5. A later replay is no longer suppressed — the tombstone is an
    //    undoable record of intent, not a permanent blacklist on the id.
    useCanvasStore.setState({ blocks: [], blockCount: 0 });
    replay(SPAWNED_ID);
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual([SPAWNED_ID]);
  });

  it("keeps its existing dedupe: a block already on the canvas is not double-added", () => {
    replay(SPAWNED_ID);
    replay(SPAWNED_ID);

    expect(useCanvasStore.getState().blocks).toHaveLength(1);
  });
});

describe("C2 — the analyst's delete of a block Moe placed sticks across a reload", () => {
  it("Moe places a block live, the analyst deletes it, the reload replays the run: it stays gone", () => {
    const moeSpawn = { ...spawnEvent(SPAWNED_ID), sessionId: "run-1", sourceMessageSequenceNum: 2 };
    const { result } = renderHook(() => useCanvasBlockSpawnHandler());
    result.current.onCanvasBlockSpawned!(moeSpawn);
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual([SPAWNED_ID]);

    useCanvasStore.getState().removeBlock(SPAWNED_ID);
    // What the next save sends (the delta) and what the canvas GET hands back after a reload.
    const { pendingTombstoneAdds, deletedBlockIds } = useCanvasStore.getState();
    expect(pendingTombstoneAdds).toEqual([SPAWNED_ID]);
    useCanvasStore.setState({ blocks: [], deletedBlockIds, pendingTombstoneAdds: [] });

    // The reload reconcile replays the run's spawn row through the same handler.
    result.current.onCanvasBlockSpawned!(moeSpawn);
    expect(useCanvasStore.getState().blocks).toEqual([]);
  });
});
