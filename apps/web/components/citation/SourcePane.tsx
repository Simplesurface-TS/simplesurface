"use client";

/**
 * SourcePane — Sprint 16 §3.11 + Sources Phase 1 + Phase 1.6.
 *
 * Right-side detail view that opens when an analyst clicks a
 * CitationPill (canvas chip, Moe chat marker, or workspace tree's
 * Sources group row). Resolves the source by id (via `useSourceById`)
 * and dispatches to the renderer matching the source's `type`:
 *
 *   - "pdf_region"      → PdfRegionSourceRenderer (opens the PDF
 *                          in the DocPanel via onJumpToPdfRegion)
 *   - "web_url"         → WebUrlSourceRenderer (in-pane snapshot)
 *   - "user_input"      → UserInputSourceRenderer
 *   - "extracted_table" → ExtractedTableSourceRenderer
 *
 * Phase 1.6 changes (2026-05-20, second round):
 *
 *   1. Doesn't cover the AppHeader. The pane was `fixed top-0
 *      bottom-0`; now `top-12 bottom-0` so the 48px global header
 *      stays visible above it. Z-index drops from 900 to 55 so the
 *      pane sits below modals (z-100+) and above page chrome.
 *
 *   2. Width is draggable + persisted. A ResizeHandle on the left
 *      edge follows the DocPanel pattern (apps/web/components/ui/
 *      resize-handle.tsx). Width is read from
 *      `useWorkspaceStore.sourcePaneWidth` (null = 360 default).
 *      Drag uses local component state for intermediate frames;
 *      commit on pointer-up writes through `setSourcePaneWidth`.
 *
 *   3. Library list when no active source. When the pane is open
 *      (`sourcePaneOpen=true`) but no `activeSourceId` is set
 *      (the header [Sources] button opened it cold), render the
 *      workspace's pinned sources as clickable rows. Click → set
 *      activeSourceId → the pane swaps to the source's content.
 *      Empty-state when the library is empty: "Pin sources from
 *      Moe research to read them here."
 *
 *   4. Pin toggle: success toast. Pre-1.6 the optimistic flip was
 *      the only feedback. The user's "does this button do
 *      anything?" suggests the icon swap was too subtle. Toast
 *      makes the action audible.
 *
 * Accessibility:
 *   - Pane is a complementary landmark (aria-label set).
 *   - Close button is keyboard-focusable + Escape-closes.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bookmark, Pin, PinOff, Info } from "lucide-react";
import { toast } from "@simplesurface/ui";
import { safeHostname } from "@simplesurface/shared";

import { useSourceById } from "./hooks/useSourceById";
import { useSaveSourceMutation } from "./hooks/useSaveSourceMutation";
import { useAllWorkspaceSources } from "./hooks/useAllWorkspaceSources";
import { useWorkspaceSourcesLibrary } from "./hooks/useWorkspaceSourcesLibrary";
import { ExtractedTableSourceRenderer } from "./source-renderers/ExtractedTableSourceRenderer";
import { PdfRegionSourceRenderer } from "./source-renderers/PdfRegionSourceRenderer";
import { UserInputSourceRenderer } from "./source-renderers/UserInputSourceRenderer";
import { WebUrlSourceRenderer } from "./source-renderers/WebUrlSourceRenderer";
import { CloseButton } from "@/components/ui/close-button";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCompanionPaneLayout } from "@/lib/use-companion-pane-layout";
import type { SourceData } from "./hooks/useSourceById";
import { decodeHtmlEntities } from "@/lib/html-entities";

interface SourcePaneProps {
  workspaceId: string;
  /**
   * Source row id. Pass `null` to render the pane in library-list
   * mode (driven by the parent's `sourcePaneOpen` flag — when both
   * are falsy the parent shouldn't mount this component at all).
   */
  sourceId: string | null;
  /**
   * Caller closes the pane. Wired to the Escape key handler too.
   */
  onClose: () => void;
  /**
   * Optional callbacks the renderers forward to. The pane doesn't
   * know how to navigate the canvas / doc panel — only the parent
   * does. For PDF sources the parent typically calls
   * `useWorkspaceStore.openTab(documentId, "pdf")` + clears the
   * activeSourceId so the analyst lands in the same PDF viewer they
   * use for uploaded files.
   */
  onJumpToPdfRegion?: (documentId: string, page: number, bbox?: unknown) => void;
  onJumpToExtractedTable?: (documentId: string, page: number, range: string) => void;
}

export function SourcePane({
  workspaceId,
  sourceId,
  onClose,
  onJumpToPdfRegion,
  onJumpToExtractedTable,
}: SourcePaneProps) {
  const { data, loading, error } = useSourceById(workspaceId, sourceId);
  const { save, unsave, pending } = useSaveSourceMutation();
  const setActiveSourceId = useWorkspaceStore((s) => s.setActiveSourceId);
  const setPersistedWidth = useWorkspaceStore((s) => s.setSourcePaneWidth);
  // Local drag state again (S4 (C) rework): as a flex column the pane
  // no longer has to publish its live width anywhere — the row reflows
  // through the layout engine.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const layout = useCompanionPaneLayout("source", dragWidth);
  const paneRef = useRef<HTMLDivElement | null>(null);

  // Pin state has two inputs:
  //   1. `data.saved_at` — the server-truth fetched by useSourceById.
  //      Available on first render with data; updated whenever the
  //      cache replaces the row (which `useSaveSourceMutation` does
  //      after a successful PUT/DELETE).
  //   2. `optimisticSavedAt` — local override the toggle sets the
  //      moment the user clicks, so the UI flips before the round-
  //      trip resolves. Cleared on source-id change.
  const [optimisticSavedAt, setOptimisticSavedAt] = useState<string | null | undefined>(undefined);
  // Reset the override whenever the source id changes so re-opening
  // a different source doesn't carry a stale optimistic flip.
  useEffect(() => {
    setOptimisticSavedAt(undefined);
  }, [sourceId]);
  const displayedSavedAt: string | null =
    optimisticSavedAt !== undefined ? optimisticSavedAt : (data?.saved_at ?? null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleToggleSave(): Promise<void> {
    if (!data || !sourceId) return;
    const wasSaved = displayedSavedAt !== null;
    // Optimistic flip — UI updates immediately, before the round-trip.
    setOptimisticSavedAt(wasSaved ? null : new Date().toISOString());
    try {
      const row = wasSaved
        ? await unsave(workspaceId, sourceId)
        : await save(workspaceId, sourceId);
      setOptimisticSavedAt(row.saved_at);
      // Phase 1.6 — surface a toast so the action feels heard. The
      // icon swap alone was missed in user testing ("does this button
      // actually do anything?").
      toast.success(wasSaved ? "Removed from library" : "Pinned to library");
    } catch (err: unknown) {
      setOptimisticSavedAt(undefined);
      const message = err instanceof Error ? err.message : String(err);
      toast.error(
        wasSaved ? `Could not unpin source: ${message}` : `Could not pin source: ${message}`
      );
    }
  }

  // Phase 1.6 + S4 (C) — width contract. Drag wins live; persisted
  // store value is the fallback; the 360 default if neither is set.
  // The clamp and the mode come from the shared layout helper.
  //
  // "beside" is a real column in the workspace row: the work surface
  // is its flex sibling, so the browser reflows it as this width
  // changes — no gutter to keep in step, and nothing desyncs while
  // Moe or the sidebar is being dragged. `max-w-[calc(100%-480px)]`
  // holds the surface's floor live even before the clamp catches up.
  // "overlay" is the narrow-window (and full-screen) fallback: the
  // original fixed drawer, below modals at z-[55] and below the 48px
  // header at top-12.
  const isOverlay = layout.mode === "overlay";
  const effectiveWidth = layout.paneWidth;
  const widthStyle: React.CSSProperties = isOverlay
    ? { width: effectiveWidth }
    : { width: effectiveWidth, flex: "0 1 auto" };

  const showPinButton = sourceId !== null && !!data && !loading && !error;
  const isPinned = displayedSavedAt !== null;
  const isLibraryMode = sourceId === null;

  return (
    <aside
      ref={paneRef}
      aria-label={isLibraryMode ? "Source library" : "Source detail"}
      data-testid="source-pane"
      data-mode={isLibraryMode ? "library" : "source"}
      // S4 (C) — "beside" (a column in the row) | "overlay" (the
      // fixed-drawer fallback).
      data-layout-mode={layout.mode}
      className={
        "bg-paper-white border-l border-paper-parchment flex flex-col " +
        (isOverlay
          ? // Phase 1.6: top-12 keeps the drawer below the 48px
            // AppHeader; z-[55] is below modals (100+) and above
            // content; the shadow lifts it off what it covers.
            "fixed right-0 top-12 bottom-0 max-w-[100vw] shadow-elevation-2 z-[55]"
          : // A column: full height of the row, and never so wide that
            // the work surface drops under its 480px floor. The cap is
            // relative to the row, so it self-corrects mid-drag.
            "relative h-full min-w-0 max-w-[calc(100%-480px)]")
      }
      style={widthStyle}
    >
      {/* Phase 1.6 — drag handle on the left edge. Same pattern
          DocPanel uses (a ResizeHandle anchored at -3px so the 6px
          hit area straddles the visible border). The 320 floor keeps
          body text readable.

          S4 (C) — the ceiling is `layout.maxWidth`, the same number
          the work surface's floor is cut from, so the analyst can
          never drag the reader past the point where the surface would
          drop under 480px. It recomputes on its own whenever the
          window resizes or Moe / the sidebar change, because the
          layout hook reads both. ResizeHandle takes pointer capture on
          pointerdown, so a drag that crosses an OnlyOffice iframe keeps
          reaching this handle — the same reason Moe's and DocPanel's
          handles work today. */}
      <ResizeHandle
        getInitialWidth={() => paneRef.current?.getBoundingClientRect().width ?? effectiveWidth}
        minWidth={layout.minWidth}
        maxWidth={Math.max(layout.minWidth, layout.maxWidth)}
        direction="left"
        onResize={setDragWidth}
        onResizeEnd={(w) => {
          setDragWidth(null);
          setPersistedWidth(w);
        }}
        aria-label="Resize source pane"
      />

      <header className="flex items-center justify-between px-3 py-2 border-b border-paper-parchment">
        <span className="text-xs font-italic italic text-ink-light">
          {isLibraryMode ? "Sources" : "Source"}
        </span>
        <div className="flex items-center gap-1">
          {!isLibraryMode && (
            <button
              type="button"
              onClick={() => setActiveSourceId(null)}
              aria-label="Back to source library"
              title="Back to source library"
              data-testid="source-pane-back"
              className="inline-flex items-center justify-center w-7 h-7 rounded text-ink-light hover:text-ink-black hover:bg-paper-parchment/60 transition-colors"
            >
              <ArrowLeft size={14} />
            </button>
          )}
          {showPinButton && (
            <button
              type="button"
              onClick={handleToggleSave}
              disabled={pending}
              aria-label={isPinned ? "Remove from library" : "Add to library"}
              aria-pressed={isPinned}
              title={isPinned ? "Remove from library" : "Add to library"}
              data-testid="source-pane-pin-toggle"
              data-pinned={isPinned ? "true" : "false"}
              className={
                "inline-flex items-center justify-center w-7 h-7 rounded transition-colors " +
                (isPinned
                  ? "text-accent-amber-dark bg-accent-amber/10 hover:bg-accent-amber/20"
                  : "text-ink-light hover:text-ink-black hover:bg-paper-parchment/60") +
                " disabled:opacity-50 disabled:cursor-wait"
              }
            >
              {isPinned ? <PinOff size={14} /> : <Pin size={14} />}
            </button>
          )}
          <CloseButton
            onClick={onClose}
            label="Close source pane"
            data-testid="source-pane-close"
          />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-3">
        {isLibraryMode ? (
          <SourcesLibraryList
            workspaceId={workspaceId}
            onSelectSource={(id) => setActiveSourceId(id)}
          />
        ) : (
          <>
            {loading && (
              <div data-testid="source-pane-loading" className="text-sm text-ink-light">
                Loading…
              </div>
            )}
            {error && (
              <div data-testid="source-pane-error" className="text-sm text-accent-red-dark">
                Could not load source: {error.message}
              </div>
            )}
            {data && (
              <>
                {/* Redesign PR-9/13 — a soft-denied (market-research aggregator)
                    source is a reasoning input, never a citation. Say so, so the
                    analyst understands why it isn't cited. */}
                {data.quality_tier === "soft_deny" && (
                  <div
                    data-testid="source-pane-soft-deny"
                    className="mb-2 flex items-start gap-1.5 rounded-md border border-accent-amber/40 bg-paper-cream px-2.5 py-1.5 text-[11px] leading-snug text-ink-dark"
                  >
                    <Info
                      size={12}
                      className="mt-px flex-shrink-0 text-accent-amber-dark"
                      aria-hidden
                    />
                    <span>
                      Reasoning input — not citable. This is a market-research aggregator; use it to
                      triangulate, but ground the claim in a primary source.
                    </span>
                  </div>
                )}
                <SourceTypeDispatch
                  source={data}
                  onJumpToPdfRegion={onJumpToPdfRegion}
                  onJumpToExtractedTable={onJumpToExtractedTable}
                />
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * Phase 1.6 — library list rendered when the pane is open with
 * no active source (the header [Sources] button's cold-open state).
 * Same data source as the workspace tree's SourcesGroup
 * (`useWorkspaceSourcesLibrary`); both refetch on the same
 * `sourcesLibraryVersion` bump. Clicking a row sets activeSourceId,
 * which swaps the pane to the source's content.
 *
 * Empty state matches the SourcesGroup's "No saved sources yet" but
 * with a more guiding copy here — the analyst opened this surface
 * on purpose and needs to know what to do next.
 */
function SourcesLibraryList({
  workspaceId,
  onSelectSource,
}: {
  workspaceId: string;
  onSelectSource: (id: string) => void;
}) {
  const [tab, setTab] = useState<"recent" | "saved">("recent");
  const [query, setQuery] = useState("");
  const recent = useAllWorkspaceSources(workspaceId);
  const saved = useWorkspaceSourcesLibrary(workspaceId);
  const active = tab === "recent" ? recent : saved;
  const allRows = active.rows;
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return allRows;
    return allRows.filter((row) => {
      const title = (row.title?.trim() || libraryRowFallbackTitle(row)).toLowerCase();
      const label = librarySubLabel(row).toLowerCase();
      const type = row.type.toLowerCase();
      const url = sourceUrl(row)?.toLowerCase() ?? "";
      return (
        title.includes(needle) ||
        label.includes(needle) ||
        type.includes(needle) ||
        url.includes(needle)
      );
    });
  }, [allRows, query]);
  const loading = active.loading;
  const error = active.error;

  if (loading && rows.length === 0) {
    return (
      <div data-testid="source-pane-library-loading" className="text-sm text-ink-light">
        Loading…
      </div>
    );
  }
  if (error) {
    return (
      <div data-testid="source-pane-library-error" className="text-sm text-accent-red-dark">
        Could not load sources: {error.message}
      </div>
    );
  }

  const chrome = (
    <>
      <div className="inline-flex rounded-md border border-paper-parchment bg-paper-sand/40 p-0.5">
        <LibraryTabButton active={tab === "recent"} onClick={() => setTab("recent")}>
          Recent
        </LibraryTabButton>
        <LibraryTabButton active={tab === "saved"} onClick={() => setTab("saved")}>
          Saved
        </LibraryTabButton>
      </div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter by title, domain, or type..."
        data-testid="source-pane-library-filter"
        className="w-full rounded border border-paper-parchment bg-paper-white px-2 py-1 text-xs outline-none focus:border-accent-amber"
      />
    </>
  );

  if (allRows.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {chrome}
        <LibraryEmptyState tab={tab} />
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {chrome}
        <div
          data-testid="source-pane-library-empty-filtered"
          className="text-sm text-ink-medium leading-snug"
        >
          No sources match that filter.
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {chrome}
      <div data-testid="source-pane-library-list" data-tab={tab} className="flex flex-col gap-1">
        {rows.map((row) => (
          <LibraryRow key={row.id} row={row} onSelect={() => onSelectSource(row.id)} />
        ))}
      </div>
    </div>
  );
}

function LibraryTabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "rounded px-2 py-1 text-[11px] transition-colors " +
        (active
          ? "bg-paper-white text-ink-dark shadow-sm"
          : "text-ink-medium hover:bg-paper-white/70")
      }
    >
      {children}
    </button>
  );
}

function LibraryEmptyState({ tab }: { tab: "recent" | "saved" }) {
  const copy =
    tab === "recent"
      ? "No sources in this workspace yet. Citations from Moe, canvas tables, and source links will appear here."
      : "No saved sources yet. Open a source and pin it to keep it here.";
  return (
    <div data-testid="source-pane-library-empty" className="text-sm text-ink-medium leading-snug">
      <Bookmark size={18} className="text-ink-light mb-2" />
      {copy}
    </div>
  );
}

function LibraryRow({ row, onSelect }: { row: SourceData; onSelect: () => void }) {
  const title = decodeHtmlEntities(row.title?.trim() ?? "") || libraryRowFallbackTitle(row);
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid={`source-pane-library-row-${row.id}`}
      data-source-id={row.id}
      title={title}
      className="w-full flex flex-col items-start gap-0.5 px-2 py-1.5 rounded-md text-left hover:bg-paper-sand transition-colors"
    >
      <span className="text-[12px] text-ink-dark font-medium line-clamp-2">{title}</span>
      <span className="text-[10px] font-mono text-ink-light">{librarySubLabel(row)}</span>
    </button>
  );
}

function libraryRowFallbackTitle(row: SourceData): string {
  if (row.type === "web_url") {
    const url = sourceUrl(row);
    if (url) return url;
  }
  return `${row.type} source`;
}

function sourceUrl(row: SourceData): string | null {
  if (row.type !== "web_url") return null;
  const ref = row.reference as { url?: string } | undefined;
  return typeof ref?.url === "string" ? ref.url : null;
}

function librarySubLabel(row: SourceData): string {
  if (row.type === "web_url") {
    const url = sourceUrl(row);
    return url ? safeHostname(url) : "web";
  }
  if (row.type === "pdf_region") return "PDF";
  if (row.type === "extracted_table") return "extracted table";
  if (row.type === "user_input")
    return (row.reference as { kind?: string } | null)?.kind === "image"
      ? "attached image"
      : "note";
  return row.type;
}

interface DispatchProps {
  source: NonNullable<ReturnType<typeof useSourceById>["data"]>;
  onJumpToPdfRegion?: (documentId: string, page: number, bbox?: unknown) => void;
  onJumpToExtractedTable?: (documentId: string, page: number, range: string) => void;
}

function SourceTypeDispatch({ source, onJumpToPdfRegion, onJumpToExtractedTable }: DispatchProps) {
  switch (source.type) {
    case "pdf_region":
      return <PdfRegionSourceRenderer source={source} onJumpToRegion={onJumpToPdfRegion} />;
    case "web_url":
      return <WebUrlSourceRenderer source={source} />;
    case "user_input":
      return <UserInputSourceRenderer source={source} />;
    case "extracted_table":
      return (
        <ExtractedTableSourceRenderer source={source} onJumpToTable={onJumpToExtractedTable} />
      );
    default:
      return (
        <div data-testid="source-renderer-unknown" className="text-ink-medium text-sm">
          Unknown source type: <span className="font-mono">{source.type}</span>
        </div>
      );
  }
}
