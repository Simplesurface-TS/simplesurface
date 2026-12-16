"use client";

/**
 * Sprint 38A — `<CitationPill>` extracted.
 *
 * Originally lived inline at `nodes/table-block-node.tsx:58-78`. 38A
 * lifts it into the cross-block layer so image and text blocks can
 * reuse the same JetBrains Mono / blue-tint pill in 38B per the brief
 * ("Citation pill" section).
 *
 * Stabilizations vs. the original:
 *   - `min-height: 16px` so the pill always reserves the same vertical
 *     slot whether it's "[12]" or "[1]" (single vs. double-digit rank).
 *   - `align-items: baseline` so toggling pill presence/absence on a
 *     row doesn't bump the row's text baseline. Was the load-bearing
 *     reason this needed to be extracted: the inline implementation
 *     used `inline-flex items-baseline` on a tag whose intrinsic
 *     min-height was nonzero only when content was present, causing
 *     the citation column's baseline to shift between citation-bearing
 *     rows and "—" rows.
 *
 * Shape and visuals are preserved 1:1 with the original so the existing
 * `data-testid="result-citation-pill"` selectors in browser tests
 * continue to bind.
 *
 * Sources Phase 1 (2026-05-20):
 *   Pre-Phase-1 this rendered as `<a href={citation.sourceUrl}
 *   target="_blank">` — clicking ejected the analyst to a new tab on
 *   the external publisher's site. That broke the "stay in the
 *   workspace" workflow Sprint 16 designed SourcePane around: the
 *   pane component, hook, and four type-specific renderers all
 *   shipped but were never wired to a click target.
 *
 *   Phase 1 fixes the wiring: clicking the pill now sets
 *   `useWorkspaceStore.activeSourceId = citation.sourceId`, which the
 *   workspace-page root mounts as a SourcePane overlay on the right
 *   edge. The analyst can read the source, optionally pin it to their
 *   library (PUT save), and close back to the canvas — never leaves
 *   the app. The external URL is still present as a tooltip + an
 *   "Open original" link inside the SourcePane's WebUrlSourceRenderer
 *   for the rare case the analyst wants to ground-truth at the
 *   publisher.
 *
 *   We picked direct store dispatch over an `onClick` prop drilled
 *   through TableBlockNode → CitationPill (the pill is rendered in
 *   two distinct sites — see table-block-node.tsx:643 and :1010 —
 *   so prop-drilling doubles the surface). Store access is the
 *   React-idiomatic way to wire "user gesture toggles global UI
 *   state" in this codebase.
 */

import type { CitationCellData } from "@simplesurface/shared";
import { useWorkspaceStore } from "@/lib/workspace-store";

export interface CitationPillProps {
  citation: CitationCellData;
  /** Optional className extension; merged after the standard pill classes. */
  className?: string;
}

export function CitationPill({ citation, className }: CitationPillProps) {
  const setActiveSourceId = useWorkspaceStore((s) => s.setActiveSourceId);

  const combinedClassName = [
    "inline-flex items-baseline gap-0.5 px-1 py-px rounded-sm",
    "border border-semantic-info/30 bg-semantic-info/10",
    "text-semantic-info hover:bg-semantic-info/20 transition-colors",
    "cursor-pointer focus:outline-none focus:ring-1 focus:ring-semantic-info/40",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  // Hovercard tooltip carries the title + URL so the analyst can
  // ground-truth without opening the pane. We keep the URL visible
  // here because the most-common "is this a real source" sanity
  // check is "what's the domain" — surfacing it without a click
  // matches Sprint 16's intent.
  const tooltipTitle = citation.sourceUrl
    ? `${citation.sourceTitle ?? "Source"}\n${citation.sourceUrl}`
    : (citation.sourceTitle ?? "Source");

  // Redesign PR-10 — the Found/Derived/Assumed provenance marker. A plain
  // cited (Found) value shows nothing extra; a Derived value shows ƒ with its
  // formula on hover; an Assumed value shows ≈ with its note. Absent = Found.
  const provenance = citation.provenance ?? "found";
  const marker =
    provenance === "derived"
      ? { glyph: "ƒ", title: citation.formula ? `Derived — ${citation.formula}` : "Derived value" }
      : provenance === "assumed"
        ? {
            glyph: "≈",
            title: citation.assumptionNote
              ? `Assumed — ${citation.assumptionNote}`
              : "Assumed value",
          }
        : null;

  return (
    <button
      type="button"
      onClick={() => setActiveSourceId(citation.sourceId)}
      title={tooltipTitle}
      data-testid="result-citation-pill"
      data-source-id={citation.sourceId}
      data-source-url={citation.sourceUrl}
      data-provenance={provenance}
      aria-label={
        citation.sourceTitle
          ? `Open ${provenance} source [${citation.rank}]: ${citation.sourceTitle}`
          : `Open ${provenance} source [${citation.rank}]`
      }
      className={combinedClassName}
      style={{
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: 10,
        lineHeight: 1.2,
        // Stabilization — see file-header comment. The two properties
        // below are the entire reason this lives in a shared file
        // rather than as five copy-pasted inline implementations.
        minHeight: 16,
        alignItems: "baseline",
      }}
    >
      [{citation.rank}]
      {marker ? (
        <span
          data-testid="citation-provenance-marker"
          title={marker.title}
          aria-hidden
          style={{ marginLeft: 1, opacity: 0.85 }}
        >
          {marker.glyph}
        </span>
      ) : null}
    </button>
  );
}
