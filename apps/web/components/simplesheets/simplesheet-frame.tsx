"use client";

/**
 * A simplesheet in the document panel (simplesheets phase 1): a marker in the document tab strip that says it is one
 * (the reason on hover) and opens its Versions. The versions list is every file's (components/simpleslides/versions-panel,
 * GET /documents/:id/file/versions): newest first, who and why, Restore (the holder, the owner, or anyone in a
 * workspace of one; our own dialog). Restoring saves a new version and erases none; the editor then opens again on it.
 * Check-out is the shared bar above (components/collab/checkout-bar.tsx), as for every stored file.
 *
 * Words: the file's kind and the restore dialog's body are copy:simplesheet.WEB; the rest of the list is the one
 * lifecycle's (copy:slides.CHANGE_LINES).
 */

import { useCallback, useState, type ReactNode } from "react";
import { History } from "lucide-react";
import { Button } from "@simplesurface/ui";
import { VersionsPanel } from "@/components/simpleslides/versions-panel";
import { DocHeaderActions } from "@/components/workspace/doc-header-actions";
import { refusalOf, useSlidesLines, type SlidesT } from "@/lib/api-simpleslides";
import { useSheetLines } from "@/lib/api-simplesheets";
import { useMyCollab } from "@/lib/collab/people";
import { clockOf, leaseOf, useWorkspaceLeases } from "@/lib/collab/leases";
import { useCollab, useCollabEnabled } from "@/lib/collab/use-collab";

export function SimplesheetFrame({
  documentId,
  isHidden = false,
  children,
}: {
  documentId: string;
  /** A tab not on screen: its buttons stay out of the tab strip. */
  isHidden?: boolean;
  /** The editor; `reload` changes when a restore means it must open again. */
  children: (reload: number) => ReactNode;
}) {
  const sheetT = useSheetLines();
  const slidesT = useSlidesLines();
  // The list's words are the lifecycle's; where they name the file, the sheet's.
  const t: SlidesT = (id, vars) =>
    id === "restore_body" ? sheetT("restore_body", vars) : slidesT(id, vars);

  const collab = useCollab();
  const on = useCollabEnabled();
  const mine = useMyCollab(on);
  const leases = useWorkspaceLeases(mine.workspaceId, on && mine.team);
  const lease = leaseOf(leases, documentId);
  const held = !!lease && !!leases?.me && lease.holderId === leases.me;
  const someoneElse = mine.team && !!lease && !held;
  const canRestore =
    mine.role !== "view" && !someoneElse && (mine.role === "owner" || held || !mine.team);

  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);

  /** A refusal in the analyst's words: who holds it, the API's line, or a plain one. */
  const refusalText = useCallback(
    (err: unknown) => {
      const r = refusalOf(err);
      const l = (err as { body?: { lease?: { holderName: string; acquiredAt: string } } } | null)
        ?.body?.lease;
      if (r.line === "holder" && collab && l)
        return { text: collab.t("holder", { name: l.holderName, time: clockOf(l.acquiredAt) }) };
      return { text: r.message ?? sheetT("undo_failed") };
    },
    [collab, sheetT]
  );

  return (
    <div data-testid="simplesheet-frame" className="flex min-h-0 flex-1 flex-col">
      {/* What it is and its Versions sit at the right end of the document tab strip (doc-header-actions.tsx) instead
          of on a bar of their own, so the sheet starts a row higher. */}
      <DocHeaderActions active={!isHidden}>
        <span
          data-testid="simplesheet-bar"
          className="flex shrink-0 items-center gap-1.5 text-[12px] text-ink-medium"
        >
          <span
            data-testid="simplesheet-kind"
            title={sheetT("marker_title")}
            className="font-medium text-ink-dark"
          >
            {sheetT("marker")}
          </span>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-testid="simplesheet-versions-toggle"
            aria-pressed={open}
            onClick={() => setOpen((o) => !o)}
          >
            <History size={12} aria-hidden className="mr-1" />
            {t("versions")}
          </Button>
        </span>
      </DocHeaderActions>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {children(reload)}
        {open ? (
          <VersionsPanel
            documentId={documentId}
            t={t}
            canRestore={canRestore}
            previewing={null}
            onRestored={() => setReload((n) => n + 1)}
            refusalText={refusalText}
            onClose={() => setOpen(false)}
            reloadKey={reload}
            docked={false}
          />
        ) : null}
      </div>
    </div>
  );
}
