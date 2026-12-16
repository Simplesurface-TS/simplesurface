"use client";

/**
 * A name in a small dialog: renaming a workspace (switcher, All workspaces) or a folder. Same shell as
 * NewFolderDialog. Enter saves, Escape cancels; the parent closes it once the save has gone through, and keeps
 * it open (with what was typed) if it failed.
 */

import { useEffect, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import { WORKSPACE_ACTION_COPY } from "@/lib/home/home-copy";
import { returnFocusOnClose } from "@/lib/return-focus";

export function NameDialog({
  open,
  onOpenChange,
  title,
  label,
  initialName,
  onSave,
  testId = "name-dialog",
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  initialName: string;
  onSave: (name: string) => void | Promise<void>;
  testId?: string;
  /** The element that opened it, focused again on close (review N-5). */
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setSaving(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [open, initialName]);

  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && trimmed !== initialName.trim() && !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave(trimmed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        className="max-w-[440px]"
        data-testid={testId}
        aria-describedby={undefined}
        onClick={(e) => e.stopPropagation()}
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <input
          ref={inputRef}
          type="text"
          value={name}
          aria-label={label}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSave) {
              e.preventDefault();
              void save();
            }
          }}
          maxLength={200}
          data-testid={`${testId}-input`}
          className="w-full rounded border border-paper-parchment bg-paper-white px-3 py-2 text-sm text-ink-black placeholder:text-ink-light focus:border-accent-amber focus:outline-none"
        />
        <DialogFooter>
          <Button variant="ghost" size="md" onClick={() => onOpenChange(false)}>
            {WORKSPACE_ACTION_COPY.cancel}
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!canSave}
            onClick={() => void save()}
            data-testid={`${testId}-save`}
          >
            {saving ? WORKSPACE_ACTION_COPY.saving : WORKSPACE_ACTION_COPY.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
