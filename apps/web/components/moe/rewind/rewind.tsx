"use client";

/**
 * "Roll back to here" (rewind) in the chat: the confirm dialog (our own, never window.confirm), and the strip that sits
 * where the rolled-back messages were. Joshua's decisions, 20 Oct: report changes and files Moe already made stay; a
 * file still being made keeps going and arrives in Files, and the strip says so; the Undo of each report change from the
 * rolled-back messages stays in the chat, in the strip ("Changes kept from rolled-back messages"). One verb on screen:
 * "Roll back" ("Undo roll back").
 */

import { useState } from "react";
import type { Filing } from "@simplesurface/shared";
import type { FilingState } from "@/components/moe/filing/types";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dot } from "@/components/moe/lead/parts";
import { LINK, QUIET } from "@/components/moe/lead/styles";
import { apiUndoFiling } from "@/lib/api-filing";
import { fileWords } from "@/components/moe/files/file-words";
import { isFromAnotherChat } from "@/components/moe/files/file-offer";
import type { FileFormat } from "@simplesurface/shared";
import type { SessionRewind } from "@/lib/sessions-api";

/** The most kept changes the dialog names before "and N more". */
const KEPT_NAMED = 3;

/** The dialog's words: the count is of the messages the analyst sees after the answer; `kept` names the simpledoc changes that stay. */
export function rewindDescription(count: number, kept: readonly string[] = []): string {
  const head = `The ${count} ${count === 1 ? "message" : "messages"} after this answer leave the chat, and Moe won't see them.`;
  if (kept.length === 0) {
    return `${head} Changes to the simpledoc and files Moe already made stay as they are.`;
  }
  const named = kept.slice(0, KEPT_NAMED).join("; ");
  const more = kept.length - KEPT_NAMED;
  return `${head} These stay: ${named}${more > 0 ? ` and ${more} more` : ""}. Files Moe already made stay too.`;
}

/**
 * The simpledoc changes made by the messages a roll back removes, in the words the strip shows after (`keptLine`): the
 * filed, not undone ones. Pass the messages after the answer being rolled back to.
 */
export function keptLinesFor(messages: readonly { filing?: FilingState }[]): string[] {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.filing?.kind !== "filed") continue;
    for (const f of [...(m.filing.earlier ?? []), m.filing.filing]) {
      if (f.undone || (f.entries.length === 0 && !f.line)) continue;
      lines.push(keptLine(f));
    }
  }
  return lines;
}

export function RewindDialog({
  count,
  kept,
  open,
  busy,
  onConfirm,
  onCancel,
}: {
  count: number;
  /** The simpledoc changes that stay (`keptLinesFor`); none: the general sentence. */
  kept?: readonly string[];
  open: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title="Roll back the chat to here?"
      description={rewindDescription(count, kept)}
      confirmLabel="Roll back"
      destructive={false}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
      testId="moe-rewind-dialog"
    />
  );
}

/** "Added to 2 · Market size" for a kept simpledoc change, from its first entry. */
function keptLine(filing: Filing): string {
  const first = filing.entries[0];
  if (!first) return "A simpledoc change";
  const more = filing.entries.length - 1;
  return `Added to ${first.where}${more > 0 ? ` and ${more} more` : ""}`;
}

function KeptFiling({ filing }: { filing: Filing }) {
  const [state, setState] = useState<"idle" | "busy" | "undone">(filing.undone ? "undone" : "idle");
  const [note, setNote] = useState<string | null>(null);
  const undo = async () => {
    setState("busy");
    setNote(null);
    try {
      const out = await apiUndoFiling(filing.id);
      if (out.ok) setState("undone");
      else {
        setState("idle");
        setNote(out.reason);
      }
    } catch {
      setState("idle");
      setNote("Couldn't take it back out. Try again.");
    }
  };
  return (
    <li data-testid="moe-rewind-kept-filing" className="min-w-0">
      {state === "undone" ? (
        <span>Taken back out of the simpledoc.</span>
      ) : (
        <>
          <span className="break-words">{keptLine(filing)}</span>
          <Dot />
          <button
            type="button"
            data-testid="moe-rewind-kept-undo"
            className={LINK}
            disabled={state === "busy"}
            onClick={() => void undo()}
          >
            Undo
          </button>
        </>
      )}
      {note ? (
        <div role="status" className="text-ink-medium">
          {note}
        </div>
      ) : null}
    </li>
  );
}

/** The plain name of a file being made: "slides", "a DOCX file". */
function fileName(format: string): string {
  try {
    return fileWords(format as FileFormat).thing;
  } catch {
    return "a file";
  }
}

/**
 * Where the rolled-back messages were: what happened, Undo roll back while nothing has been said since, the files still
 * being made, and the report changes kept from them with their Undo.
 */
export function RewindStrip({
  rewind,
  onUndoRewind,
  chatId,
  disabled,
}: {
  rewind: SessionRewind;
  onUndoRewind: (rewindId: string) => void;
  /** The chat shown: a report change made in another chat (copied in by a branch) is never undone from here. */
  chatId: string | null;
  /** Moe is answering: Undo roll back waits. */
  disabled: boolean;
}) {
  const n = rewind.messageCount;
  const kept = rewind.keptFilings.filter((f) => !isFromAnotherChat(f.threadId, chatId));
  return (
    <div
      data-testid="moe-rewind-strip"
      className={`${QUIET} grid gap-1 border-y border-dashed border-paper-parchment py-1.5`}
    >
      <div>
        <span>
          Rolled back · {n} {n === 1 ? "message" : "messages"} left the chat · simpledoc changes and
          files were kept
        </span>
        {rewind.canUndo ? (
          <>
            <Dot />
            <button
              type="button"
              data-testid="moe-rewind-undo"
              className={LINK}
              disabled={disabled}
              onClick={() => onUndoRewind(rewind.rewindId)}
            >
              Undo roll back
            </button>
          </>
        ) : null}
      </div>
      {rewind.filesInProgress.map((f) => (
        <div key={f.jobId} data-testid="moe-rewind-file-in-progress">
          {`Moe is still making ${fileName(f.format)}. It will arrive in Files.`}
        </div>
      ))}
      {kept.length ? (
        <div data-testid="moe-rewind-kept">
          <div className="text-ink-light">Changes kept from rolled-back messages</div>
          <ul className="grid gap-0.5">
            {kept.map((f) => (
              <KeptFiling key={f.id} filing={f} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
