"use client";

/**
 * Open as PPTX (founder decision, 24 Nov: work with Moe to get the deck, then convert it to PPTX to fine-tune it right
 * here): the deck's hero action, beside Present. The server converts the deck with the PPTX engine into a NEW .pptx
 * file in the same workspace, named "<deck>.pptx", that names the deck it came from; the file opens straight away in
 * the editor. The conversion is one way: the deck stays the sourced original.
 *
 * A PPTX made from this deck before is never overwritten without a word: the analyst chooses, in our own dialog,
 * between opening that file and making a fresh one from the deck as it is now (the one before stays as it was, its
 * own edits too). It costs nothing: no model is called.
 *
 * Only a deliberate click makes a file (walk 26 Nov: expanding the deck, or clicking near the tab's expand icon, left
 * a stray PPTX in the workspace). Entering or leaving full screen moves the whole page under a still pointer (the
 * header and sidebar come and go), so a click that lands here in the moment after was aimed at something else, and the
 * second click of a double-click (aimed at the expand icon) is never a request either: neither makes a file. A click
 * by keyboard (Enter or Space on the focused button) is always deliberate.
 */

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { FileOutput, Loader2 } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import { apiOpenAsPptx } from "@/lib/api-simpleslides";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

/** How long after full screen is entered or left a click here is taken as aimed at what was under it before. */
export const SETTLE_MS = 700;

/**
 * A click that is not a request for a file: the second (or later) click of a double-click, or a pointer click while
 * the page is still settling after full screen changed (`movedAt`, a Date.now() time). A keyboard click has detail 0.
 */
export function strayClick(detail: number, movedAt: number | null, now: number): boolean {
  if (detail > 1) return true;
  return detail > 0 && movedAt !== null && now - movedAt < SETTLE_MS;
}

/** Opens a document the server made in the editor (it may not be listed yet). */
async function openMade(documentId: string): Promise<boolean> {
  const opened = await useDocumentStore.getState().openCreatedDocument(documentId);
  if (opened) useWorkspaceStore.getState().setDocPanelOpen(true);
  return opened;
}

export function OpenAsPptx({
  fileId,
  disabled,
  beforeOpen,
  onStart,
  onError,
}: {
  fileId: string;
  disabled?: boolean;
  /** Anything the viewer must save first (words typed by hand), so the file is the deck as it is on screen. */
  beforeOpen?: () => Promise<void> | void;
  /** The conversion starts: the viewer clears an earlier line. */
  onStart?: () => void;
  /** The line the analyst reads when the file can't be made or opened. */
  onError: (line: string) => void;
}) {
  const [making, setMaking] = useState(false);
  const [existing, setExisting] = useState<{ documentId: string; title: string } | null>(null);
  // When full screen last changed: the page moved under the pointer then.
  const movedAt = useRef<number | null>(null);
  useEffect(
    () =>
      useWorkspaceStore.subscribe((s, before) => {
        if (s.fullScreenEditor !== before.fullScreenEditor) movedAt.current = Date.now();
      }),
    []
  );

  const run = async (fresh: boolean) => {
    if (making) return;
    setExisting(null);
    onStart?.();
    setMaking(true);
    try {
      await beforeOpen?.();
      const reply = await apiOpenAsPptx(fileId, fresh);
      if (!reply.made) {
        setExisting(reply.existing);
        return;
      }
      if (!(await openMade(reply.documentId)))
        onError(`${reply.title} was made; open it from the file list.`);
    } catch (err) {
      onError(
        err instanceof Error && err.message
          ? err.message
          : "The PPTX couldn't be made. Try again in a minute."
      );
    } finally {
      setMaking(false);
    }
  };

  const openExisting = async () => {
    const e = existing;
    setExisting(null);
    if (e && !(await openMade(e.documentId)))
      onError("That PPTX couldn't be opened. Make a fresh one from the deck.");
  };

  return (
    <>
      <Button
        type="button"
        size="xs"
        data-testid="simpleslides-open-pptx"
        disabled={disabled || making}
        aria-busy={making || undefined}
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          if (strayClick(e.detail, movedAt.current, Date.now())) return;
          void run(false);
        }}
      >
        {making ? (
          <Loader2 size={12} aria-hidden className="mr-1 animate-spin" />
        ) : (
          <FileOutput size={12} aria-hidden className="mr-1" />
        )}
        {making ? "Making the PPTX…" : "Open as PPTX"}
      </Button>
      <Dialog open={!!existing} onOpenChange={(next) => !next && setExisting(null)}>
        <DialogContent
          size="sm"
          className="max-w-[460px] top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
          data-testid="simpleslides-pptx-choice"
        >
          <DialogHeader>
            <DialogTitle>This deck has a PPTX already</DialogTitle>
            <DialogDescription>
              {`"${existing?.title ?? ""}" was made from this deck. Open it, or make a fresh PPTX from the deck as it is now. The one there stays as it is.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="simpleslides-pptx-choice-cancel"
              onClick={() => setExisting(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              data-testid="simpleslides-pptx-fresh"
              onClick={() => void run(true)}
            >
              Make a fresh PPTX from the current deck
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              data-testid="simpleslides-pptx-existing"
              onClick={() => void openExisting()}
            >
              Open the existing PPTX
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
