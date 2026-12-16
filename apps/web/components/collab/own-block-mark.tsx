"use client";

/**
 * Collaboration V1 (K1 shell, K4 wired): on every block of the canvas, who made it and what you may do with it.
 * Mounted by BlockShell; renders nothing while the switch is off or the workspace is solo.
 *
 * - Your own block: your name, "Only you" or "Shared", the notes people left on it, and the owner's line when the
 *   owner took it off the workspace.
 * - Someone else's shared block: its author (or Moe, asked by its author), the notes on it, and the only things you
 *   may do with it: Note, Make a copy, Remove from my canvas (and the owner's Unshare). Trying to change its words
 *   says whose they are. When its author changes it (K5, live), it says so for a few seconds: "Priya edited" in place
 *   of the author chip, and an amber ring that fades.
 */

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { cn } from "@simplesurface/ui";
import { blockMadeByMoe, type SharedBlockEntry } from "@simplesurface/shared";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCollabTeam } from "@/lib/collab/people";
import { canEditHere, clockOf, entryOf, notesOn, useSharedStore } from "@/lib/collab/shared";
import { useCanvasLiveStore } from "@/lib/collab/live";
import { useCollab, type Collab } from "@/lib/collab/use-collab";
import { CollabAvatar, CollabPill } from "./parts";
import { personLabel } from "./canvas-overlay";

const EMPTY: SharedBlockEntry[] = [];
const link =
  "cursor-pointer border-0 bg-transparent p-0 text-[12px] font-medium text-kind-explore hover:underline";

export function OwnBlockMark({ blockId }: { blockId: string }) {
  const collab = useCollab();
  const team = useCollabTeam();
  if (!collab || !team) return null;
  return <Mark collab={collab} blockId={blockId} />;
}

function Mark({ collab, blockId }: { collab: Collab; blockId: string }) {
  const { t } = collab;
  const s = useSharedStore();
  const block = useCanvasStore((c) => c.blocks.find((b) => b.id === blockId) ?? null);
  const foreign = useCanvasStore((c) => c.foreignIds.includes(blockId));
  const flashBy = useCanvasLiveStore((l) => l.flash[blockId] ?? null);
  const [text, setText] = useState("");
  if (!block || !s.me) return null;
  const me = s.me;
  const entry = entryOf(s, blockId);
  const notes = entry ? notesOn(s, blockId) : EMPTY;
  const noting = s.noting === blockId;
  const refused = s.refused === blockId;
  const taken = !foreign ? s.takenBack.find((x) => x.blockId === blockId) : undefined;

  const authorId = foreign ? (entry?.authorId ?? block.author ?? "") : me.id;
  const authorName = foreign ? (entry?.authorName ?? "") : me.name;
  const who = personLabel(t, me.id, { id: authorId, name: authorName, here: entry?.authorHere });
  const byMoe = foreign && (block.ask?.by || blockMadeByMoe(block));

  const add = () => {
    void s.addNote(blockId, text);
    setText("");
    s.setNoting(null);
  };

  const actions: { key: string; label: string; run: () => void; bad?: boolean }[] = [];
  if (foreign) {
    actions.push({
      key: "note",
      label: t("note"),
      run: () => s.setNoting(noting ? null : blockId),
    });
    if (canEditHere(s))
      actions.push({ key: "copy", label: t("make_copy"), run: () => void s.copy(blockId) });
    actions.push({
      key: "remove",
      label: t("remove_from_canvas"),
      run: () => useCanvasStore.getState().removeBlock(blockId),
    });
    if (me.role === "owner" && entry)
      actions.push({
        key: "owner-unshare",
        label: t("unshare"),
        run: () => void s.unshare(blockId),
        bad: true,
      });
  }

  const below = foreign || notes.length > 0 || noting || !!taken;

  return (
    <>
      {foreign && flashBy !== null ? (
        <EditedFlash
          key={`${blockId}:${entry?.version ?? 0}`}
          label={t("edited_flash", { name: flashBy })}
        />
      ) : (
        <span
          data-testid={foreign ? "collab-author-mark" : "collab-own-mark"}
          className="pointer-events-none absolute -top-2.5 right-2 z-[11] inline-flex items-center gap-1 rounded-full border border-paper-parchment bg-paper-white py-px pl-0.5 pr-0.5 text-[11px] text-ink-medium"
        >
          {byMoe ? (
            <>
              <CollabAvatar id="moe" name="M" size="sm" />
              <span className="max-w-[160px] truncate pr-1">{t("moe_for", { name: who })}</span>
            </>
          ) : (
            <>
              <CollabAvatar id={authorId} name={authorName || who} size="sm" />
              <span data-testid="collab-author" className="max-w-[120px] truncate pr-1">
                {who}
              </span>
            </>
          )}
          {foreign ? null : (
            <CollabPill tone={entry ? "shared" : "mine"}>
              {entry ? t("shared") : t("only_you")}
            </CollabPill>
          )}
        </span>
      )}
      {below ? (
        // data-collab-footer: the canvas's Ask Moe box measures it and sits below it (S3).
        <div
          data-collab-footer=""
          className="nodrag nopan absolute left-0 right-0 top-full z-[11] mt-1.5 overflow-hidden rounded-md border border-paper-parchment bg-paper-white shadow-elevation-1"
        >
          {taken ? (
            <div className="mx-2.5 my-1.5 rounded-md bg-semantic-info/15 px-2 py-1.5 text-[12px] text-semantic-info">
              {t("owner_took", { name: taken.byName })}
            </div>
          ) : null}
          {refused ? (
            <div
              role="status"
              data-testid="collab-edit-refused"
              className="mx-2.5 my-1.5 rounded-md bg-semantic-error/10 px-2 py-1.5 text-[12px] text-semantic-error"
            >
              {t("edit_refused", { name: authorName })}
            </div>
          ) : null}
          {notes.length || noting ? (
            <NotesList
              collab={collab}
              blockId={blockId}
              notes={notes}
              me={me.id}
              canRemove={(n) => n.authorId === me.id || !foreign || me.role === "owner"}
            >
              {noting ? (
                <div className="flex gap-1.5">
                  <input
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- opened from the block's Note action to type in
                    autoFocus
                    aria-label={t("note")}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") add();
                      if (e.key === "Escape") s.setNoting(null);
                    }}
                    placeholder={t("note_shared")}
                    className="h-7 min-w-0 flex-1 rounded-md border border-paper-parchment bg-paper-white px-2 text-[12px] text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
                  />
                  <button
                    type="button"
                    onClick={add}
                    className="h-7 cursor-pointer rounded-md bg-accent-amber-muted px-2 text-[12px] font-semibold text-on-accent hover:bg-accent-amber-dark"
                  >
                    {t("note_add")}
                  </button>
                </div>
              ) : null}
            </NotesList>
          ) : null}
          {actions.length ? (
            <div className="flex flex-wrap items-center px-2.5 pb-1.5 pt-1 text-[12px]">
              {actions.map((a, i) => (
                <span key={a.key} className="inline-flex items-center">
                  {i ? <span className="mx-1 text-ink-light">·</span> : null}
                  <button
                    type="button"
                    data-testid={`collab-block-${a.key}`}
                    onClick={a.run}
                    className={cn(link, a.bad && "text-semantic-error")}
                  >
                    {a.label}
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Notes on a block: name, time, text, and the remove cross for the note's author, the block's, or the owner. */
function NotesList({
  collab,
  blockId,
  notes,
  me,
  canRemove,
  children,
}: {
  collab: Collab;
  blockId: string;
  notes: SharedBlockEntry[];
  me: string;
  canRemove: (n: SharedBlockEntry) => boolean;
  children?: React.ReactNode;
}) {
  const { t } = collab;
  const removeNote = useSharedStore((s) => s.removeNote);
  return (
    <div
      data-testid="collab-notes"
      className="flex flex-col gap-1.5 border-t border-paper-sand bg-paper-white px-2.5 py-1.5 first:border-t-0"
    >
      {notes.map((n) => {
        const name = personLabel(t, me, { id: n.authorId, name: n.authorName, here: n.authorHere });
        const d = n.block.data as { content?: string };
        return (
          <div
            key={n.blockId}
            className="flex items-start gap-1.5 text-[12px]"
            data-testid="collab-note"
          >
            <CollabAvatar id={n.authorId} name={n.authorName} size="sm" />
            <div className="min-w-0 flex-1">
              <b className="font-semibold">{name}</b>
              <span className="ml-1 text-ink-medium">{clockOf(n.sharedAt)}</span>
              <div>{d.content ?? ""}</div>
            </div>
            {canRemove(n) ? (
              <button
                type="button"
                aria-label={t("note_remove")}
                onClick={() => void removeNote(n.block.noteOn ?? blockId, n.blockId)}
                className="flex h-5 w-5 flex-none cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-semantic-error"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        );
      })}
      {children}
    </div>
  );
}

/** K5 — "Priya edited": the tag where the author chip sits, and an amber ring round the block that fades. */
function EditedFlash({ label }: { label: string }) {
  const [fading, setFading] = useState(false);
  useEffect(() => {
    // One paint at full strength first, so the fade has somewhere to start from.
    const id = window.setTimeout(() => setFading(true), 40);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <>
      <span
        aria-hidden
        data-testid="collab-edited-ring"
        className={cn(
          "pointer-events-none absolute -inset-1 z-[10] rounded-md ring-4 ring-accent-amber transition-opacity duration-[2600ms] ease-out motion-reduce:transition-none",
          fading ? "opacity-0 motion-reduce:opacity-100" : "opacity-100"
        )}
      />
      <span
        role="status"
        data-testid="collab-edited-tag"
        className="pointer-events-none absolute -top-2.5 right-2 z-[11] rounded-full bg-accent-amber-muted px-2 text-[11px] font-semibold leading-5 text-on-accent shadow-elevation-1"
      >
        {label}
      </span>
    </>
  );
}
