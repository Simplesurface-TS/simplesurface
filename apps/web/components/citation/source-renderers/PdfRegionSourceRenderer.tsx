"use client";

/**
 * PDF region source renderer — Sprint 16 §3.11 + Phase 1.6 auto-open.
 *
 * Reference shape: { documentId: string; page: number; bbox?: { x, y, w, h } }
 *
 * Phase 1 shipped this as a stub showing metadata + an "Open in PDF"
 * button. The Phase 1.6 review surfaced the gap: analysts asked "if
 * the source is a PDF, it will open in the same PDF viewer we are
 * using for uploaded files?" — that intent doesn't match a separate
 * preview panel. We now auto-trigger the jump on mount: as soon as
 * the source resolves, the parent's `onJumpToRegion` callback fires
 * (which opens the doc in DocPanel + closes the SourcePane). The
 * renderer renders a brief "Opening in PDF panel…" state during the
 * handoff so the analyst sees that something is happening.
 *
 * The "Open in PDF" button stays as a fallback for the case where
 * the parent didn't wire onJumpToRegion (test contexts, or future
 * read-only mounts).
 *
 * Phase 2's first skill (Market Sizing) will add page-jump +
 * bbox-highlight inside the PdfViewer — once the viewer exposes a
 * pagination API, the jump callback can include `page` and `bbox`
 * and the viewer scrolls + draws the highlight. Today the bbox is
 * threaded through but the viewer can't act on it; the analyst at
 * least lands on the right document.
 */

import { useEffect, useRef } from "react";
import type { SourceData } from "../hooks/useSourceById";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface PdfRegionSourceRendererProps {
  source: SourceData;
  /**
   * Callback that opens the cited PDF in the workspace's DocPanel.
   * Phase 1.6: fired automatically on mount; the renderer renders a
   * brief handoff state. The parent typically clears
   * `activeSourceId` so the SourcePane closes and the analyst lands
   * in the DocPanel's PDF viewer.
   */
  onJumpToRegion?: (documentId: string, page: number, bbox?: unknown) => void;
}

interface PdfRegionRef {
  documentId: string;
  page: number;
  bbox?: { x: number; y: number; w: number; h: number };
}

function isPdfRegionRef(ref: unknown): ref is PdfRegionRef {
  if (typeof ref !== "object" || ref === null) return false;
  const r = ref as Record<string, unknown>;
  return typeof r.documentId === "string" && typeof r.page === "number";
}

export function PdfRegionSourceRenderer({ source, onJumpToRegion }: PdfRegionSourceRendererProps) {
  const ref = isPdfRegionRef(source.reference) ? source.reference : null;
  // Phase 1.6 — auto-trigger the jump exactly once per render of
  // this source. Guarded by a ref so React StrictMode's double-
  // invocation doesn't fire the callback twice (the parent's
  // openTab is idempotent, but firing twice would also clear
  // activeSourceId twice, hiding ANY race-y next-source-id set
  // from a follow-up citation click).
  const firedRef = useRef(false);
  useEffect(() => {
    if (firedRef.current) return;
    if (!ref || !onJumpToRegion) return;
    firedRef.current = true;
    onJumpToRegion(ref.documentId, ref.page, ref.bbox);
  }, [ref, onJumpToRegion]);

  if (!ref) {
    return (
      <div data-testid="source-renderer-pdf-region" className="text-ink-medium text-sm">
        Malformed PDF region reference.
      </div>
    );
  }

  return (
    <div data-testid="source-renderer-pdf-region" className="flex flex-col gap-2">
      <div className="text-[10px] font-mono uppercase text-ink-light">PDF source</div>
      {source.title && (
        <div className="text-sm font-semibold text-ink-black">
          {decodeHtmlEntities(source.title)}
        </div>
      )}
      <div className="text-xs text-ink-medium">
        Page {ref.page}
        {ref.bbox && (
          <span>
            {" · "}
            <span title={JSON.stringify(ref.bbox)}>region selected</span>
          </span>
        )}
      </div>
      {onJumpToRegion ? (
        // Phase 1.6 — the useEffect above already triggered the
        // open. This is the handoff state plus a manual re-trigger
        // (rare; useful if the analyst closed DocPanel and wants
        // to re-open the same PDF without re-clicking the citation
        // chip).
        <>
          <div
            data-testid="source-renderer-pdf-region-handoff"
            className="text-xs text-ink-light italic"
          >
            Opening in PDF panel…
          </div>
          <button
            type="button"
            onClick={() => onJumpToRegion(ref.documentId, ref.page, ref.bbox)}
            data-testid="source-jump-to-region"
            className="self-start text-xs px-2 py-1 rounded border border-paper-parchment hover:bg-paper-parchment/40"
          >
            Re-open in PDF
          </button>
        </>
      ) : (
        // Read-only mount (no callback wired) — surfaces the metadata
        // alone. Used by test contexts that don't care about the
        // jump-to-region wiring.
        <div className="text-[10px] text-ink-light italic">
          No PDF viewer available in this context.
        </div>
      )}
      <div className="text-[10px] font-mono text-ink-light">
        Retrieved {new Date(source.retrieved_at).toLocaleDateString()}
      </div>
    </div>
  );
}
