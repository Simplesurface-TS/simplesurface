"use client";

/**
 * The two small cards that come before a proposal in the chat:
 *
 *   - UpdateWorkingCard    — the stage ("Making a DOCX file from '<doc>'…") while it works, and no time at all (F1
 *                            rule, as the file card): no recent runs of it are kept, so it has no estimate and never
 *                            says it is taking longer than usual.
 *   - DocumentChoiceCard   — "Which document should Moe update?" when neither an open simple.doc nor an @-mentioned
 *                            one says which. Lists the workspace's simple.docs, plus "New simpledoc" for /update.
 */

import { useEffect, useRef } from "react";
import { FileText, Loader2, Plus } from "lucide-react";

const BTN =
  "flex min-h-[28px] w-full items-center gap-2 rounded border border-paper-parchment bg-paper-white px-2.5 py-1.5 text-left text-[12px] font-body text-ink-dark hover:bg-paper-sand transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30";

export function UpdateWorkingCard({ label }: { label: string }) {
  return (
    <div
      role="status"
      data-testid="update-working"
      className="mt-1.5 flex items-center gap-1.5 rounded-md border border-accent-amber/20 bg-accent-amber/8 px-2.5 py-2 text-[11px] text-ink-medium"
    >
      <Loader2 size={12} className="flex-shrink-0 animate-spin text-accent-amber" aria-hidden />
      <span data-testid="update-working-line" className="flex-1 truncate">
        {label}
      </span>
    </div>
  );
}

export interface ChoiceDoc {
  id: string;
  title: string;
}

export function DocumentChoiceCard({
  docs,
  allowNew,
  decided,
  onPick,
  onPickNew,
}: {
  docs: ChoiceDoc[];
  /** "New simpledoc" is offered for /update, not for /docx. */
  allowNew: boolean;
  /** Already answered: the card stays as a quiet record, its buttons off. */
  decided: boolean;
  onPick: (doc: ChoiceDoc) => void;
  onPickNew: () => void;
}) {
  const firstRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!decided) firstRef.current?.focus();
  }, [decided]);
  return (
    <section
      data-testid="update-choose-doc"
      aria-label="Which simpledoc should Moe update?"
      className="mt-1.5 rounded-md border border-paper-parchment bg-paper-cream px-3 py-2"
    >
      <h3 className="text-[13px] font-semibold text-ink-black">
        Which document should Moe update?
      </h3>
      <ul className="mt-2 flex max-h-[220px] flex-col gap-1 overflow-y-auto">
        {docs.map((doc, i) => (
          <li key={doc.id}>
            <button
              ref={i === 0 ? firstRef : undefined}
              type="button"
              data-testid="update-choose-doc-row"
              data-document-id={doc.id}
              disabled={decided}
              onClick={() => onPick(doc)}
              className={`${BTN} disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              <FileText size={12} className="flex-shrink-0 text-ink-medium" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{doc.title || "Untitled"}</span>
            </button>
          </li>
        ))}
        {allowNew ? (
          <li>
            <button
              ref={docs.length === 0 ? firstRef : undefined}
              type="button"
              data-testid="update-choose-new"
              disabled={decided}
              onClick={onPickNew}
              className={`${BTN} disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              <Plus size={12} className="flex-shrink-0 text-ink-medium" aria-hidden />
              <span className="min-w-0 flex-1 truncate">New simpledoc</span>
            </button>
          </li>
        ) : null}
      </ul>
      {docs.length === 0 && !allowNew ? (
        <p className="mt-1 text-[12px] text-ink-medium">
          There is no simpledoc in this workspace yet.
        </p>
      ) : null}
    </section>
  );
}
