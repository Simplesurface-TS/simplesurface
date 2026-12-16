"use client";

/**
 * Moe's changes to blocks already on the canvas (C2, change_on_canvas), on the page. The server checked that Moe may
 * change the block and that it had not changed since Moe read it, against the canvas as last saved; this checks
 * again against the live block (`expectHash`), so an edit the analyst made in the last seconds is never overwritten.
 *
 * Each answer's changes are one batch (by chat and message number): the canvas is snapshotted into the analyst's undo
 * history before the first, and the line under the answer offers Keep, or Undo, which puts back every block the
 * answer changed as it was before. New blocks Moe placed are not in the batch, with one exception (C4): a chart Moe
 * drew from a table is, and Undo takes it away through the canvas's own delete, which tombstones it, so a reload does
 * not replay it from the run's record. Text, tables and notes Moe places stay the analyst's to delete.
 */
import { create } from "zustand";
import { blockHash, placeNear, type BlockData, type CanvasBlock } from "@simplesurface/shared";
import { useCanvasStore } from "./canvas-store";
import { useWorkspaceStore } from "./workspace-store";
import { takeCanvasSnapshot } from "./use-canvas-history";
import { buildCanvasBlockFromSpawnEvent } from "./canvas-block-spawn-handler";
import type { CanvasBlockChangedPayload, CanvasBlockSpawnedPayload } from "./moe-run";
import type { MoeCanvasWord } from "./moe-canvas-outcome";

export type MoeCanvasBatch = {
  /** The canvas the changes were made on: Undo never writes them onto another workspace's canvas. */
  workspaceId: string | null;
  /** Each block this answer changed, as it was before Moe's first change to it. */
  before: CanvasBlock[];
  /** Charts Moe placed in this answer (block ids): Undo removes them. */
  placed: string[];
  /** Changes made. */
  applied: number;
  /** Changes not made: the block had changed since Moe read it, or was gone. */
  skipped: number;
  state: "open" | "kept" | "undone";
};

export const useMoeCanvasChanges = create<{ batches: Record<string, MoeCanvasBatch> }>(() => ({
  batches: {},
}));

/** One answer's batch key: its chat and its message number. */
export const moeCanvasBatchKey = (e: { sessionId?: string; sourceMessageSequenceNum?: number }) =>
  `${e.sessionId ?? ""}:${e.sourceMessageSequenceNum ?? ""}`;

function putBatch(key: string, batch: MoeCanvasBatch) {
  useMoeCanvasChanges.setState((s) => ({ batches: { ...s.batches, [key]: batch } }));
}

/** The edit's new data in the block's own shape, keeping who made the block and where it came from. */
function editedData(block: CanvasBlock, e: CanvasBlockChangedPayload): BlockData | null {
  const built = buildCanvasBlockFromSpawnEvent({
    blockId: block.id,
    blockType: block.type as CanvasBlockSpawnedPayload["blockType"],
    title: e.title,
    content: e.content ?? {},
    geometry: { x: block.x, y: block.y, width: block.width, height: block.height },
    createdAt: block.createdAt,
  });
  if (!built || built.data.type !== block.data.type) return null;
  const old = block.data as { sessionId?: string; sourceMessageSequenceNum?: number };
  const data = { ...built.data } as BlockData & {
    sessionId?: string;
    sourceMessageSequenceNum?: number;
  };
  delete data.sessionId;
  delete data.sourceMessageSequenceNum;
  if (old.sessionId) data.sessionId = old.sessionId;
  if (typeof old.sourceMessageSequenceNum === "number")
    data.sourceMessageSequenceNum = old.sourceMessageSequenceNum;
  return data;
}

/** Applies one of Moe's changes; false when it is not made (the block changed since Moe read it, or is gone). */
export function applyMoeCanvasChange(e: CanvasBlockChangedPayload): boolean {
  return changeBlock(e).outcome === "applied";
}

/**
 * Applies one of Moe's changes and says what the page did (H4): applied, or skipped with why (the block is gone, it
 * changed since Moe read it, or the edit does not fit the block).
 */
export function changeBlock(e: CanvasBlockChangedPayload): MoeCanvasWord {
  const key = moeCanvasBatchKey(e);
  const store = useCanvasStore.getState();
  const batch = useMoeCanvasChanges.getState().batches[key] ?? {
    workspaceId: store.workspaceId,
    before: [],
    placed: [],
    applied: 0,
    skipped: 0,
    state: "open",
  };
  const block = store.blocks.find((b) => b.id === e.blockId);
  const skip = (reason: NonNullable<MoeCanvasWord["reason"]>): MoeCanvasWord => {
    putBatch(key, { ...batch, skipped: batch.skipped + 1 });
    return { outcome: "skipped", reason };
  };
  if (!block) return skip("gone");
  if (e.expectHash && blockHash(block) !== e.expectHash) return skip("changed");

  let updates: Partial<CanvasBlock> | null = null;
  if (e.action === "edit") {
    const data = editedData(block, e);
    if (!data) return skip("refused");
    updates = { data };
  } else if (e.action === "move") {
    const others = store.blocks.filter((b) => b.id !== block.id);
    const near = others.find((b) => b.id === e.nearBlockId) ?? null;
    updates = placeNear({ width: block.width, height: block.height }, others, near);
  }

  // The analyst's undo: one snapshot before the answer's first change, so one Undo reverts the answer.
  if (batch.applied === 0 && batch.before.length === 0) takeCanvasSnapshot();
  const before = batch.before.some((b) => b.id === block.id)
    ? batch.before
    : [...batch.before, JSON.parse(JSON.stringify(block)) as CanvasBlock];
  if (updates) store.updateBlock(block.id, updates);
  else store.removeBlock(block.id);
  putBatch(key, { ...batch, before, applied: batch.applied + 1, state: "open" });

  if (!useWorkspaceStore.getState().canvasVisible)
    useWorkspaceStore.getState().setCanvasVisible(true);
  if (updates) store.focusBlock(block.id);
  return { outcome: "applied" };
}

/** Undo: every block the answer changed goes back as it was before (removed ones come back), in one undo step. */
export function undoMoeCanvasChanges(key: string): void {
  const batch = useMoeCanvasChanges.getState().batches[key];
  const store = useCanvasStore.getState();
  if (!batch || batch.state !== "open" || !(batch.before.length || batch.placed.length)) return;
  if (batch.workspaceId !== store.workspaceId) return;
  takeCanvasSnapshot();
  if (batch.before.length) {
    const before = new Map(batch.before.map((b) => [b.id, b]));
    const present = new Set(store.blocks.map((b) => b.id));
    store.setBlocks([
      ...store.blocks.map((b) => before.get(b.id) ?? b),
      ...batch.before.filter((b) => !present.has(b.id)),
    ]);
  }
  // A placed chart goes through the canvas's own delete (it leaves a tombstone), so a reload does not bring it back.
  for (const id of batch.placed)
    if (useCanvasStore.getState().blocks.some((b) => b.id === id))
      useCanvasStore.getState().removeBlock(id);
  putBatch(key, { ...batch, state: "undone" });
}

/** A chart Moe drew from a table was placed: it joins its answer's batch, so the line under the answer offers Keep or Undo. */
export function recordMoePlacedChart(e: CanvasBlockSpawnedPayload): void {
  const key = moeCanvasBatchKey(e);
  const store = useCanvasStore.getState();
  const batch = useMoeCanvasChanges.getState().batches[key] ?? {
    workspaceId: store.workspaceId,
    before: [],
    placed: [],
    applied: 0,
    skipped: 0,
    state: "open" as const,
  };
  if (batch.placed.includes(e.blockId)) return;
  putBatch(key, { ...batch, placed: [...batch.placed, e.blockId], state: "open" });
}

export function keepMoeCanvasChanges(key: string): void {
  const batch = useMoeCanvasChanges.getState().batches[key];
  if (batch && batch.state === "open") putBatch(key, { ...batch, state: "kept" });
}
