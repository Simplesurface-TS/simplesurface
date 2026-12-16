"use client";

/**
 * Renders whichever card a chat message carries for /update and /docx: the working row, the which-document
 * choice, or a one-line note. The DOCX file's own card is the message's `document` (drawn by the
 * chat), so `word_done` draws nothing here.
 */
import { useDocumentStore } from "@/lib/document-store";
import { DocumentChoiceCard, UpdateWorkingCard } from "./update-progress-cards";
import { listSimpleDocs, type TargetDoc } from "./targets";
import type { UpdateCard } from "./types";

export function UpdateCardView({
  card,
  onChoose,
  onOpenDocument,
}: {
  card: UpdateCard;
  onChoose: (card: Extract<UpdateCard, { kind: "choose" }>, doc: TargetDoc | null) => void;
  onOpenDocument: (documentId: string) => void;
}) {
  const docsById = useDocumentStore((s) => s.docsById);
  const activeDocumentId = useDocumentStore((s) => s.activeDocumentId);

  switch (card.kind) {
    case "working":
      return <UpdateWorkingCard label={card.label} />;
    case "choose":
      if (card.decided) {
        return (
          <p data-testid="update-choose-decided" className="mt-1.5 text-[12px] text-ink-medium">
            Using &lsquo;{card.chosenTitle ?? "the simpledoc"}&rsquo;.
          </p>
        );
      }
      return (
        <DocumentChoiceCard
          docs={listSimpleDocs(docsById, activeDocumentId)}
          allowNew={card.command === "update"}
          decided={false}
          onPick={(doc) => onChoose(card, doc)}
          onPickNew={() => onChoose(card, null)}
        />
      );
    case "proposal":
      // The preview card is retired (Moe now edits the simpledoc in place): an old saved proposal shows nothing.
      return null;
    case "note":
      return (
        <p data-testid="update-note" className="mt-1.5 text-[12px] text-ink-medium">
          {card.text}
        </p>
      );
    case "word_done":
      return null;
  }
}
