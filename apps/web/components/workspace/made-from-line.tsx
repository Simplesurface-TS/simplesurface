"use client";

/**
 * "Made from <deck>": a small line above a file made from a simpleslides deck (Open as PPTX, 24 Nov). The deck's name
 * opens the deck, which stays the sourced original; the conversion was one way. Nothing shows when the deck is not in
 * the workspace's list any more (deleted, moved).
 */

import { useDocumentStore } from "@/lib/document-store";

export function MadeFromLine({ deckId }: { deckId: string }) {
  const deck = useDocumentStore((s) => s.docsById[deckId]);
  if (!deck || deck.format !== "simpleslides") return null;
  return (
    <div
      data-testid="made-from-line"
      className="flex shrink-0 items-center gap-1 border-b border-paper-parchment px-3 py-1 text-[12px] text-ink-medium"
    >
      <span>Made from</span>
      <button
        type="button"
        data-testid="made-from-open"
        className="truncate font-medium text-ink-dark underline-offset-2 hover:underline"
        onClick={() => useDocumentStore.getState().switchTo(deckId)}
      >
        {deck.title.replace(/\.simpleslides$/i, "")}
      </button>
    </div>
  );
}
