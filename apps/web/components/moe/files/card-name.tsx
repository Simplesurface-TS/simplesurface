"use client";

/**
 * 3.5.11 Name the deck: a made file's name on its card in the chat. The name opens the file; Rename beside it changes
 * it in place (type, Enter saves, Escape keeps the old one), the same rename as the files list's and the tab's:
 * a deck's cover and every slide's footer take the new name, and its downloads are named after it.
 *
 * The name shown is the files list's once it lists the file, so a rename made anywhere shows here too.
 */

import { useEffect, useRef, useState } from "react";
import { LINK } from "@/components/moe/lead/styles";
import { useDocumentStore } from "@/lib/document-store";

const CARD_NAME_WORDS = {
  rename: "Rename",
  label: "File name",
  failed: "Couldn't rename it. Try again.",
} as const;

export function CardName({
  documentId,
  name,
  canRename,
  onOpen,
  onError,
}: {
  documentId: string | null;
  /** The name as the card knows it (the files list's when listed). */
  name: string;
  canRename: boolean;
  onOpen: (documentId: string) => void;
  /** A rename that failed: the card's note says so (null clears it). */
  onError: (line: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const editing = draft !== null;

  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
  }, [editing]);

  const commit = async () => {
    if (draft === null || !documentId) return;
    const next = draft.replace(/\s+/g, " ").trim();
    setDraft(null);
    if (!next || next === name) return;
    setSaving(true);
    onError(null);
    try {
      await useDocumentStore.getState().renameDocument(documentId, next);
    } catch (err) {
      onError(err instanceof Error && err.message ? err.message : CARD_NAME_WORDS.failed);
    } finally {
      setSaving(false);
    }
  };

  const title = "min-w-0 break-words font-medium text-ink-dark";
  if (editing)
    return (
      <input
        ref={field}
        data-testid="moe-file-card-name-input"
        aria-label={CARD_NAME_WORDS.label}
        className="h-6 min-w-0 flex-1 rounded border border-paper-parchment bg-white px-1.5 text-[13px] text-ink-dark focus:outline-none focus:ring-1 focus:ring-ink-light"
        value={draft}
        maxLength={200}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(null);
          }
        }}
        onBlur={() => void commit()}
      />
    );
  return (
    <>
      {documentId ? (
        <button
          type="button"
          data-testid="moe-file-card-title"
          className={`${title} text-left underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none`}
          onClick={() => onOpen(documentId)}
        >
          {name}
        </button>
      ) : (
        <span data-testid="moe-file-card-title" className={title}>
          {name}
        </span>
      )}
      {documentId && canRename ? (
        <button
          type="button"
          data-testid="moe-file-card-rename"
          className={`${LINK} text-[12.5px]`}
          disabled={saving}
          onClick={() => setDraft(name)}
        >
          {CARD_NAME_WORDS.rename}
        </button>
      ) : null}
    </>
  );
}
