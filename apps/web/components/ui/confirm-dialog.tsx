"use client";

/**
 * ConfirmDialog — the one in-app replacement for `window.confirm`.
 *
 * House rule (Joshua, 2026-09-20): we use our own dialogs, never the
 * browser's. This generalises the shape already proven by
 * `canvas/confirm-delete-dialog.tsx` and the share dialog's revoke
 * guard, so every remaining `window.confirm` site gets the same
 * overlay, focus trap, Escape handling and focus return for free —
 * all of which come from the shared Radix shell in `packages/ui`
 * (`modal.tsx`).
 *
 * Behaviour, fixed for every caller:
 *   - Escape, an overlay click and Cancel all mean "don't do it"
 *     (Radix funnels all three through `onOpenChange(false)`).
 *   - Cancel is the first focusable element, so Radix's auto-focus
 *     lands there — the safe default for a destructive action.
 *   - Focus returns to whatever opened the dialog on close (Radix).
 *   - `destructive` (default true) paints the action button with the
 *     app's danger styling so it reads differently from Cancel.
 *
 * The parent owns `open` and both callbacks; there is deliberately no
 * promise-based global confirm service — controlled state at the call
 * site keeps the data flow readable and matches the rest of the app.
 */

import type { ReactNode } from "react";
import { returnFocusOnClose } from "@/lib/return-focus";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

export interface ConfirmDialogProps {
  open: boolean;
  /** Short, literal title — "Delete folder", not "Are you sure?". */
  title: string;
  /** Optional second line: what actually happens, in plain words. */
  description?: ReactNode;
  /** Label for the action button; says what it does ("Delete folder"). */
  confirmLabel: string;
  cancelLabel?: string;
  /** Danger styling on the action button. Default true. */
  destructive?: boolean;
  /** Disables both buttons while the action is in flight. */
  busy?: boolean;
  onConfirm: () => void;
  /** Escape, overlay click and Cancel all route here. */
  onCancel: () => void;
  /** Overrides the default `confirm-dialog` test id. */
  testId?: string;
  /**
   * The element that opened it, focused again on close. Needed when it is opened from state (a menu item)
   * rather than a trigger Radix knows about (review N-5).
   */
  returnFocusTo?: () => HTMLElement | null | undefined;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = true,
  busy = false,
  onConfirm,
  onCancel,
  testId = "confirm-dialog",
  returnFocusTo,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        size="sm"
        // Capped two rems clear of both edges and scrolling inside that
        // cap, so a long title still fits a 700px-tall window (same fix
        // as the Create-slides dialog, S4 D17).
        className="max-w-[440px] top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
        // The dialog can be mounted inside a clickable row (sidebar
        // folder, admin table row) — don't let the click bubble.
        onClick={(e) => e.stopPropagation()}
        // With no description there is no element for Radix's default
        // `aria-describedby` to point at, so clear the attribute
        // (same guard the share dialog uses). With one, leave Radix's
        // default alone so the description is announced.
        {...(description ? {} : { "aria-describedby": undefined })}
        data-testid={testId}
        onCloseAutoFocus={returnFocusTo ? returnFocusOnClose(returnFocusTo) : undefined}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>

        <DialogFooter>
          {/* First focusable element — Radix auto-focuses it. */}
          <Button
            type="button"
            variant="ghost"
            size="md"
            disabled={busy}
            onClick={onCancel}
            data-testid={`${testId}-cancel`}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={destructive ? "danger" : "primary"}
            size="md"
            disabled={busy}
            onClick={onConfirm}
            data-testid={`${testId}-confirm`}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
