"use client";

import { useSyncExternalStore, useCallback } from "react";
import type { CanvasBlock, CanvasConnection } from "@simplesurface/shared";
import { useCanvasStore } from "./canvas-store";

interface Snapshot {
  blocks: CanvasBlock[];
  connections: CanvasConnection[];
}

const MAX_HISTORY = 50;

// Module-level singletons so every consumer (workspace page, topbar,
// keyboard shortcuts) shares one stack. Previously these were useRef,
// which gave each component its own history and left the topbar
// undo/redo buttons orphaned from the real stack.
const undoStack: Snapshot[] = [];
const redoStack: Snapshot[] = [];

// The stacks belong to exactly ONE workspace at a time. When the
// active workspace changes (navigate A → B, or the workspace page
// unmounts → remounts on a new id), the old workspace's snapshots are
// not merely irrelevant — applying one would write workspace A's
// blocks into workspace B's canvas, and the autosave debounce would
// then persist that corruption to B. So we hard-clear both stacks on
// every workspaceId transition. This makes cross-workspace undo
// impossible by construction and bounds history memory to a single
// canvas's ≤50 snapshots rather than accumulating one stack per
// workspace visited in a session.
let ownerWorkspaceId: string | null = useCanvasStore.getState().workspaceId;
useCanvasStore.subscribe((state) => {
  if (state.workspaceId !== ownerWorkspaceId) {
    ownerWorkspaceId = state.workspaceId;
    undoStack.length = 0;
    redoStack.length = 0;
    notify();
  }
});

// Minimal pub/sub so button disabled-state re-renders when the stacks change.
type Listener = () => void;
const listeners = new Set<Listener>();
function notify() {
  listeners.forEach((l) => l());
}
function subscribe(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
function getSnapshotState() {
  // useSyncExternalStore requires a stable reference when nothing changed;
  // we return a small frozen tuple recomputed only on change.
  return `${undoStack.length}:${redoStack.length}`;
}

function cloneState(): Snapshot {
  const { blocks, connections } = useCanvasStore.getState();
  return {
    blocks: JSON.parse(JSON.stringify(blocks)),
    connections: JSON.parse(JSON.stringify(connections)),
  };
}

export function takeCanvasSnapshot() {
  undoStack.push(cloneState());
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  notify();
}

function applySnapshot(snapshot: Snapshot) {
  const store = useCanvasStore.getState();
  store.setBlocks(snapshot.blocks);
  useCanvasStore.setState({ connections: snapshot.connections });
}

export function useCanvasHistory() {
  // Subscribe so disabled-state buttons re-render when stacks change.
  useSyncExternalStore(subscribe, getSnapshotState, getSnapshotState);

  const takeSnapshot = useCallback(takeCanvasSnapshot, []);

  const undo = useCallback(() => {
    const snapshot = undoStack.pop();
    if (!snapshot) return;
    redoStack.push(cloneState());
    applySnapshot(snapshot);
    notify();
  }, []);

  const redo = useCallback(() => {
    const snapshot = redoStack.pop();
    if (!snapshot) return;
    undoStack.push(cloneState());
    applySnapshot(snapshot);
    notify();
  }, []);

  const canUndo = undoStack.length > 0;
  const canRedo = redoStack.length > 0;

  return { takeSnapshot, undo, redo, canUndo, canRedo };
}
