"use client";

/**
 * SourcesGroup — Sources Phase 1 (2026-05-20).
 *
 * Collapsible section inside the workspace tree that lists pinned
 * sources (rows where `workspace_sources.saved_at IS NOT NULL`).
 * Lives under the existing documents list — Documents above,
 * Sources below — so the analyst's "files I've put here" pile and
 * "research I've pinned" pile sit in one column under one workspace.
 *
 * Click semantics: clicking a row sets
 * `useWorkspaceStore.activeSourceId`, which the workspace-page
 * mounts as a right-edge SourcePane overlay. Same gesture target
 * as a canvas CitationPill click — the analyst doesn't need to
 * learn two openers.
 *
 * Scope:
 *   - Renders only for the currently-active workspace (`isActive`).
 *     Sibling workspaces in the tree don't show their pinned
 *     sources — Phase 1 has no "preview a sibling workspace's
 *     library" affordance. Cheaper to defer than to build the
 *     lazy-fetch + selection-of-source-from-not-this-workspace
 *     plumbing for a UX nobody's asked for.
 *   - Empty state renders a faint "No saved sources yet" line so
 *     the section identity stays visible even before the analyst
 *     pins anything. Matches the Documents list's
 *     "No documents yet" treatment.
 *
 * Type icons:
 *   - web_url        → Link
 *   - pdf_region     → FileText
 *   - extracted_table→ Table
 *   - user_input     → MessageSquare (analyst's manual note)
 *   - unknown        → Bookmark (defensive fallback)
 */

import { useState } from "react";
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  FileText,
  Link as LinkIcon,
  MessageSquare,
  Table as TableIcon,
} from "lucide-react";

import { useWorkspaceStore } from "@/lib/workspace-store";
import { useWorkspaceSourcesLibrary } from "@/components/citation/hooks/useWorkspaceSourcesLibrary";
import type { SourceData } from "@/components/citation/hooks/useSourceById";

interface SourcesGroupProps {
  workspaceId: string;
  /** Only render when this is the active workspace. */
  isActive: boolean;
}

function iconForSourceType(type: string): React.ReactNode {
  switch (type) {
    case "web_url":
      return <LinkIcon size={12} className="text-ink-medium flex-shrink-0" />;
    case "pdf_region":
      return <FileText size={12} className="text-ink-medium flex-shrink-0" />;
    case "extracted_table":
      return <TableIcon size={12} className="text-ink-medium flex-shrink-0" />;
    case "user_input":
      return <MessageSquare size={12} className="text-ink-medium flex-shrink-0" />;
    default:
      return <Bookmark size={12} className="text-ink-medium flex-shrink-0" />;
  }
}

function sourceTitle(row: SourceData): string {
  if (row.title && row.title.trim().length > 0) return row.title;
  // Defensive fallback — every well-formed row should have a title,
  // but the schema allows null. The reference shape's `url` is the
  // best secondary identifier for web rows; for everything else fall
  // back to a type-derived label rather than rendering the bare uuid.
  if (row.type === "web_url") {
    const ref = row.reference as { url?: string } | undefined;
    if (ref?.url) return ref.url;
  }
  return `${row.type} source`;
}

export function SourcesGroup({ workspaceId, isActive }: SourcesGroupProps) {
  const setActiveSourceId = useWorkspaceStore((s) => s.setActiveSourceId);
  const { rows, loading } = useWorkspaceSourcesLibrary(isActive ? workspaceId : null);
  const [expanded, setExpanded] = useState(false);

  // Phase 1 — only the active workspace renders the group. Sibling
  // workspaces (lazy-fetched docs) don't show their saved sources;
  // adding that surface is a Phase 2 question.
  if (!isActive) return null;

  const count = rows.length;

  return (
    <div data-testid="sources-group" className="mt-1 pt-1 border-t border-paper-parchment/50">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        data-testid="sources-group-toggle"
        aria-expanded={expanded}
        aria-controls="sources-group-list"
        className="w-full flex items-center gap-1 px-2 py-1 text-[11px] uppercase tracking-wider text-ink-light hover:text-ink-dark transition-colors duration-fast cursor-pointer"
      >
        {expanded ? (
          <ChevronDown size={11} className="flex-shrink-0" />
        ) : (
          <ChevronRight size={11} className="flex-shrink-0" />
        )}
        <span>Saved sources</span>
        {count > 0 && (
          <span
            data-testid="sources-group-count"
            className="ml-auto text-ink-light font-mono normal-case"
          >
            {count}
          </span>
        )}
      </button>

      {expanded && (
        <div id="sources-group-list" data-testid="sources-group-list" className="pl-2">
          {loading && count === 0 && (
            <div className="px-2 py-1 text-[11px] font-italic italic text-ink-light">Loading…</div>
          )}
          {!loading && count === 0 && (
            <div className="px-2 py-1 text-[11px] font-italic italic text-ink-light">
              Pin sources from the Sources panel to keep them here
            </div>
          )}
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              onClick={() => setActiveSourceId(row.id)}
              data-testid={`sources-group-row-${row.id}`}
              data-source-id={row.id}
              data-source-type={row.type}
              title={sourceTitle(row)}
              className="w-full flex items-center gap-1.5 px-2 py-[5px] rounded-md text-left text-[12px] text-ink-dark hover:bg-paper-sand transition-colors duration-fast cursor-pointer"
            >
              <span className="flex-shrink-0">{iconForSourceType(row.type)}</span>
              <span className="flex-1 min-w-0 truncate">{sourceTitle(row)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
