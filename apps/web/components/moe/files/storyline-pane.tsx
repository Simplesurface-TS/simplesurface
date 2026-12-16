"use client";

/**
 * 3.5.16: a long deck's storyline, beside the chat. A deck of 13 slides or more shows its outline section by section on
 * its card in the chat; "Open the storyline" opens the whole outline here: every row, section by section, numbered as
 * the deck will be, with its openers and its summary. The analyst edits it as on the card (retitle, reorder, remove:
 * the card's own saves, so the chat card, Make and Moe read the same rows), and Moe changes it by offering a new card,
 * which this pane then follows. A colleague in the workspace sees it as it stands and cannot change it (the server
 * refuses their save too: storyline_theirs).
 */

import { useEffect } from "react";
import { useFileJobsStore, outlineShown, thesisShown } from "@/lib/file-jobs-store";
import { useStorylineStore } from "@/lib/storyline-store";
import { CloseButton } from "@/components/ui/close-button";
import { OutlineCard } from "./outline-card";
import { STORYLINE_WORDS } from "./outline-words";

export function StorylinePane() {
  const open = useStorylineStore((s) => s.open);
  const close = useStorylineStore((s) => s.close);
  const entry = useFileJobsStore((s) => (open ? s.offers[open.offerId] : undefined));
  const setRowTitle = useFileJobsStore((s) => s.setRowTitle);
  const removeRow = useFileJobsStore((s) => s.removeRow);
  const moveRow = useFileJobsStore((s) => s.moveRow);
  const offer = entry?.offer;
  // Escape closes the pane, as it closes the other panes beside the chat.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);
  if (!open || !offer?.outline) return null;
  const theirs = offer.viewerOwns === false;
  const closed = offer.status !== "open";
  const rows = outlineShown(entry);
  return (
    <aside
      data-testid="storyline-pane"
      aria-label={STORYLINE_WORDS.title}
      className="flex w-[420px] min-w-[320px] max-w-[45vw] shrink-0 flex-col overflow-hidden border-r border-paper-parchment bg-paper-white"
    >
      <header className="flex items-center justify-between gap-2 border-b border-paper-parchment px-4 py-2">
        <h2 className="min-w-0 truncate text-[13px] font-medium text-ink-dark">
          {STORYLINE_WORDS.title} · {offer.title ?? offer.documentTitle}
        </h2>
        <CloseButton onClick={close} label={STORYLINE_WORDS.close} />
      </header>
      <div className="grid flex-1 content-start gap-2 overflow-y-auto px-4 py-3 text-[13px]">
        <p data-testid="storyline-pane-line" className="text-[12.5px] text-ink-medium">
          {closed && offer.status === "replaced"
            ? STORYLINE_WORDS.replaced
            : theirs
              ? STORYLINE_WORDS.theirs
              : STORYLINE_WORDS.edit}
        </p>
        <OutlineCard
          rows={rows}
          {...(offer.thesis ? { thesis: thesisShown(entry) } : {})}
          awaiting={!!offer.firstOutline}
          // A colleague sees it; a card that was started or replaced is no longer edited here.
          disabled={theirs || closed || !!entry?.starting}
          full
          deckMax={offer.deckMax}
          sectionsAsked={!!offer.sectionsAsked}
          onTitle={(rowId, t) => setRowTitle(open.offerId, rowId, t)}
          onRemove={(rowId) => removeRow(open.offerId, rowId)}
          {...(theirs || closed
            ? {}
            : { onMove: (rowId: string, to: number) => moveRow(open.offerId, rowId, to) })}
        />
      </div>
    </aside>
  );
}
