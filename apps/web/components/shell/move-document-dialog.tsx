"use client";

/**
 * Home v3 round 2 — a sidebar document's "Move to…": pick another workspace and the document moves there
 * (lib/move-document.ts). It replaces dragging a document onto another workspace in the old sidebar list.
 */

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  toast,
} from "@simplesurface/ui";
import { useCommandsStore } from "@/lib/commands-store";
import { MOVE_DOCUMENT_COPY } from "@/lib/home/home-copy";
import { recentWorkspaces } from "@/lib/home/home-chips";
import { distinctWorkspaceLabels } from "@/lib/home/workspace-labels";
import { moveDocumentToWorkspace, type MovedDocument } from "@/lib/move-document";
import { CloseButton } from "@/components/ui/close-button";
import { returnFocusOnClose } from "@/lib/return-focus";

export function MoveDocumentDialog({
  doc,
  onClose,
  returnFocusTo,
}: {
  /** The document to move; null when the dialog is closed. */
  doc: MovedDocument | null;
  onClose: () => void;
  /** The row's ⋯ button, focused again on close (review N-5). */
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const workspaces = useCommandsStore((s) => s.workspaces);
  const [busy, setBusy] = useState<string | null>(null);
  const open = doc !== null;

  useEffect(() => {
    if (open) void useCommandsStore.getState().invalidateWorkspaces();
  }, [open]);

  // Every other active workspace, most recently active first.
  const targets = recentWorkspaces(workspaces, workspaces.length).filter(
    (w) => w.id !== doc?.sourceWorkspaceId
  );
  const labels = distinctWorkspaceLabels(targets);

  const move = async (targetId: string, targetLabel: string) => {
    if (!doc || busy) return;
    setBusy(targetId);
    try {
      await moveDocumentToWorkspace(doc, targetId);
      toast(MOVE_DOCUMENT_COPY.moved(doc.title, targetLabel));
      onClose();
    } catch {
      toast(MOVE_DOCUMENT_COPY.failed);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-md p-5 focus:outline-none"
        data-testid="move-document-dialog"
        onCloseAutoFocus={returnFocusOnClose(returnFocusTo)}
      >
        <DialogHeader className="mb-3">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle className="min-w-0 truncate text-[17px]">
              {MOVE_DOCUMENT_COPY.title(doc?.title ?? "")}
            </DialogTitle>
            <DialogClose asChild>
              <CloseButton />
            </DialogClose>
          </div>
          <DialogDescription className="text-[13px]">
            {MOVE_DOCUMENT_COPY.description}
          </DialogDescription>
        </DialogHeader>
        {targets.length === 0 ? (
          <p className="py-4 text-[13px] text-ink-light">{MOVE_DOCUMENT_COPY.empty}</p>
        ) : (
          <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto">
            {targets.map((w) => {
              const label = labels.get(w.id) ?? w.name;
              return (
                <li key={w.id}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void move(w.id, label)}
                    className="flex w-full items-center gap-3 rounded-[6px] px-3 py-2.5 text-left text-[13.5px] text-ink-black transition-colors hover:bg-paper-sand/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {busy === w.id ? (
                      <Loader2 size={14} className="animate-spin text-ink-light" aria-hidden />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
