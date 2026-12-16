"use client";

/**
 * Sprint 31 (A.3) → Sprint 41 → Wave 2.1 → Wave 3.0 → S4 (Batch B) — DocTabs.
 *
 * Horizontal tab list rendering one chip per open doc tab. Self-
 * subscribes to two stores:
 *
 *   - useWorkspaceStore.openTabs — the ordered list of open tabs
 *     (analyst-ordered: insertion order until a tab is dragged, see
 *     moveTab). Each tab carries a `live` flag so cold tabs render
 *     dimmer.
 *   - useDocumentStore.activeDocumentId / docsById — the active tab is
 *     whichever id matches activeDocumentId, and we read each tab's
 *     title + format off the document-store row.
 *
 * S4 (Batch B) — the strip rebuilt around one rule: the empty space
 * beside the tabs belongs to the "+" alone.
 *
 *   - B3. Chips share the available width (flex-basis 180px, floor
 *     96px) and the list scrolls once they hit the floor, with chevron
 *     buttons + edge fades on whichever side has more to reach. The
 *     active chip is scrolled into view when it changes. The "+" moved
 *     OUT of the scroller so it can never scroll away.
 *   - B4. Reload, expand and close live INSIDE the active tab as three
 *     buttons of the same size and hit area. Inactive tabs keep icon,
 *     name, dot and a hover-revealed close.
 *   - B5. The right rail is gone. The save status it used to print is
 *     the active tab's status-dot tooltip; the last-save-error chip is
 *     the one thing that still renders beside the tabs, and only when
 *     a save has actually failed.
 *   - B7. A pptx tab carries its Review control inside the active chip.
 *     (The deck action moved the other way — into the simple.doc
 *     editor's own toolbar row; see simpledoc-toolbar.tsx.)
 *   - B8. Chips are @dnd-kit sortables. A 5px activation distance keeps
 *     a plain click an activation and a double-click a rename; the drop
 *     calls workspace-store's moveTab, which the existing layout
 *     persistence carries across a reload.
 *
 * Wave 3.0 — the strip moved out of the global AppHeader and into
 * DocPanel itself (see doc-panel.tsx for the mount point). Joshua's
 * directive: "align the document icons to the left start of the
 * document/reader panel. Unlike Moe/Canvas, these icons move (and
 * condense when many) as the left document editor/reader container
 * boundary moves." By mounting inside DocPanel the strip naturally
 * inherits the panel's width contract — dragging the panel's
 * left-edge ResizeHandle drags the tabs along with it.
 *
 * Side effect — when the doc panel is closed (`docPanelOpen=false`)
 * the strip disappears with it. That's a deliberate shift from the
 * Wave 2.1 "global navigation chrome" model: tabs now belong to the
 * panel, and the [Doc] toggle in the AppHeader is the always-visible
 * affordance for reopening the panel (tabs return when the panel does).
 *
 * Wave 2.1 — promoted into the global AppHeader (superseded by 3.0).
 * What survives from it:
 *   - Active-tab visual: `bg-paper-sand`, the same affordance the
 *     [Moe][Canvas][Doc] cluster buttons use for their active state.
 *   - Tab click behavior: clicking ANY tab calls
 *     `activateTabAndOpenPane(docId)` — activate the tab AND ensure
 *     the doc pane is open in a single set() call. Closing the doc
 *     pane used to orphan the tabs; now the user clicking a tab means
 *     "show me this doc," and the pane comes back if it had been closed.
 *
 * Sprint 41 — Canvas tab retired. Pre-41 the strip carried an
 * always-present "Canvas" tab that flipped docPanelOpen to mimic a
 * mutually-exclusive Canvas/Doc tab pair. Sprint 41's header
 * [Moe][Canvas][Doc] toggle group made that redundant. When openTabs
 * is empty the component renders null.
 *
 * Sprint 34 follow-up — chrome consolidation. The doc-panel used to
 * render a second row above its viewer (title input + save status +
 * last-save-error chip + Moe button + fullscreen toggle + close X).
 * That stacked ~72px of chrome above every doc on a 13" floor and
 * duplicated the title (also shown in each tab below). The strip
 * absorbed those affordances; S4 finished the job by moving the last
 * of them inside the active tab. Title editability isn't lost: the
 * workspace-documents-panel sidebar provides kebab → Rename for every
 * doc (Sprint 3 / G-2 re-adds double-click rename on the tab itself
 * too — see the RENAME_GUARD_MS comment below for why it was pulled in
 * Sprint 14 and how the re-add avoids that race).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, Plus, RotateCw, X } from "lucide-react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { toast } from "@simplesurface/ui";
import { OfficeIcon } from "@/components/icons/office-icon";
import { useDocumentStore } from "@/lib/document-store";
import { isPlainFileDoc } from "@/lib/plain-file";
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";
import { FullscreenToggleButton } from "./fullscreen-toggle-button";
import { ReportReviewButton } from "./report-review-button";
import { DocHeaderActionsSlot } from "./doc-header-actions";

/**
 * The slide review (Moe checks a PPTX and leaves comments) is retired and parked (Joshua, 22 Oct 2026): its button is
 * off the screen. The engine (report-review-button.tsx, lib/report-review.ts, the API's /documents/:id/review) stays;
 * the API's routes are unmounted by its own SLIDE_REVIEW_ON (routes/documents/review.ts). Set both to true to bring
 * the review back.
 */
const SLIDE_REVIEW_ON = false;

/**
 * Sprint 3 (G-2) — re-adding double-click-to-rename on the tab itself.
 *
 * Sprint 14 removed this affordance from the SIDEBAR row (see
 * workspace-documents-panel.tsx's Sprint-14 comment) because a
 * double-click on a freshly-created row raced document-store's
 * `createDocument`: that action's own `set()` call sets
 * `activeDocumentId` to the new doc's id in the SAME tick the row is
 * inserted, so there is no "pre-gesture not-yet-active" state to key
 * a guard off of — by the time the first mousedown of the dblclick
 * fires, the row already reads as active.
 *
 * The tab strip has a piece of state the sidebar row doesn't:
 * `OpenTab.openedAt`, a timestamp stamped once, at tab-creation, that
 * never gets touched again by activation (`activateTab` only bumps
 * `lastActiveAt`). That gives a guard that doesn't depend on activity
 * ordering at all — "was this tab opened within the last instant,
 * regardless of why" — which sidesteps the Sprint 14 race entirely
 * rather than trying to out-clever it: a tab created 50ms ago suppresses
 * dblclick-to-rename for a beat; a tab that's been open for any
 * meaningful amount of time (including one the user just clicked to
 * switch to — activation doesn't touch openedAt) renames normally.
 */
const RENAME_GUARD_MS = 750;

/**
 * S4 (B8) — a drag only starts after the pointer travels this far, so
 * a plain click still activates the tab and a double-click still opens
 * the rename input. Same value as the sidebar's document rows.
 */
const DRAG_ACTIVATION_DISTANCE_PX = 5;

/**
 * S4 (B4) — one class for every icon button inside a tab: same box,
 * same hit area, same hover. Reload, expand and close differ only in
 * their icon.
 */
const TAB_CONTROL_CLASS =
  "flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-light transition-colors duration-fast hover:bg-paper-parchment hover:text-ink-dark cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30";
const TAB_CONTROL_ICON_SIZE = 13;

/**
 * S4 (B3) — how close to an end counts as being at it, when deciding
 * whether that side's chevron and fade have anything to point at.
 */
const AT_EDGE_TOLERANCE_PX = 2;

/**
 * Format → icon mapping. The OfficeIcon kinds are "word" | "ppt" |
 * "excel" | "pdf" — note "excel" (NOT "xlsx") for the spreadsheet
 * format. PDFs use OfficeIcon for visual parity with the sidebar
 * doc list; image / other formats fall back to a generic FileText
 * since there's no inline-editor surface for them (and openTab()
 * skips them anyway, so this branch should be unreachable in
 * practice — kept defensive).
 */
function formatIcon(format: OpenTab["format"]) {
  if (format === "docx") return <OfficeIcon kind="word" size={14} />;
  if (format === "pptx") return <OfficeIcon kind="ppt" size={14} />;
  if (format === "xlsx") return <OfficeIcon kind="excel" size={14} />;
  if (format === "pdf") return <OfficeIcon kind="pdf" size={14} />;
  if (format === "simpledoc") return <OfficeIcon kind="simpledoc" size={14} />;
  if (format === "simpleslides") return <OfficeIcon kind="simpleslides" size={14} />;
  return <FileText size={14} className="text-ink-medium" />;
}

export function DocTabs() {
  const openTabs = useWorkspaceStore((s) => s.openTabs);
  // Wave 2.1 — combined action: activate the tab AND ensure the doc
  // pane is open. Clicking any tab should always reveal the doc
  // surface. `activateTab` is intentionally left in place for other
  // call sites that depend on the pure-switch semantics.
  const activateTabAndOpenPane = useWorkspaceStore((s) => s.activateTabAndOpenPane);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const moveTab = useWorkspaceStore((s) => s.moveTab);
  const reconcileOpenTabsWithDocuments = useWorkspaceStore((s) => s.reconcileOpenTabsWithDocuments);
  // Sprint 3 (F-1) — manual reload affordance. Bumps the active doc's
  // remount counter in workspace-store, which doc-panel.tsx folds into
  // that tab's mount key — a full teardown/rebuild of the viewer for
  // the "stuck loading" case (no error surfaced yet, so OnlyOfficeEditor's
  // own internal retry-on-error UI never appears).
  const bumpDocReloadKey = useWorkspaceStore((s) => s.bumpDocReloadKey);
  const activeDocumentId = useDocumentStore((s) => s.activeDocumentId);
  const docsById = useDocumentStore((s) => s.docsById);

  // Sprint 3 (G-2) — double-click-to-rename local state. See the
  // module-level comment above RENAME_GUARD_MS for the race this
  // guards against. renameValue is a local draft; nothing writes
  // through to document-store until the input commits (Enter / blur).
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  function startRename(tab: OpenTab, currentTitle: string) {
    if (Date.now() - tab.openedAt < RENAME_GUARD_MS) return;
    setRenameValue(currentTitle);
    setRenamingTabId(tab.docId);
  }

  function commitRename(docId: string) {
    const title = renameValue.trim();
    setRenamingTabId(null);
    if (!title) return;
    useDocumentStore
      .getState()
      .renameDocument(docId, title)
      .catch((err: unknown) => {
        toast(`Couldn't rename — ${err instanceof Error ? err.message : "unknown error"}`);
      });
  }

  // Sprint 34 — save-status state. S4 (B5): it no longer prints as text
  // beside the tabs; it is the active tab's status-dot tooltip.
  // Per-field selectors avoid re-render churn on unrelated store updates.
  const isDirty = useDocumentStore((s) => s.isDirty);
  const isSaving = useDocumentStore((s) => s.isSaving);
  const lastSavedAt = useDocumentStore((s) => s.lastSavedAt);
  const saveError = useDocumentStore((s) => s.saveError);
  const activeDoc = useDocumentStore((s) =>
    s.activeDocumentId ? (s.docsById[s.activeDocumentId] ?? null) : null
  );
  const lastSaveError = activeDoc?.lastSaveError ?? null;

  const savedLabel = useMemo(() => {
    if (isSaving) return "Saving…";
    if (saveError) return "Save failed";
    if (isDirty) return "Unsaved";
    if (lastSavedAt) {
      const diff = Date.now() - lastSavedAt.getTime();
      if (diff < 10_000) return "Saved · just now";
      const mins = Math.floor(diff / 60_000);
      if (mins < 1) return "Saved";
      return `Saved · ${mins}m ago`;
    }
    return "";
  }, [isSaving, saveError, isDirty, lastSavedAt]);

  // Sprint 13 (A5) — surface server-tracked save failures.
  const lastSaveErrorWarning = useMemo(() => {
    if (!lastSaveError) return null;
    const ageMs = Date.now() - new Date(lastSaveError).getTime();
    if (ageMs > 60 * 60 * 1000) return null; // older than 1h → stale
    return new Date(lastSaveError).toLocaleString();
  }, [lastSaveError]);

  // Read-only formats (PDF, plain files) have nothing to save, so their dot carries
  // no status and their error chip never renders.
  const isReadOnlyFormat =
    activeDoc?.format === "pdf" || (activeDoc ? isPlainFileDoc(activeDoc) : false);
  const visibleTabs = useMemo(
    () => openTabs.filter((tab) => docsById[tab.docId]),
    [docsById, openTabs]
  );

  useEffect(() => {
    if (visibleTabs.length !== openTabs.length) {
      reconcileOpenTabsWithDocuments();
    }
  }, [openTabs, reconcileOpenTabsWithDocuments, visibleTabs]);

  // ── S4 (B3) — scroll affordance ──────────────────────────────────
  // The chevrons and the edge fades render only for a side that has
  // more tabs behind it, so a strip that fits shows neither.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabNodes = useRef(new Map<string, HTMLElement>());
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const syncOverflow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    // Sub-pixel slack. The scroller carries left padding and fractional
    // chip widths, so "scrolled to the start" lands a pixel or two off
    // zero — enough to keep a chevron pointing at nothing.
    const left = el.scrollLeft > AT_EDGE_TOLERANCE_PX;
    const right = el.scrollLeft < maxScroll - AT_EDGE_TOLERANCE_PX;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    syncOverflow();
    const el = scrollerRef.current;
    if (!el) return;
    // `scroll` tracks a smooth scroll while it runs; `scrollend` is the
    // one that fires at the resting position (a measurement taken
    // mid-animation reads the old edge and leaves a chevron up).
    el.addEventListener("scroll", syncOverflow, { passive: true });
    el.addEventListener("scrollend", syncOverflow);
    // The panel's left edge is draggable, so the strip's width changes
    // without any tab changing — observe the box, not just the list.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncOverflow);
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", syncOverflow);
      el.removeEventListener("scrollend", syncOverflow);
      observer?.disconnect();
    };
  }, [syncOverflow, visibleTabs.length]);

  const scrollTabs = useCallback((direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(120, Math.round(el.clientWidth * 0.6)) * direction;
    if (typeof el.scrollBy === "function") el.scrollBy({ left: step, behavior: "smooth" });
    else el.scrollLeft += step;
  }, []);

  const registerTabNode = useCallback((docId: string, node: HTMLElement | null) => {
    if (node) tabNodes.current.set(docId, node);
    else tabNodes.current.delete(docId);
  }, []);

  // Keep the active tab reachable: activating or opening one scrolls it
  // back into view rather than leaving the analyst looking at a strip
  // whose highlighted chip is off-screen.
  //
  // Timing matters. A chip grows the moment it becomes active — it
  // gains three controls and, for a deck, the Review pill — so a scroll
  // issued in the same commit aims at the narrower box and leaves the
  // chip's right end short of view. Wait for layout, then keep
  // following the node: the ResizeObserver re-reveals it when it
  // settles at its active width, and again whenever the panel's width
  // changes under it.
  useEffect(() => {
    if (!activeDocumentId) return;
    const node = tabNodes.current.get(activeDocumentId);
    if (!node) return;
    const reveal = () => {
      if (typeof node.scrollIntoView !== "function") return;
      node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    };
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(reveal);
    });
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(frame);
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [activeDocumentId, visibleTabs.length]);

  // ── S4 (B8) — drag to reorder ────────────────────────────────────
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: DRAG_ACTIVATION_DISTANCE_PX },
    })
  );

  const handleDragEnd = useCallback(
    (e: DragEndEvent) => {
      const { active, over } = e;
      if (!over || active.id === over.id) return;
      // Index into openTabs (what moveTab addresses), not into
      // visibleTabs — the two differ for the frame a deleted doc's tab
      // is still in the store.
      const toIndex = openTabs.findIndex((t) => t.docId === String(over.id));
      if (toIndex < 0) return;
      moveTab(String(active.id), toIndex);
    },
    [moveTab, openTabs]
  );

  if (openTabs.length === 0) return null;
  if (visibleTabs.length === 0) return null;

  return (
    // Wave 3.1 hotfix — intrinsic strip height + chrome: a fixed `h-9`
    // strip-at-top register (NOT `h-full`, which stretched the strip to
    // the full panel height and floated the chips in the middle of the
    // panel), a thin bottom border so the strip reads as a distinct
    // band above the viewer, and the cream background that matches the
    // doc-panel's own bg-paper-cream.
    <div
      role="tablist"
      data-testid="doc-tabs-strip"
      className="flex h-9 items-center border-b border-paper-parchment bg-paper-cream min-w-0"
    >
      {/* Both chevrons hold their slot whenever the strip overflows at
          all, and the one with nothing behind it goes inert. If a chevron
          appeared and vanished instead, the scroller would change width
          under a scroll that was aimed at the old width — the last tab
          stopped 20px short of view. */}
      {overflow.left || overflow.right ? (
        <ScrollTabsButton direction="left" inert={!overflow.left} onClick={() => scrollTabs(-1)} />
      ) : null}

      {/* The scroller sizes to its content (no flex-1) so the "+" sits
          immediately after the last tab while the strip has room, and
          shrinks — tabs compacting to their floor, then scrolling —
          once it doesn't. `min-w-0` is what lets it shrink at all. */}
      <div className="relative flex min-w-0 items-center">
        <div
          ref={scrollerRef}
          data-testid="doc-tabs-scroller"
          // The native scrollbar is hidden: in a 36px strip it draws a
          // bar under the chips and pushes them up. The chevrons and
          // the fades are the affordance instead. `scroll-px-5` keeps
          // scrollIntoView("nearest") from parking a chip's right end
          // under the fade, which is exactly as wide.
          className="flex items-center gap-1 overflow-x-auto overflow-y-hidden min-w-0 pl-1.5 scroll-px-5"
          data-no-scrollbar
        >
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={visibleTabs.map((t) => t.docId)}
              strategy={horizontalListSortingStrategy}
            >
              {visibleTabs.map((tab) => {
                const doc = docsById[tab.docId];
                if (!doc) return null;
                const isActive = tab.docId === activeDocumentId;
                return (
                  <DocTabChip
                    key={tab.docId}
                    tab={tab}
                    title={doc.title}
                    isActive={isActive}
                    isRenaming={renamingTabId === tab.docId}
                    renameValue={renameValue}
                    // B5 — the status the right rail used to print, on
                    // the dot of the tab it describes.
                    statusLabel={isActive && !isReadOnlyFormat ? savedLabel : ""}
                    // B7 — only a presentation carries the Review pill.
                    showReview={SLIDE_REVIEW_ON && isActive && doc.format === "pptx"}
                    registerNode={registerTabNode}
                    onActivate={() => activateTabAndOpenPane(tab.docId)}
                    onStartRename={() => startRename(tab, doc.title)}
                    onRenameChange={setRenameValue}
                    onRenameCommit={() => commitRename(tab.docId)}
                    onRenameCancel={() => setRenamingTabId(null)}
                    onReload={() => bumpDocReloadKey(tab.docId)}
                    onClose={() => closeTab(tab.docId)}
                  />
                );
              })}
            </SortableContext>
          </DndContext>
        </div>
        {/* Edge fades — the chips run under them, so a half-cut chip
            reads as "there is more this way" rather than as a bug. */}
        {overflow.left ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-paper-cream to-transparent"
          />
        ) : null}
        {overflow.right ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-paper-cream to-transparent"
          />
        ) : null}
      </div>

      {overflow.left || overflow.right ? (
        <ScrollTabsButton direction="right" inert={!overflow.right} onClick={() => scrollTabs(1)} />
      ) : null}

      {/* WX-2 — the new-document panel (Ask Moe, blank documents,
          upload) over the open tabs. S4 (B3): pinned outside the
          scroller, so it stays put at every tab count. */}
      <button
        type="button"
        onClick={() => {
          useDocumentStore.getState().showNewDocument();
          useWorkspaceStore.getState().setDocPanelOpen(true);
        }}
        data-testid="doc-tabs-new"
        aria-label="New simpledoc"
        title="New simpledoc"
        aria-pressed={!activeDocumentId}
        className={
          "ml-1 mr-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-light transition-colors duration-fast hover:bg-paper-parchment hover:text-ink-dark" +
          (activeDocumentId ? "" : " bg-paper-parchment text-ink-dark")
        }
      >
        <Plus size={13} />
      </button>

      {/* Sprint 13 (A5) → S4 (B5) — the one thing besides the tabs and
          the "+" that may occupy the strip, and only when a save has
          actually failed. */}
      {/* The active document's own buttons (a deck's Edit and Versions, a simplesheet's Versions) sit at the right
          end, so the document needs no bar of its own under the strip (doc-header-actions.tsx). */}
      <div className="ml-auto flex shrink-0 items-center gap-2 pl-2 pr-2">
        {!isReadOnlyFormat && lastSaveErrorWarning ? (
          <span
            data-testid="doc-panel-last-save-error"
            title={`Last save attempt failed at ${lastSaveErrorWarning}. Re-save to retry.`}
            className="shrink-0 text-[11px] font-medium text-semantic-error bg-semantic-error/10 border border-semantic-error/25 rounded-sm px-2 py-px"
          >
            Last save failed
          </span>
        ) : null}
        <DocHeaderActionsSlot />
      </div>
    </div>
  );
}

/**
 * S4 (B3) — one of the two scroll chevrons. A real button so it is
 * keyboard reachable; it only renders while that side has tabs behind
 * it, so it never sits there doing nothing.
 */
function ScrollTabsButton({
  direction,
  inert,
  onClick,
}: {
  direction: "left" | "right";
  inert: boolean;
  onClick: () => void;
}) {
  const label = direction === "left" ? "Scroll tabs left" : "Scroll tabs right";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={inert}
      aria-label={label}
      title={inert ? undefined : label}
      data-testid={`doc-tabs-scroll-${direction}`}
      className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-ink-light transition-colors duration-fast hover:bg-paper-parchment hover:text-ink-dark cursor-pointer disabled:cursor-default disabled:opacity-25 disabled:hover:bg-transparent disabled:hover:text-ink-light"
    >
      {direction === "left" ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
    </button>
  );
}

/**
 * One tab chip. Also the drag handle for its own reorder (B8): the
 * whole chip carries the sortable listeners, which the pointer sensor's
 * distance constraint keeps compatible with click-to-activate and
 * double-click-to-rename. The controls inside the chip stop the
 * pointer event themselves, so pressing a button never starts a drag.
 */
function DocTabChip({
  tab,
  title,
  isActive,
  isRenaming,
  renameValue,
  statusLabel,
  showReview,
  registerNode,
  onActivate,
  onStartRename,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onReload,
  onClose,
}: {
  tab: OpenTab;
  title: string;
  isActive: boolean;
  isRenaming: boolean;
  renameValue: string;
  statusLabel: string;
  showReview: boolean;
  registerNode: (docId: string, node: HTMLElement | null) => void;
  onActivate: () => void;
  onStartRename: () => void;
  onRenameChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const renameInputRef = useRef<HTMLInputElement>(null);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.docId,
    // A chip being renamed is a text field, not a handle.
    disabled: isRenaming,
    // dnd-kit would otherwise stamp role="button" over role="tab".
    attributes: { role: "tab", tabIndex: 0 },
  });

  useEffect(() => {
    if (!isRenaming) return;
    const frame = requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [isRenaming]);

  // Wave 2.1 — active state uses `bg-paper-sand` to mirror the
  // [Moe][Canvas][Doc] cluster's active visual. Inactive live tabs
  // hover-tint to `bg-paper-sand` + `text-accent-amber` (matching the
  // cluster buttons' hover state). Cold tabs (live=false) stay dimmer
  // at `text-ink-light` to telegraph the "remount on click" cost.
  //
  // S4 (B3) — widths: every chip wants 180px and gives ground down to
  // 96px as more open, which is the point at which the list starts
  // scrolling instead. At that floor an inactive chip spends its width
  // on the icon, about seven characters and the dot — its close button
  // is out of flow (see below), the way a browser tab's is. The active
  // chip is the exception: it carries the Review pill and three
  // buttons, so it is content-sized and never shrinks (its title
  // truncates against max-w instead). Squeezing an active tab would
  // push its reload and close affordances out of reach. 240px is the
  // cap: wider than that and one active tab eats half a 640px panel.
  const tabClasses = [
    "group relative flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium",
    isActive
      ? // A deck's active chip also carries the Moe review button (an
        // icon since 22 Oct), so it gets that button's room and a gap;
        // the title keeps a readable floor either way (see below).
        `flex-[0_0_auto] min-w-[140px] ${showReview ? "max-w-[264px]" : "max-w-[240px]"} bg-paper-sand text-ink-dark`
      : tab.live
        ? "flex-[1_1_180px] min-w-[96px] max-w-[180px] text-ink-medium hover:bg-paper-sand hover:text-accent-amber"
        : "flex-[1_1_180px] min-w-[96px] max-w-[180px] text-ink-light hover:bg-paper-sand",
    isDragging ? "opacity-80" : "",
  ].join(" ");

  return (
    <div
      {...attributes}
      {...listeners}
      ref={(node) => {
        setNodeRef(node);
        registerNode(tab.docId, node);
      }}
      role="tab"
      tabIndex={0}
      aria-selected={isActive}
      data-testid={`doc-tab-${tab.docId}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onClick={() => {
        if (isRenaming) return;
        onActivate();
      }}
      onDoubleClick={() => onStartRename()}
      onKeyDown={(e) => {
        if (isRenaming) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onActivate();
        }
      }}
      className={tabClasses}
    >
      <span className="shrink-0">{formatIcon(tab.format)}</span>
      {isRenaming ? (
        <input
          ref={renameInputRef}
          value={renameValue}
          onChange={(e) => onRenameChange(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            // Sprint 3 (G-2) — stop propagation so the parent tab's
            // onKeyDown (Enter/Space → activate) doesn't ALSO fire
            // while the rename input has focus.
            e.stopPropagation();
            if (e.key === "Enter") onRenameCommit();
            if (e.key === "Escape") onRenameCancel();
          }}
          onBlur={onRenameCommit}
          data-testid={`doc-tab-rename-input-${tab.docId}`}
          className="w-24 min-w-0 flex-1 bg-transparent border-b border-accent-amber outline-none text-[12px] text-ink-dark"
        />
      ) : (
        <span className={`flex-1 truncate ${isActive ? "min-w-[72px]" : "min-w-0"}`}>{title}</span>
      )}
      {/* S4 (B5) — the dot is the save-status surface for the active
          tab: same wording the right-rail text used to print. On every
          other tab it stays a decorative live/cold marker. */}
      <span
        data-testid={`doc-tab-status-${tab.docId}`}
        role={statusLabel ? "img" : undefined}
        aria-label={statusLabel || undefined}
        aria-hidden={statusLabel ? undefined : "true"}
        title={statusLabel || undefined}
        className={[
          "h-1.5 w-1.5 shrink-0 rounded-full",
          tab.live ? "bg-semantic-success" : "bg-paper-parchment",
        ].join(" ")}
      />
      {showReview ? (
        // Report review — Moe checks the open deck and leaves findings
        // as slide comments. Wrapped so pressing it neither activates
        // the tab, nor opens the rename input, nor starts a drag.
        <ControlSlot>
          <ReportReviewButton documentId={tab.docId} />
        </ControlSlot>
      ) : null}
      {isActive ? (
        <>
          {/*
            Sprint 3 (F-1) — manual reload. No retry affordance existed
            for a document stuck loading (config fetch hanging, plugin
            never posting `ready`): OnlyOfficeEditor's own Retry button
            only appears once `error` is set, which a hang never trips.
            S4 (B4) moved it from the right rail into the active tab,
            where it reloads that tab's document.
          */}
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onReload();
            }}
            data-testid="doc-panel-reload-button"
            title={tab.format === "simpledoc" ? "Reload simpledoc" : "Reload file"}
            aria-label={tab.format === "simpledoc" ? "Reload simpledoc" : "Reload file"}
            className={TAB_CONTROL_CLASS}
          >
            <RotateCw size={TAB_CONTROL_ICON_SIZE} />
          </button>
          <ControlSlot>
            <FullscreenToggleButton
              className={TAB_CONTROL_CLASS}
              iconSize={TAB_CONTROL_ICON_SIZE}
            />
          </ControlSlot>
        </>
      ) : null}
      <button
        type="button"
        aria-label={`Close ${title}`}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className={[
          TAB_CONTROL_CLASS,
          "hover:text-semantic-error",
          // Wave 3.1 — the close is always visible on the ACTIVE tab
          // (the analyst's current doc, where a quick close is most
          // likely) and hover-to-reveal on inactive tabs to keep the
          // strip calm.
          //
          // S4 (B3 fix) — on an inactive chip it is also OUT OF FLOW.
          // In flow it charged 20px of a 96px chip for something that
          // isn't even painted at rest, which left one letter of the
          // title; browsers do the same thing, floating the close over
          // the tab's right end. `bg-paper-sand` matches the chip's
          // hover fill, so the revealed button covers the title tail
          // and the dot cleanly instead of sitting on top of them.
          isActive
            ? ""
            : "absolute right-1 top-1/2 -translate-y-1/2 bg-paper-sand opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
        ].join(" ")}
      >
        <X size={TAB_CONTROL_ICON_SIZE} />
      </button>
    </div>
  );
}

/**
 * Wrapper for a control that owns its own <button> (the fullscreen
 * toggle, the Review pill). role="presentation" tells AT to ignore the
 * wrapper — the real button inside is the interactive element — while
 * the handlers keep the chip's click / double-click / drag from firing
 * underneath it. The onKeyDown stops only the keys the chip itself
 * acts on (Enter / Space → activate), so pressing them on the inner
 * button doesn't also activate the tab. Everything else bubbles: S4
 * (D16) found that stopping every key here swallowed Esc, so the
 * analyst who had just clicked "Enter fullscreen" — focus still on
 * that button — could not press Esc to leave.
 */
function ControlSlot({ children }: { children: React.ReactNode }) {
  return (
    <span
      role="presentation"
      className="shrink-0"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      }}
    >
      {children}
    </span>
  );
}
