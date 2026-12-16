"use client";

/**
 * Extracted-table source renderer — Sprint 16 §3.11.
 *
 * Reference shape: { documentId: string; page: number; range: string }
 *
 * Used by the Document AI Form Parser flow (Sprint 15) when a skill
 * grounds a claim on a specific table extracted from a PDF. The
 * `range` is the cell-range string of the source table within the
 * extracted artifact (e.g. "B3:F18").
 *
 * Phase 1 stub renders document + page + range as metadata. The
 * "click to navigate" wiring lives in the canvas surface (analogous
 * to PdfRegionSourceRenderer's onJumpToRegion) — not implemented
 * here so the renderer stays a pure presentational component.
 */

import type { SourceData } from "../hooks/useSourceById";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface ExtractedTableSourceRendererProps {
  source: SourceData;
  onJumpToTable?: (documentId: string, page: number, range: string) => void;
}

interface ExtractedTableRef {
  documentId: string;
  page: number;
  range: string;
}

function isExtractedTableRef(ref: unknown): ref is ExtractedTableRef {
  if (typeof ref !== "object" || ref === null) return false;
  const r = ref as Record<string, unknown>;
  return (
    typeof r.documentId === "string" && typeof r.page === "number" && typeof r.range === "string"
  );
}

export function ExtractedTableSourceRenderer({
  source,
  onJumpToTable,
}: ExtractedTableSourceRendererProps) {
  if (!isExtractedTableRef(source.reference)) {
    return (
      <div data-testid="source-renderer-extracted-table" className="text-ink-medium text-sm">
        Malformed extracted-table reference.
      </div>
    );
  }

  const ref = source.reference;

  return (
    <div data-testid="source-renderer-extracted-table" className="flex flex-col gap-2">
      <div className="text-[10px] font-mono uppercase text-ink-light">Extracted table</div>
      {source.title && (
        <div className="text-sm font-semibold text-ink-black">
          {decodeHtmlEntities(source.title)}
        </div>
      )}
      <div className="text-xs text-ink-medium">
        Page {ref.page} · range <span className="font-mono">{ref.range}</span>
      </div>
      {onJumpToTable && (
        <button
          type="button"
          onClick={() => onJumpToTable(ref.documentId, ref.page, ref.range)}
          data-testid="source-jump-to-table"
          className="self-start text-xs px-2 py-1 rounded border border-paper-parchment hover:bg-paper-parchment/40"
        >
          Open extracted table
        </button>
      )}
      <div className="text-[10px] font-mono text-ink-light">
        Retrieved {new Date(source.retrieved_at).toLocaleDateString()}
      </div>
    </div>
  );
}
