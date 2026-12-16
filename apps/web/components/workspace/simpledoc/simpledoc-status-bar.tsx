"use client";

import type { Editor } from "@tiptap/react";
import { useState } from "react";
import { AlertTriangle, Check, CloudOff, Loader2 } from "lucide-react";
import { FilingStatus } from "./filing-status";
import { useDocStats } from "./doc-stats";
import { SimpleDocVersions } from "./simpledoc-versions";
import { CollabCheckoutBar } from "@/components/collab/checkout-bar";
import { useMyCollab } from "@/lib/collab/people";
import { useCollabEnabled } from "@/lib/collab/use-collab";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/** `refused`: the server would not take this browser's latest changes (use-collab-save-state.ts). */
export type SaveState = "connecting" | "saved" | "saving" | "offline" | "refused";
/** What the bar shows: the save state, or "loading" while the document has not arrived yet. */
type BarState = SaveState | "loading";

export interface Collaborator {
  clientId: number;
  name: string;
  color: string;
}

// The bar as a whole is ink-light. Anything that is not the steady "Saved" state needs to read as a state the
// analyst should notice: offline carries the warning tone, and work-in-progress is lifted to ink-medium so it
// separates from the word count beside it.
const SAVE_COPY: Record<BarState, { label: string; icon: React.ReactNode; tone: string }> = {
  loading: {
    label: "Loading…",
    icon: <Loader2 size={11} className="animate-spin" />,
    tone: "text-ink-medium",
  },
  connecting: {
    label: "Connecting…",
    icon: <Loader2 size={11} className="animate-spin" />,
    tone: "text-ink-medium",
  },
  saving: {
    label: "Saving…",
    icon: <Loader2 size={11} className="animate-spin" />,
    tone: "text-ink-medium",
  },
  saved: { label: "Saved", icon: <Check size={11} />, tone: "" },
  offline: {
    label: "Offline — changes saved on this device",
    icon: <CloudOff size={11} />,
    tone: "text-semantic-warning",
  },
  refused: {
    label: "Not saved",
    icon: <AlertTriangle size={11} />,
    tone: "text-semantic-warning",
  },
};

/**
 * Foot of the editor: live word count (@simplesurface/simpledoc `wordCount`, as Moe counts the report),
 * the sync/save state derived from the Hocuspocus provider, and the
 * other people currently in the document. While the document is still
 * loading it says so instead: no word count, and the provider's sync
 * handshake is not shown as a save (only "Offline" still shows).
 */
export function SimpleDocStatusBar({
  editor,
  loading,
  saveState,
  collaborators,
  readOnly,
  documentId,
  title,
  onDiscard,
}: {
  editor: Editor | null;
  loading: boolean;
  saveState: SaveState;
  collaborators: Collaborator[];
  readOnly: boolean;
  /** Shows the version list (a restore needs edit rights). */
  documentId?: string;
  /** The simpledoc's title, for the check-in dialog. */
  title?: string;
  /** Throws away the changes the server refused (they live on this device only). */
  onDiscard?: () => void;
}) {
  // K7 — check-out: a read-only simpledoc (someone else holds it, or nobody does) still lists its versions; the owner
  // restores one even then, as the spec has it.
  const myRole = useMyCollab(useCollabEnabled()).role;
  const owner = myRole === "owner";
  const viewer = myRole === "view";
  // The same counter Moe's lines about the simpledoc use, worked out once typing pauses (./doc-stats.ts).
  const words = useDocStats(editor)?.words ?? 0;

  const state: BarState =
    loading && saveState !== "offline" && saveState !== "refused" ? "loading" : saveState;
  const save = SAVE_COPY[state];

  return (
    <>
      {/* K7 — collaboration: check-out (switch on, more than one person). Nothing while off. */}
      {saveState === "refused" && <NotSavedLine canCheckOut={!viewer} onDiscard={onDiscard} />}
      {documentId && <CollabCheckoutBar documentId={documentId} docTitle={title} />}
      <div className="flex h-8 shrink-0 items-center justify-between border-t border-paper-parchment bg-paper-white px-4 text-[11px] text-ink-light">
        <div className="flex items-center gap-3">
          {!loading && <span>{words === 1 ? "1 word" : `${words} words`}</span>}
          {readOnly && <span className="text-accent-amber-dark">View only</span>}
          <FilingStatus editor={editor} readOnly={readOnly} />
          {!loading && documentId && (!readOnly || owner) && (
            <SimpleDocVersions documentId={documentId} />
          )}
        </div>
        <div className="flex items-center gap-3">
          {collaborators.length > 0 && (
            <div className="flex items-center -space-x-1.5" aria-label="People in this simpledoc">
              {collaborators.slice(0, 5).map((c) => (
                <span
                  key={c.clientId}
                  title={c.name}
                  className="flex h-4 w-4 items-center justify-center rounded-full border border-paper-white text-[8px] font-semibold text-paper-white"
                  style={{ backgroundColor: c.color }}
                >
                  {c.name.trim().charAt(0).toUpperCase() || "?"}
                </span>
              ))}
              {collaborators.length > 5 && (
                <span className="pl-2">+{collaborators.length - 5}</span>
              )}
            </div>
          )}
          <span
            className={`flex items-center gap-1 ${save.tone}`}
            data-testid="simpledoc-save-state"
            data-state={state}
          >
            {save.icon}
            {save.label}
          </span>
        </div>
      </div>
    </>
  );
}

/**
 * Live, 17 Nov — the server would not take this person's latest changes: they may only read this simpledoc now. Said
 * plainly, with what they can do about it. The words stay on this device (and replay into the simpledoc once they
 * hold the check-out) until they discard them; nothing is thrown away without asking.
 */
function NotSavedLine({
  canCheckOut,
  onDiscard,
}: {
  canCheckOut: boolean;
  onDiscard?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div
      role="alert"
      data-testid="simpledoc-not-saved"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-semantic-warning/30 bg-semantic-warning/10 px-4 py-1.5 text-[12px] text-ink-dark"
    >
      <AlertTriangle size={13} className="shrink-0 text-semantic-warning" aria-hidden />
      <span className="min-w-[200px] flex-1">
        {canCheckOut
          ? "Not saved. Check out to edit: your latest changes are kept on this device only, and are saved when you check it out."
          : "Not saved. You can view this simpledoc but not edit it: your latest changes are kept on this device only."}
      </span>
      {onDiscard && (
        <button
          type="button"
          data-testid="simpledoc-discard-unsaved"
          onClick={() => setConfirming(true)}
          className="rounded-md border border-paper-parchment bg-paper-white px-2 py-0.5 text-[12px] font-medium text-ink-dark transition-colors hover:border-ink-light"
        >
          Discard my changes
        </button>
      )}
      {onDiscard && (
        <ConfirmDialog
          open={confirming}
          title="Discard unsaved changes"
          description="They were never saved, so no one else has seen them. The simpledoc goes back to what is saved."
          confirmLabel="Discard"
          destructive
          onConfirm={() => {
            setConfirming(false);
            onDiscard();
          }}
          onCancel={() => setConfirming(false)}
          testId="simpledoc-discard-confirm"
        />
      )}
    </div>
  );
}
