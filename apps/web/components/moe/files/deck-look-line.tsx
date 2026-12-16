"use client";

/**
 * Looks (S5): a built simpleslides deck's look on its file card: "Look: Classic · Change look". Change look opens the
 * look gallery and redraws the deck in the look picked, with the same code-only change the editor's Look menu makes
 * (`PATCH /documents/:id/simpleslides { op: "look" }`, a version of its own); its line says what was done. An editor
 * open on the deck reads it again.
 *
 * Shown only when there is a choice (more than one look) and the deck can be read; a deck made before editing (v1)
 * shows its look with the reason it can't be changed instead of the link.
 */

import { useEffect, useRef, useState } from "react";
import { simpleDeckEditable } from "@simplesurface/shared";
import { LINK } from "@/components/moe/lead/styles";
import { LookGallery, LookSwatches } from "@/components/simpleslides/look-gallery";
import {
  apiReadDeck,
  apiSlideLooks,
  apiSlidesOp,
  refusalOf,
  useSlidesLines,
} from "@/lib/api-simpleslides";
import {
  DEFAULT_LOOK,
  lookName,
  withLookListed,
  withWorkspaceLooks,
  type LookSummary,
} from "@/lib/looks";
import { apiWorkspaceLooks } from "@/lib/api-workspace-looks";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

type Read = { look: string; version: number; editable: boolean };

export function DeckLookLine({
  documentId,
  onChanged,
}: {
  documentId: string;
  /** The deck was drawn again in the look picked (the card's pages are then read again). */
  onChanged?: () => void;
}) {
  const t = useSlidesLines();
  const [looks, setLooks] = useState<LookSummary[]>([]);
  const [deck, setDeck] = useState<Read | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const change = useRef<HTMLButtonElement>(null);
  // Looks S7: the open workspace (the deck's), whose own looks are listed and whose templates can become one.
  const workspaceId = useDocumentStore((st) => st.workspaceId);

  useEffect(() => {
    let live = true;
    void Promise.all([
      apiSlideLooks(),
      apiReadDeck(documentId).catch(() => null),
      workspaceId
        ? apiWorkspaceLooks(workspaceId).then(
            (w) => w.looks,
            () => []
          )
        : [],
    ]).then(([l, r, own]) => {
      if (!live) return;
      setLooks(withWorkspaceLooks(l, own));
      if (r)
        setDeck({
          look: r.deck.theme || DEFAULT_LOOK,
          version: r.version,
          editable: r.deck.v === 2 && simpleDeckEditable(r.deck),
        });
    });
    return () => {
      live = false;
    };
  }, [documentId, workspaceId]);

  if (!deck || looks.length < 2) return null;
  const now = looks.find((l) => l.id === deck.look);

  const pick = async (look: string) => {
    if (look === deck.look || busy) return;
    setBusy(true);
    setLine(null);
    try {
      const reply = await apiSlidesOp(documentId, { op: "look", look, version: deck.version });
      setDeck({ ...deck, look: reply.deck?.theme || look, version: reply.version });
      setLine(reply.line);
      onChanged?.();
      try {
        useWorkspaceStore.getState().bumpDocReloadKey(documentId);
      } catch {
        // No workspace page: nothing open to read it again.
      }
    } catch (err) {
      setLine(refusalOf(err).message ?? t("save_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="moe-file-card-look" className="grid gap-0.5">
      <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-medium">
        <span className="flex items-center gap-1.5">
          {t("look")}: {now ? <LookSwatches look={now} className="h-2 w-6" /> : null}
          <span data-testid="moe-file-card-look-name" className="text-ink-dark">
            {lookName(looks, deck.look)}
          </span>
        </span>
        {deck.editable ? (
          <>
            <span aria-hidden="true">·</span>
            <button
              ref={change}
              type="button"
              data-testid="moe-file-card-look-change"
              className={LINK}
              disabled={busy}
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              {t("look_change_deck")}
            </button>
          </>
        ) : (
          <span data-testid="moe-file-card-look-v1" className="text-ink-light">
            {t("look_v1")}
          </span>
        )}
      </p>
      {line ? (
        <p
          role="status"
          data-testid="moe-file-card-look-line"
          className="text-[12.5px] text-ink-medium"
        >
          {line}
        </p>
      ) : null}
      <LookGallery
        open={open}
        onOpenChange={setOpen}
        looks={looks}
        current={deck.look}
        onPick={(id) => void pick(id)}
        busy={busy}
        returnFocusTo={() => change.current}
        template={
          workspaceId
            ? {
                workspaceId,
                onLook: (l) => setLooks((was) => withLookListed(was, l)),
              }
            : undefined
        }
        testId="moe-file-card-look-gallery"
      />
    </div>
  );
}
