"use client";

/**
 * PromptDialog — the one in-app replacement for `window.prompt`.
 *
 * House rule (Joshua, 2026-09-20): we use our own dialogs, never the
 * browser's. Same shell as ConfirmDialog and NewFolderDialog (the
 * shared Radix modal in `packages/ui`), so overlay, focus trap,
 * Escape and focus-return behave identically everywhere.
 *
 * It deliberately mirrors `window.prompt`'s contract so call sites
 * keep their existing semantics:
 *   - `onSubmit(value)` is the "OK" branch and can receive "" when
 *     `allowEmpty` is set (the link toolbars read "" as "unlink").
 *   - `onCancel()` is the "Cancel" branch — Escape, overlay click and
 *     the Cancel button all route here, and the caller does nothing.
 *   - `initialValue` prefills and the field is selected on open, so
 *     typing over it replaces the old value, as the native prompt did.
 *
 * The field is the first focusable element, so Radix's auto-focus
 * lands on it; Enter submits, which is why there is no <form>.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

export interface PromptDialogProps {
  open: boolean;
  /** Short, literal title — "Link". */
  title: string;
  /** Visible label for the single field. */
  label: string;
  /** Optional second line under the title. */
  description?: ReactNode;
  /** Prefilled value; the field is selected on open. */
  initialValue?: string;
  placeholder?: string;
  /** Label for the submit button. Default "Apply". */
  submitLabel?: string;
  cancelLabel?: string;
  /**
   * When true an empty value may be submitted — the caller decides
   * what "" means (the link toolbars remove the link). When false the
   * submit button stays disabled until something is typed.
   */
  allowEmpty?: boolean;
  maxLength?: number;
  /** The "OK" branch. Never called on cancel. */
  onSubmit: (value: string) => void;
  /** Escape, overlay click and Cancel all route here. */
  onCancel: () => void;
  /** Overrides the default `prompt-dialog` test id. */
  testId?: string;
}

export function PromptDialog({
  open,
  title,
  label,
  description,
  initialValue = "",
  placeholder,
  submitLabel = "Apply",
  cancelLabel = "Cancel",
  allowEmpty = false,
  maxLength = 2048,
  onSubmit,
  onCancel,
  testId = "prompt-dialog",
}: PromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  // Re-seed and select on every open. useRef + rAF rather than
  // autoFocus, matching NewFolderDialog (jsx-a11y/no-autofocus).
  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open, initialValue]);

  const canSubmit = allowEmpty || value.trim().length > 0;

  function handleSubmit() {
    if (!canSubmit) return;
    onSubmit(value.trim());
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        size="sm"
        className="max-w-[440px] top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        {...(description ? {} : { "aria-describedby": undefined })}
        data-testid={testId}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>

        <label className="block">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-light">
            {label}
          </span>
          <input
            ref={inputRef}
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={placeholder}
            maxLength={maxLength}
            data-testid={`${testId}-input`}
            className="mt-1 w-full rounded border border-paper-parchment bg-paper-cream px-3 py-2 text-sm text-ink-dark placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
          />
        </label>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={onCancel}
            data-testid={`${testId}-cancel`}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={!canSubmit}
            onClick={handleSubmit}
            data-testid={`${testId}-submit`}
          >
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
