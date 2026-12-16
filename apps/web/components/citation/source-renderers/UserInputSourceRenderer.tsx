"use client";

/**
 * User input source renderer — Sprint 16 §3.11.
 *
 * Reference shape: { note: string }
 *
 * The analyst can manually attach a "this comes from my own
 * research / a board pack PDF I'm not uploading / Q1 reporting
 * I trust" provenance row. Surfaces in the SourcePane as the
 * note text; no external link to follow.
 *
 * Renders the analyst's note prose verbatim. No markdown rendering
 * here — the spec calls this a free-form note + Sprint 16's UI
 * primitives are deliberately small. If we want markdown later it
 * lands as a separate primitive (e.g. shared with reconciliation
 * card override notes).
 */

import type { SourceData } from "../hooks/useSourceById";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface UserInputSourceRendererProps {
  source: SourceData;
}

interface UserInputRef {
  note: string;
  /** "image" = the text Moe's image reader wrote out from an image the analyst attached. */
  kind?: string;
}

function isUserInputRef(ref: unknown): ref is UserInputRef {
  if (typeof ref !== "object" || ref === null) return false;
  const r = ref as Record<string, unknown>;
  return typeof r.note === "string";
}

export function UserInputSourceRenderer({ source }: UserInputSourceRendererProps) {
  if (!isUserInputRef(source.reference)) {
    return (
      <div data-testid="source-renderer-user-input" className="text-ink-medium text-sm">
        Malformed user input reference.
      </div>
    );
  }

  return (
    <div data-testid="source-renderer-user-input" className="flex flex-col gap-2">
      <div className="text-[10px] font-mono uppercase text-ink-light">
        {source.reference.kind === "image" ? "Read from an attached image" : "Analyst note"}
      </div>
      {source.title && (
        <div className="text-sm font-semibold text-ink-black">
          {decodeHtmlEntities(source.title)}
        </div>
      )}
      <div className="text-sm text-ink-medium whitespace-pre-wrap">{source.reference.note}</div>
      <div className="text-[10px] font-mono text-ink-light">
        Recorded {new Date(source.retrieved_at).toLocaleDateString()}
      </div>
    </div>
  );
}
