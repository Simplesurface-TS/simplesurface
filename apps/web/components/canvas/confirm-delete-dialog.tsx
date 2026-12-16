"use client";

/**
 * Phase 8 / Inc 8.3 — confirm guard for bulk block deletion.
 *
 * Single-block deletes stay frictionless (instant + an Undo toast) —
 * a modal on every delete is noise. But destroying *many* blocks at
 * once is the genuinely surprising, costly action: an accidental
 * Backspace on a multi-selection (or Ctrl+A → Delete) can wipe a
 * canvas in one keystroke, and the undo toast auto-dismisses. So
 * deletes of ≥2 blocks pause for an explicit confirm.
 *
 * Controlled by the parent (canvas-area), which owns the single
 * dialog instance shared by both bulk-delete entry points: React
 * Flow's keyboard delete (via onBeforeDelete) and the multi-select
 * toolbar's trash button.
 */

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

interface ConfirmDeleteDialogProps {
  open: boolean;
  /** Number of blocks the confirmed action will delete (always ≥2). */
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDeleteDialog({
  open,
  count,
  onConfirm,
  onCancel,
}: ConfirmDeleteDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Radix fires onOpenChange(false) on Escape / overlay click —
        // treat any close-without-confirm as a cancel.
        if (!next) onCancel();
      }}
    >
      <DialogContent
        size="sm"
        className="max-w-[440px]"
        data-testid="confirm-delete-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>Delete {count} blocks?</DialogTitle>
          <DialogDescription>
            This removes {count} blocks from the canvas. You can bring them back with Undo (Ctrl+Z).
          </DialogDescription>
        </DialogHeader>

        <DialogFooter>
          {/* Radix auto-focuses the first focusable element — Cancel —
              which is the safe default for a destructive confirm. */}
          <Button variant="ghost" size="md" onClick={onCancel} data-testid="confirm-delete-cancel">
            Cancel
          </Button>
          <Button
            variant="danger"
            size="md"
            onClick={onConfirm}
            data-testid="confirm-delete-confirm"
          >
            Delete {count}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
