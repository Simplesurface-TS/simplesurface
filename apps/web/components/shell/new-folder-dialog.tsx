"use client";

/**
 * NewFolderDialog — 2026-05-21 polish.
 *
 * Replaces the legacy `window.prompt("Folder name:")` at
 * app-sidebar.tsx:1075. The native browser modal looks off-brand
 * against the editorial design language (Joshua's QA call), and Radix
 * Dialog already powers DeleteExpertConfirmDialog / SaveTemplateModal
 * so we stay consistent.
 *
 * Parent owns the open state. Submit returns the trimmed name via
 * onCreate; the parent calls the createFolder API + closes the
 * dialog. Empty / whitespace-only names disable the Create button
 * (matches the prior prompt() behavior: a "Cancel" or empty input
 * was treated as no-op).
 *
 * a11y: input focus is owned by Radix Dialog's first-focusable auto-
 * focus + `autoFocus` here lifts to the field rather than the Cancel
 * button. Enter submits when the input is non-empty. Escape closes
 * via Radix's built-in handler.
 */

import { useEffect, useRef, useState } from "react";
import { returnFocusOnClose } from "@/lib/return-focus";

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

interface NewFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the trimmed folder name when the user clicks Create / hits Enter. */
  onCreate: (name: string) => void | Promise<void>;
  /** The element that opened it, focused again on close (walk H5). */
  returnFocusTo?: () => HTMLElement | null | undefined;
}

export function NewFolderDialog({
  open,
  onOpenChange,
  onCreate,
  returnFocusTo,
}: NewFolderDialogProps) {
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the field + focus the input every time the dialog opens.
  // useRef + rAF is the a11y-preferred pattern over autoFocus per
  // jsx-a11y/no-autofocus (matches the SortableFolderRow rename
  // focus pattern in app-sidebar.tsx).
  useEffect(() => {
    if (open) {
      setName("");
      setSubmitting(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const trimmed = name.trim();
  const canSubmit = trimmed.length > 0 && !submitting;

  async function handleSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await onCreate(trimmed);
    } finally {
      // Parent decides whether to close; submitting toggles back so
      // the dialog re-enables if the parent keeps it open (e.g. on
      // network error + retry).
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        className="max-w-[440px]"
        data-testid="new-folder-dialog"
        // Walk H6 — the title and the field say it all; no description to point at.
        aria-describedby={undefined}
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
        // Same event-isolation guard DeleteExpertConfirmDialog uses —
        // the dialog may be mounted inside a clickable parent (the
        // sidebar header is hover-revealed, not directly clickable,
        // but cheap insurance).
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>New folder</DialogTitle>
        </DialogHeader>

        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSubmit) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="Folder name"
          data-testid="new-folder-name-input"
          maxLength={100}
          className="w-full rounded border border-paper-parchment px-3 py-2 text-sm text-ink-black placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
        />

        <DialogFooter>
          <Button variant="ghost" size="md" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
            data-testid="new-folder-submit"
          >
            {submitting ? "Creating…" : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
