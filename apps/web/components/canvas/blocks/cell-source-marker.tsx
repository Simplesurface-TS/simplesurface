"use client";

/**
 * The small source marker on a table figure (C4).
 *
 * A value cell whose figure stands on a source (`row.citations[colId]` on a column that is not a source column)
 * shows the figure as it is and, beside it, this marker. Click it and a card opens under it with the quote the figure
 * stands on, in the source's own words, where it comes from (publisher and title) and a link that opens the
 * source with the quote marked. The quote and the opening are the ones Moe's citation chips in chat use
 * (`plainExcerpt`, `openSourceInPane`); only the card is smaller, because a cell is.
 *
 * Closes on Escape, a click outside or after opening the source, as the source picker does. The card is fixed to the
 * window, not the table, so a table's scroll never clips it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { safeHostname, type CitationCellData } from "@simplesurface/shared";
import { plainExcerpt } from "@/components/moe/citation-marker";
import { openSourceInPane } from "@/components/citation/open-source";

const CARD_WIDTH = 300;
const EDGE = 8;

export function CellSourceMarker({ citation }: { citation: CitationCellData }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const quote = citation.excerpt ? plainExcerpt(citation.excerpt) : "";
  const site = safeHostname(citation.sourceUrl);

  const close = useCallback(() => setAt(null), []);

  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      buttonRef.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!cardRef.current?.contains(t) && !buttonRef.current?.contains(t)) close();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [at, close]);

  const toggle = () => {
    if (at) return close();
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(EDGE, Math.min(rect.left, window.innerWidth - CARD_WIDTH - EDGE));
    setAt({ top: rect.bottom + 4, left });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
        aria-label={`Source for this figure: ${citation.sourceTitle}`}
        aria-expanded={at !== null}
        title={`${citation.sourceTitle}\n${citation.sourceUrl}`}
        data-testid="cell-source-marker"
        data-source-id={citation.sourceId}
        className="text-semantic-info hover:bg-semantic-info/20 transition-colors"
        style={{
          marginLeft: 4,
          padding: "0 3px",
          border:
            "1px solid color-mix(in srgb, var(--color-semantic-info, #5c7a9b) 30%, transparent)",
          borderRadius: 2,
          background: "color-mix(in srgb, var(--color-semantic-info, #5c7a9b) 10%, transparent)",
          cursor: "pointer",
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: 9,
          lineHeight: "13px",
          verticalAlign: "super",
        }}
      >
        {citation.rank}
      </button>
      {at ? (
        <div
          ref={cardRef}
          role="dialog"
          aria-label="Where this figure comes from"
          data-testid="cell-source-card"
          style={{
            position: "fixed",
            top: at.top,
            left: at.left,
            zIndex: 1000,
            width: CARD_WIDTH,
            maxHeight: 280,
            overflowY: "auto",
            padding: "10px 12px",
            background: "var(--color-paper-white, #fff)",
            border: "1px solid var(--color-paper-parchment, #e6e1d6)",
            borderRadius: 4,
            boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
            fontFamily: "var(--font-body)",
            fontSize: 12,
            lineHeight: 1.45,
            color: "var(--color-ink-dark)",
            textAlign: "left",
            fontWeight: 400,
          }}
        >
          {quote ? (
            <p
              data-testid="cell-source-quote"
              style={{
                margin: 0,
                paddingLeft: 8,
                borderLeft: "2px solid var(--color-accent-amber, #d4a843)",
              }}
            >
              {quote}
            </p>
          ) : (
            <p
              data-testid="cell-source-quote"
              style={{ margin: 0, color: "var(--color-ink-light)" }}
            >
              No quote was saved with this source.
            </p>
          )}
          <p style={{ margin: "8px 0 0", color: "var(--color-ink-light)" }}>
            {site} · {citation.sourceTitle}
          </p>
          <button
            type="button"
            data-testid="cell-source-open"
            onClick={() => {
              void openSourceInPane(citation.sourceUrl, quote ? { excerpt: citation.excerpt } : {});
              close();
            }}
            className="text-semantic-info"
            style={{
              marginTop: 6,
              padding: 0,
              border: "none",
              background: "transparent",
              cursor: "pointer",
              fontSize: 12,
              textDecoration: "underline",
            }}
          >
            Open source
          </button>
        </div>
      ) : null}
    </>
  );
}
