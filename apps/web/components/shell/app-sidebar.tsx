"use client";

/**
 * App sidebar — the open workspace's documents and files (Home v3 round 2).
 *
 * Top to bottom:
 *
 *   1. Header row: the workspace's name and the collapse chevron (on a phone, a close button).
 *   2. The open workspace's documents and files only: WorkspaceDocumentsPanel, with its format icons, "+" menu,
 *      inline rename, soft delete and "Move to…". Files dragged in from the computer anywhere on the sidebar are
 *      added to this workspace (same upload path as the empty document panel: lib/workspace-upload.ts).
 *   3. Footer: balance and Add funds, the usage chip, and the bin.
 *
 * The list of every workspace, its folders and colour dots are gone from here. Moving between workspaces and
 * every workspace action (rename, archive, delete, duplicate, folders) live in the top-bar switcher and its
 * "All workspaces" dialog (workspace-switcher.tsx, all-workspaces-dialog.tsx). The sidebar shows inside a
 * workspace only ((app)/layout.tsx).
 *
 * Phone width (walk bug 7): it starts folded to its 48px rail and opens OVER the content, with a close button,
 * a backdrop, Escape, and a fold on every change of page.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { ChevronLeft, ChevronRight, Trash2, Upload, X } from "lucide-react";
import { cn } from "@simplesurface/ui";
// Sprint 20A — analyst usage chip rendered in the sidebar footer.
import { CreditChip } from "@/components/shell/credit-chip";
import { TopUpButton } from "@/components/credits/top-up-dialog";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { useIsPhone } from "@/lib/use-media-query";
import { useFileDropZone } from "@/lib/use-file-drop-zone";
import { uploadFilesToWorkspace } from "@/lib/workspace-upload";
import { SIDEBAR_COPY } from "@/lib/home/home-copy";
import { WorkspaceDocumentsPanel } from "./workspace-documents-panel";
import { PeopleMarker } from "@/components/collab/markers";
// Comms — the invite guide: above the footer, for an owner alone in the workspace.
import { InviteGuide } from "@/components/guides/first-step-guides";
// Sprint 24 — the recently-deleted bin lives in the sidebar footer.
import { RecentlyDeletedPanel } from "./recently-deleted-panel";
import { SidebarFootRail, SidebarFootRow } from "./sidebar-foot";

/** The open workspace's id, from the URL: a brand-new workspace isn't in the workspace list yet. */
/**
 * A modal dialog, or a popover menu on top (a document's ⋯ menu): it takes Escape first. Non-modal panels
 * (aria-modal="false", Moe's) don't count.
 */
const MODAL_ON_TOP =
  '[role="dialog"]:not([aria-modal="false"]), [role="alertdialog"], [role="menu"]';

export function workspaceIdFromPath(pathname: string | null): string | null {
  const match = pathname?.match(/^\/workspace\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]!) : null;
}

/**
 * S4 (D16): full-screen is document-only, so the sidebar steps out there. Nothing here writes
 * `sidebarCollapsed` for that — the flag is the analyst's, so leaving full-screen restores the row they had.
 */
export function AppSidebar() {
  const pathname = usePathname();
  const workspaceId = workspaceIdFromPath(pathname);
  const activeWorkspace = useWorkspaceStore((s) => s.activeWorkspace);
  const workspaceName =
    activeWorkspace && activeWorkspace.id === workspaceId ? activeWorkspace.name : null;
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  // Launch A-N5: a company's admin gets Add funds for the company's balance in the footer.
  const { orgRole } = useAuth();
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const setSidebarCollapsed = useWorkspaceStore((s) => s.setSidebarCollapsed);
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  // 2026-05-15 — drag-resize: the live drag width wins while dragging; pointerup commits it to the store.
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const recentlyDeletedOpen = useWorkspaceStore((s) => s.recentlyDeletedOpen);
  const toggleRecentlyDeleted = useWorkspaceStore((s) => s.toggleRecentlyDeleted);
  const setRecentlyDeletedOpen = useWorkspaceStore((s) => s.setRecentlyDeletedOpen);
  // Org-truthful billing: Add funds only once the account is known to pay for itself (CreditChip resolves it).
  const [creditsScope, setCreditsScope] = useState<"user" | "org" | null>(null);

  // Esc closes the bin popover.
  useEffect(() => {
    if (!recentlyDeletedOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setRecentlyDeletedOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recentlyDeletedOpen, setRecentlyDeletedOpen]);

  // A change of page closes the bin popover.
  useEffect(() => {
    if (recentlyDeletedOpen) setRecentlyDeletedOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Walk bug 7 — on a phone the sidebar starts folded (its 48px rail) and opens OVER the content, never beside it:
  // at 375px a 256px column left Moe's panel ~118px and clipped its text. A layout effect, so the open rail never
  // paints first. Leaving the page or pressing Escape folds it again; the backdrop and the close button do too.
  const isPhone = useIsPhone();
  const foldedForPhoneRef = useRef(false);
  useLayoutEffect(() => {
    if (!isPhone) {
      foldedForPhoneRef.current = false;
      return;
    }
    if (foldedForPhoneRef.current) return;
    foldedForPhoneRef.current = true;
    setSidebarCollapsed(true);
  }, [isPhone, setSidebarCollapsed]);
  useEffect(() => {
    if (isPhone) setSidebarCollapsed(true);
    // Only a change of page folds it; the open/close itself is the analyst's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  const phoneOverlay = isPhone && !sidebarCollapsed;
  const phoneCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!phoneOverlay) return;
    // Review N-4 — focus moves into the overlay, onto its close button.
    phoneCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Review N-3 — Escape belongs to whatever sits on top: the bin's popover or a dialog (Move to…) closes
      // first; only a second Escape folds the sidebar.
      // Walk F2 — only a modal on top counts. Moe's panel is a dialog too, but a non-modal one (aria-modal="false",
      // open by default in a workspace), so it must not swallow the sidebar's Escape.
      if (document.querySelector(MODAL_ON_TOP)) return;
      setSidebarCollapsed(true);
    };
    // Walk H1 — in the capture phase, so the overlay hears Escape before the workspace page's own window
    // listener, which cancels every Escape (it keeps the browser from leaving full-screen and the like). The
    // page's handling is untouched: nothing here stops the event.
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [phoneOverlay, setSidebarCollapsed]);

  // Files from the computer dropped anywhere on the sidebar join this workspace. A document row dragged inside
  // the list carries its own type and is ignored here.
  const drop = useFileDropZone({
    enabled: Boolean(workspaceId),
    onFiles: (files) => void uploadFilesToWorkspace(files, workspaceId),
  });

  // S4 (D16) — document-only mode. After every hook above, so the hook order is the same in both modes.
  if (fullScreenEditor) return null;

  const collapsed = sidebarCollapsed;
  // Width contract: folded → the fixed 48px rail; open → the stored width (default 256, [200, 480]), the live
  // drag width while dragging. On a phone the open sidebar floats over the content, so its place in the row
  // stays the 48px rail. No width transition while open, so a drag doesn't lag behind the pointer.
  const expandedWidth = dragWidth ?? sidebarWidth ?? 256;
  const widthStyle: React.CSSProperties =
    collapsed || phoneOverlay ? { width: 48 } : { width: expandedWidth };

  const binButton = (
    <button
      type="button"
      onClick={toggleRecentlyDeleted}
      disabled={!workspaceId}
      aria-label="Recently deleted documents"
      aria-expanded={recentlyDeletedOpen}
      title={
        workspaceId
          ? "Recently deleted documents (last 30 days) — click to restore"
          : "Open a workspace to see its recently-deleted items"
      }
      data-testid="sidebar-recently-deleted-toggle"
      className={cn(
        "w-7 h-7 flex items-center justify-center rounded-md transition-colors duration-fast cursor-pointer",
        recentlyDeletedOpen
          ? "bg-paper-sand text-ink-dark"
          : "text-ink-light hover:bg-paper-sand hover:text-ink-dark",
        !workspaceId && "opacity-40 cursor-not-allowed"
      )}
    >
      <Trash2 size={14} className="flex-shrink-0" />
    </button>
  );

  return (
    <aside
      ref={sidebarRef}
      className={cn(
        // Review N-2 — on a phone the sidebar's place in the row is always the 48px rail (folded, or open as an
        // overlay). CSS says so from the server's first paint, before the fold runs after hydration.
        "relative h-full flex flex-shrink-0 max-md:w-12!",
        collapsed && "transition-[width] duration-base ease-out"
      )}
      style={widthStyle}
      aria-label={SIDEBAR_COPY.landmark}
    >
      {phoneOverlay ? (
        // A pointer target only: the close button inside the overlay is the keyboard's way out (review N-4).
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          data-testid="sidebar-phone-backdrop"
          onClick={() => setSidebarCollapsed(true)}
          className="fixed inset-0 z-40 cursor-default bg-ink-black/30"
        />
      ) : null}
      {!collapsed && !phoneOverlay && (
        <ResizeHandle
          getInitialWidth={() => sidebarRef.current?.getBoundingClientRect().width ?? 256}
          minWidth={200}
          maxWidth={480}
          direction="right"
          onResize={setDragWidth}
          onResizeEnd={(w) => {
            setDragWidth(null);
            setSidebarWidth(w);
          }}
          aria-label="Resize sidebar"
        />
      )}
      {/* The whole sidebar takes files dropped from the computer. */}
      <div
        data-testid="sidebar-panel"
        data-phone-overlay={phoneOverlay || undefined}
        data-drop-active={drop.dragging || undefined}
        className={cn(
          "relative flex flex-col bg-paper-cream border-r border-paper-parchment overflow-hidden",
          phoneOverlay
            ? "fixed inset-y-0 left-0 z-50 w-[min(300px,85vw)] shadow-elevation-2"
            : // Before hydration a phone gets the open layout in a 48px slot: keep it blank until the fold.
              cn("w-full", !collapsed && "max-md:invisible")
        )}
        {...drop.handlers}
      >
        {drop.dragging ? (
          <div
            data-testid="sidebar-drop-highlight"
            aria-hidden
            className="pointer-events-none absolute inset-1 z-20 flex flex-col items-center justify-center gap-1.5 rounded-md border-2 border-dashed border-accent-amber bg-paper-cream/90 px-3 text-center"
          >
            <Upload size={16} className="text-accent-amber-dark" />
            {collapsed && !phoneOverlay ? null : (
              <span className="text-[12.5px] font-medium text-ink-dark">
                {SIDEBAR_COPY.dropHint(workspaceName)}
              </span>
            )}
          </div>
        ) : null}

        {!collapsed ? (
          <div className="flex h-8 items-center gap-1 px-3 flex-shrink-0">
            {workspaceName ? (
              <div
                data-testid="sidebar-workspace-title"
                title={workspaceName}
                className="flex-1 min-w-0 truncate text-left text-[12px] font-medium text-ink-dark cursor-default select-text"
              >
                <span data-testid="sidebar-workspace-title-name">{workspaceName}</span>
              </div>
            ) : (
              <div className="flex-1" />
            )}
            {/* K1 — collaboration: the people marker (switch on, more than one person). */}
            {workspaceName ? <PeopleMarker /> : null}
            {phoneOverlay ? (
              <button
                ref={phoneCloseRef}
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                aria-label={SIDEBAR_COPY.close}
                title={SIDEBAR_COPY.close}
                data-testid="sidebar-phone-close"
                className="ml-auto flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-md cursor-pointer text-ink-medium hover:text-ink-dark hover:bg-paper-sand transition-colors duration-fast"
              >
                <X size={16} />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleSidebar}
                aria-label="Collapse sidebar"
                aria-expanded={true}
                title="Collapse sidebar (Ctrl+\)"
                data-testid="sidebar-edge-toggle"
                className={cn(
                  "ml-auto flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-md cursor-pointer",
                  "text-ink-medium hover:text-ink-dark hover:bg-paper-sand",
                  "transition-colors duration-fast"
                )}
              >
                <ChevronLeft size={14} />
              </button>
            )}
          </div>
        ) : (
          <div className="flex justify-center px-3 py-1 flex-shrink-0">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Expand sidebar"
              aria-expanded={false}
              title="Expand sidebar (Ctrl+\)"
              data-testid="sidebar-edge-toggle"
              className={cn(
                "w-6 h-6 flex items-center justify-center rounded-md cursor-pointer",
                "text-ink-medium hover:text-ink-dark hover:bg-paper-sand",
                "transition-colors duration-fast"
              )}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* The open workspace's documents and files, and nothing else. */}
        <nav className="flex-1 overflow-y-auto px-2 pb-1">
          {!collapsed && workspaceId ? (
            <WorkspaceDocumentsPanel
              key={workspaceId}
              workspaceId={workspaceId}
              isActiveWorkspace
            />
          ) : null}
        </nav>

        {!collapsed && workspaceId ? <InviteGuide /> : null}

        {/* Footer: balance and Add funds; then Help · Send feedback · light/dark and the bin (sidebar-foot.tsx). */}
        <div className="flex-shrink-0">
          {!collapsed ? (
            <>
              {/* S4 UI hygiene — balance and top-up share ONE row; the balance truncates, the button never does.
                  An org member spends the company pool, so there is nothing for them to buy; an org admin gets
                  Add funds for the company's balance (launch A-N5). */}
              <div className="flex min-h-7 items-center gap-2 px-3">
                <div className="min-w-0 flex-1">
                  <CreditChip onScopeChange={setCreditsScope} />
                </div>
                {/* Re-walk N1 — only once the account is known to pay for itself: never while the balance loads,
                    never for an org member (who briefly saw it during a reload). */}
                {creditsScope === "user" ? (
                  <div className="flex-shrink-0">
                    <TopUpButton />
                  </div>
                ) : creditsScope === "org" && (orgRole === "org:admin" || orgRole === "admin") ? (
                  // Launch A-N5: a company's admin adds funds to the company's shared balance (and, before it
                  // exists, sets it up this way). Members never see it; the API refuses them anyway.
                  <div className="flex-shrink-0">
                    <TopUpButton scope="org" />
                  </div>
                ) : null}
              </div>
              <SidebarFootRow trailing={binButton} />
            </>
          ) : (
            <SidebarFootRail trailing={binButton} />
          )}
        </div>

        {/* Sprint 24 — the bin's popover. Backdrop click and Esc close it. */}
        {recentlyDeletedOpen && workspaceId && (
          <>
            <button
              type="button"
              aria-label="Close recently deleted"
              onClick={() => setRecentlyDeletedOpen(false)}
              className="fixed inset-0 z-40 bg-transparent cursor-default"
            />
            <div
              role="dialog"
              aria-label="Recently deleted"
              className={cn(
                "fixed bottom-12 z-50 w-72 max-h-[60vh] bg-paper-white border border-paper-parchment rounded-md shadow-elevation-2 overflow-y-auto",
                collapsed ? "left-12" : "left-3"
              )}
            >
              <div className="px-3 py-2 border-b border-paper-parchment flex items-center justify-between">
                <span className="text-[11px] font-semibold text-ink-medium uppercase tracking-wider">
                  Recently deleted
                </span>
                <button
                  type="button"
                  onClick={() => setRecentlyDeletedOpen(false)}
                  aria-label="Close"
                  className="text-ink-light hover:text-ink-dark text-[11px] cursor-pointer"
                  title="Close (Esc)"
                >
                  Close
                </button>
              </div>
              <RecentlyDeletedPanel workspaceId={workspaceId} />
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
