"use client";

/**
 * Phase 8 / Inc 8.3 — one delete path, one undo affordance.
 *
 * Before 8.3 the four canvas delete surfaces each rolled their own
 * removal + (inconsistent) undo feedback:
 *   - block-shell trash button → snapshot + "… — Ctrl+Z to undo" toast
 *   - block right-click menu   → snapshot + toast with an Undo action
 *   - multi-select toolbar     → snapshot only, NO undo toast
 *   - keyboard Delete/Backspace → snapshot only, NO undo toast
 * So deleting via the toolbar or the keyboard silently vanished blocks
 * with no recovery cue, while the other two prompted differently.
 *
 * This hook is the single executor every path now routes through:
 * snapshot (for Ctrl+Z) → remove from the store (removeBlock also
 * prunes connections referencing the block) → one consistent
 * "Deleted … — Undo" toast wired to the canvas history. The toast's
 * Undo action and Ctrl+Z hit the same stack.
 */

import { useCallback } from "react";

import { toast } from "@simplesurface/ui";

import { useCanvasStore } from "./canvas-store";
import { useCanvasHistory } from "./use-canvas-history";

const UNDO_TOAST_DURATION_MS = 6000;

function deletedLabel(count: number, label?: string): string {
  if (label) return label;
  return count === 1 ? "block" : `${count} blocks`;
}

export function useDeleteBlocks() {
  const removeBlock = useCanvasStore((s) => s.removeBlock);
  const { takeSnapshot, undo } = useCanvasHistory();

  // The shared undo toast. Exposed separately for the keyboard path:
  // React Flow's own deletion (gated by canvas-area's onBeforeDelete)
  // mutates the store via handleNodesChange, so that path takes its
  // own snapshot + removeBlock and only needs the toast wording to
  // match. Routing it through this one function keeps the copy and
  // the Undo wiring identical across every delete entry point.
  const notifyDeleted = useCallback(
    (count: number, label?: string, backOnShared = 0) => {
      if (count <= 0 && backOnShared <= 0) return;
      const sent = `${backOnShared} back on the Shared list`;
      // Someone else's shared blocks only go back to the Shared list: nothing was deleted, so there is nothing to undo.
      if (count <= 0) {
        toast(sent, { duration: UNDO_TOAST_DURATION_MS });
        return;
      }
      toast(`Deleted ${deletedLabel(count, label)}${backOnShared > 0 ? ` · ${sent}` : ""}`, {
        action: { label: "Undo", onClick: () => undo() },
        duration: UNDO_TOAST_DURATION_MS,
      });
    },
    [undo]
  );

  // The canonical delete: snapshot → remove each → toast. Used by the
  // explicit-UI paths (block-shell button, right-click menu, multi-
  // select toolbar). A no-op for an empty id list so callers don't
  // pollute the undo stack with an empty snapshot.
  const deleteBlocks = useCallback(
    (ids: string[], opts?: { label?: string }) => {
      if (ids.length === 0) return;
      // Read before removing: a colleague's shared block goes back to the Shared list (K4) and is not deleted.
      const foreign = new Set(useCanvasStore.getState().foreignIds);
      const backOnShared = ids.filter((id) => foreign.has(id)).length;
      takeSnapshot();
      for (const id of ids) removeBlock(id);
      notifyDeleted(ids.length - backOnShared, opts?.label, backOnShared);
    },
    [removeBlock, takeSnapshot, notifyDeleted]
  );

  return { deleteBlocks, notifyDeleted };
}
