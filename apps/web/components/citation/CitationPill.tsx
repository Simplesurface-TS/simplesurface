"use client";

/**
 * Citation pill — Sprint 16 §3.11.
 *
 * Superscript `[N]` badge color-coded by claim confidence. Rendered
 * inline next to claims emitted by Sprint 16 typed skills (Market
 * Sizing, Competitor Matrix, SWOT, Forecast). Click opens the
 * SourcePane on the right; hover shows the source title in a
 * native title tooltip.
 *
 * Distinct from `components/moe/citation-marker.tsx` (Sprint 12.5b)
 * which renders Moe-session citations from the legacy `moe_sources`
 * surface. Both can coexist on the same page — different artifact
 * paths, different stores. The pill here is for workspace_sources
 * (the bi-temporal store §3.2 introduced).
 *
 * Confidence color mapping (per prompt §6.3):
 *   high:    neutral grey   — no special signal
 *   med:     amber dot      — quietly cautioning
 *   low:     red dot        — "low confidence" tooltip
 *   unknown: amber dot      — treated like medium for visual
 */

interface CitationPillProps {
  /**
   * Display number — the per-artifact citation index. The skill
   * runtime assigns these per-output (e.g. `[1]` is the first
   * source cited by THIS table; `[2]` the second). Independent of
   * the global source ordering.
   */
  n: number;
  /**
   * Confidence tier of the claim this pill backs. Drives color
   * coding + accessibility label.
   */
  confidence: "high" | "med" | "low" | "unknown";
  /**
   * UUID of the workspace_sources row. Passed back to onSelect so
   * the parent can open the SourcePane for THIS source.
   */
  sourceId: string;
  /**
   * Optional title from a hovercard pre-fetch — lets the native
   * tooltip name the source instead of just the id. Parent supplies
   * via the same hook the SourcePane uses.
   */
  title?: string;
  /**
   * Click handler. Parent typically toggles a SourcePane open at
   * `sourceId`. When omitted the pill renders read-only (e.g. for
   * print/export contexts where there's no detail view).
   */
  onSelect?: (sourceId: string) => void;
}

const CONFIDENCE_LABEL: Record<CitationPillProps["confidence"], string> = {
  high: "high confidence",
  med: "medium confidence",
  low: "low confidence",
  unknown: "confidence not stated",
};

const CONFIDENCE_CLASS: Record<CitationPillProps["confidence"], string> = {
  high: "text-ink-medium bg-paper-parchment/60 border-paper-parchment hover:bg-paper-parchment",
  med: "text-accent-amber-dark bg-accent-amber/15 border-accent-amber/30 hover:bg-accent-amber/30",
  low: "text-accent-red-dark bg-accent-red/15 border-accent-red/30 hover:bg-accent-red/30",
  unknown:
    "text-accent-amber-dark bg-accent-amber/15 border-accent-amber/30 hover:bg-accent-amber/30",
};

export function CitationPill({ n, confidence, sourceId, title, onSelect }: CitationPillProps) {
  const label = title
    ? `Source [${n}] (${CONFIDENCE_LABEL[confidence]}): ${title}`
    : `Source [${n}] (${CONFIDENCE_LABEL[confidence]})`;

  const baseClass =
    "inline-flex items-baseline px-1 py-px mx-0.5 rounded-sm text-[10px] font-mono leading-none align-super border cursor-pointer transition-colors";

  const interactive = Boolean(onSelect);

  if (!interactive) {
    return (
      <span
        aria-label={label}
        title={label}
        data-testid="citation-pill"
        data-source-id={sourceId}
        data-confidence={confidence}
        className={`${baseClass} ${CONFIDENCE_CLASS[confidence]} cursor-default`}
      >
        [{n}]
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSelect!(sourceId)}
      aria-label={label}
      title={label}
      data-testid="citation-pill"
      data-source-id={sourceId}
      data-confidence={confidence}
      className={`${baseClass} ${CONFIDENCE_CLASS[confidence]}`}
    >
      [{n}]
    </button>
  );
}
