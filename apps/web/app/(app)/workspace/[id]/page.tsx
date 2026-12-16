"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ReactFlowProvider } from "@xyflow/react";
import { useAuth } from "@clerk/nextjs";
import {
  useWorkspaceStore,
  migrateLegacyMoePanelTab,
  loadWorkspaceLayout,
} from "@/lib/workspace-store";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCanvasLive } from "@/lib/collab/live";
import { stopPeopleRetry, useCollabTeam } from "@/lib/collab/people";
import { clearRemoved, useMembershipStore } from "@/lib/collab/membership";
import { useDocumentStore } from "@/lib/document-store";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { toast } from "@simplesurface/ui";
import { useSessionsStore } from "@/lib/sessions-store";
import { TAB_TITLE } from "@/lib/home/home-copy";
import { useStickyDocumentTitle } from "@/lib/use-sticky-document-title";
import { consumeWorkspaceLaunchIntent } from "@/lib/workspace-launch-intent";
import {
  clearHomeDraftIfSent,
  clearPendingSend,
  consumeCancelledSend,
} from "@/lib/home/home-draft";
import {
  OPEN_RETRY_DELAYS_MS,
  WORKSPACE_OPEN_COPY,
  fetchWorkspaceForOpen,
  leaveRemovedWorkspace,
  recoverFromOpenFailure,
} from "@/lib/workspace-open";
import { CanvasArea } from "@/components/workspace/canvas-area";
import { DocPanel } from "@/components/workspace/doc-panel-lazy";
import { StorylinePane } from "@/components/moe/files/storyline-pane";
import { MoePanel } from "@/components/workspace/moe-panel";
// Sprint 12.5 (2.1): the standalone Sources right-rail was retired;
// sources now live inside the Moe panel as a collapsible section
// (see components/workspace/moe-sources-section.tsx). Citations
// open Moe + expand the section as one action.
import { FullPageViewer } from "@/components/workspace/full-page-viewer";
import { StatusBar } from "@/components/workspace/status-bar";
import { ErrorBoundary } from "@/components/shell/error-boundary";
import { ShortcutsHelpModal } from "@/components/shell/shortcuts-help-modal";
import { isShortcutsHelpKey } from "@/lib/shortcuts-help-key";
// Sources Phase 1 (2026-05-20) — right-edge SourcePane overlay,
// driven by useWorkspaceStore.activeSourceId. Mounted at the
// workspace-page root because the pane is `position: fixed` (z-900);
// it overlays whatever's beneath without claiming a flex slot in the
// canvas/doc row. Sprint 16 shipped the pane component but never
// mounted it; this is the missing wiring.
import { SourcePane } from "@/components/citation/SourcePane";
import { SimpleDataPane } from "@/components/data/simple-data-pane";
// Sprint 37 — always-on doc-tab keyboard shortcuts: Ctrl+Alt+1..9 jump,
// Ctrl+Alt+Tab cycle, Ctrl+Alt+W close. Mounted at the workspace-page
// root so the bindings exist whenever a workspace is open; the hook
// itself reads live store state and skips editable-target events.
import { useDocTabShortcuts } from "@/lib/doc-tab-shortcuts";
import { isPlainFileDoc } from "@/lib/plain-file";
import { useFullScreenEditorShortcuts } from "@/lib/use-fullscreen-editor-shortcuts";
import type { Workspace } from "@simplesurface/shared";

function FullPageViewerShell() {
  const fullPageFile = useWorkspaceStore((s) => s.fullPageFile);
  const closeFullPage = useWorkspaceStore((s) => s.closeFullPage);
  if (!fullPageFile) return null;
  return <FullPageViewer file={fullPageFile} onClose={closeFullPage} />;
}

/**
 * Sources Phase 1 + 1.6 — right-edge SourcePane overlay shell.
 *
 * Mount gate:
 *   - sourcePaneOpen (header [Sources] toggle) OR
 *   - activeSourceId !== null (citation chip / tree-row click)
 *
 * Either condition mounts the pane. The two states map to:
 *   - sourcePaneOpen=true, activeSourceId=null  → library list mode
 *   - activeSourceId !== null                   → source detail mode
 *
 * × close + Escape → setSourcePaneOpen(false), which clears both
 * flags together so the next [Sources] open lands on the library.
 *
 * For pdf_region sources, the onJumpToPdfRegion callback routes
 * through useDocumentStore.switchTo + workspace-store.openTab so
 * the PDF opens in the same DocPanel + PdfViewer uploaded PDFs use.
 * activeSourceId is cleared so the pane closes — the analyst lands
 * in the full PDF surface, not in a tiny preview.
 */
function SourcePaneShell({ workspaceId }: { workspaceId: string }) {
  const activeSourceId = useWorkspaceStore((s) => s.activeSourceId);
  const sourcePaneOpen = useWorkspaceStore((s) => s.sourcePaneOpen);
  const setSourcePaneOpen = useWorkspaceStore((s) => s.setSourcePaneOpen);
  const handleJumpToPdfRegion = useCallback((documentId: string) => {
    // Switch the document store + open a doc tab + ensure the
    // doc panel is visible — same path the sidebar uses to open
    // any PDF. Close the source pane so the analyst lands in the
    // dedicated PDF surface (with page nav + zoom + box-select),
    // not in a 360px snapshot preview. Jump-to-page within the
    // PDF is Phase 2's concern (the PdfViewer doesn't expose a
    // pagination API yet); for now opening the right doc is the
    // load-bearing move.
    useDocumentStore.getState().switchTo(documentId);
    useWorkspaceStore.getState().openTab(documentId, "pdf");
    useWorkspaceStore.getState().setSourcePaneOpen(false);
  }, []);
  if (!sourcePaneOpen && activeSourceId === null) return null;
  return (
    <SourcePane
      workspaceId={workspaceId}
      sourceId={activeSourceId}
      onClose={() => setSourcePaneOpen(false)}
      onJumpToPdfRegion={handleJumpToPdfRegion}
    />
  );
}

function SimpleDataPaneShell() {
  const dataPanelOpen = useWorkspaceStore((s) => s.dataPanelOpen);
  return dataPanelOpen ? <SimpleDataPane /> : null;
}

export default function WorkspacePage() {
  const params = useParams();
  const router = useRouter();
  // Sprint 35 Phase C — URL-param consumer for the standalone-route
  // redirect shims (/studio*, /settings/api-keys → MoePanel tab).
  // The retired routes 302-redirect to /dashboard?moe=...&expert=...
  // and when the user navigates into a workspace those params propagate;
  // we also consume them when the workspace page is the first authed
  // landing surface that mounts. One-shot effect below clears the
  // params after consuming so a refresh doesn't loop the open.
  const searchParams = useSearchParams();
  // Sprint 7 replaced the local token store with Clerk; Sprint 9
  // audit surfaced that the previous `useAuthStore((s) => s.token)`
  // selector always returned `null` under the compat shim, so the
  // guard below (`if (!token) return`) blocked the fetch forever and
  // the page stuck on "Loading workspace…". `useAuth().isLoaded`
  // is the correct signal: wait for Clerk to boot, then fire.
  // `apiFetch` itself reads the live Clerk session token inside.
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  // The store's actions, one selector each: reading the whole store re-rendered the whole page (canvas, simpledoc,
  // chat) on every change to it, a pane resized pixel by pixel included.
  const toggleSidebar = useWorkspaceStore((s) => s.toggleSidebar);
  const toggleMoePanel = useWorkspaceStore((s) => s.toggleMoePanel);
  const toggleDocPanel = useWorkspaceStore((s) => s.toggleDocPanel);
  const toggleCanvas = useWorkspaceStore((s) => s.toggleCanvas);
  const setActiveWorkspace = useWorkspaceStore((s) => s.setActiveWorkspace);
  const activeWorkspaceName = useWorkspaceStore((s) => s.activeWorkspace?.name);
  // Sprint 41 — canvasVisible + docPanelOpen are independent flags
  // driving the inner row's render decisions. Read here so the JSX
  // can short-circuit unmounted panes.
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);
  // #7 fix (2026-06-07) — keep the DocPanel MOUNTED while any document
  // tab is open, even when the panel is "closed" (docPanelOpen=false).
  // DocPanel hides itself with display:none in that state so the
  // OnlyOffice / PDF editor mounts persist instead of cold-reloading on
  // the next open. We unmount only when there are no open tabs at all.
  const hasOpenDocTabs = useWorkspaceStore((s) => s.openTabs.length > 0);
  // Wave 2.1 — DocTabs no longer mounts here; it lives in the global
  // AppHeader as the middle section between the [Moe][Canvas][Doc]
  // cluster and the right rail (Search/Theme/User). This reclaims the
  // ~36px vertical band the standalone strip used to occupy and
  // resolves the documented chip↔pane misalignment (the strip sat
  // in the canvas-area row, so the active chip horizontally lined up
  // with the canvas even when the doc lived in the right-side pane).
  const loadCanvas = useCanvasStore((s) => s.loadCanvas);
  const resetCanvas = useCanvasStore((s) => s.reset);
  const flushPendingSave = useCanvasStore((s) => s.flushPendingSave);
  const addBlock = useCanvasStore((s) => s.addBlock);
  const removeBlock = useCanvasStore((s) => s.removeBlock);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(true);
  /** An ordinary visit whose workspace wouldn't load: the page says so and offers Retry. */
  const [openFailed, setOpenFailed] = useState(false);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const { takeSnapshot, undo, redo } = useCanvasHistory();

  // Sprint 37 — wire doc-tab shortcuts (Ctrl+Alt+1..9, Tab cycle,
  // Ctrl+Alt+W close). Always-on while a workspace page is mounted.
  useDocTabShortcuts();

  // K5 — who is here, and shared blocks changing live: one connection while the workspace is open (canvas shown or
  // not), once a second member is in. Switch off, or a workspace of one: nothing opens.
  const liveTeam = useCollabTeam();
  useCanvasLive(liveTeam ? (workspace?.id ?? null) : null);
  // Collaboration S3 — removed from this workspace (or it went) while it was open: Home, with the line an open that
  // found it gone shows (lib/collab/membership.ts says when; only a 403 or 404 on the workspace itself counts).
  const removedFrom = useMembershipStore((m) => m.removed);
  useEffect(() => {
    if (!removedFrom || removedFrom !== String(params.id)) return;
    clearRemoved();
    stopPeopleRetry(removedFrom);
    leaveRemovedWorkspace(removedFrom);
    router.replace("/dashboard");
  }, [removedFrom, params.id, router]);
  // A mark left from an earlier visit (removed, then added back) never sends a new visit Home.
  useEffect(() => () => clearRemoved(), [params.id]);
  // S4 (D16) — Cmd/Ctrl+Shift+Enter and Esc for full-screen. Mounted by
  // the shell, not by the canvas: the canvas is unmounted in the very
  // layouts full-screen is entered from.
  useFullScreenEditorShortcuts();

  // Fetch workspace metadata
  useEffect(() => {
    if (!params.id) return;
    if (!authLoaded) return; // wait for Clerk boot
    if (!isSignedIn) {
      // Middleware should have redirected already; be defensive.
      router.replace("/sign-in");
      return;
    }
    // Lost-send fix (walk bug 3) — a passing failure is retried; one that sticks never drops a Home question
    // (lib/workspace-open.ts). It used to be a silent `router.replace("/dashboard")` that left the launch
    // intent unconsumed and the analyst on an empty Home.
    const workspaceId = String(params.id);
    let cancelled = false;
    // Review N-9 — the analyst's own Try again is one request, shown as a spinner on the button (the error
    // stays up); the automatic waits (0.8 + 2 + 4 s) are for the first open only.
    const manualRetry = openAttempt > 0;
    if (!manualRetry) setLoading(true);
    else setRetrying(true);
    fetchWorkspaceForOpen(workspaceId, manualRetry ? [] : OPEN_RETRY_DELAYS_MS, () => cancelled)
      .then((ws) => {
        if (cancelled) return;
        // Walk F3 — the analyst cancelled this send on Home while it was still opening, and the navigation landed
        // anyway: back to Home, where the question is, rather than an empty workspace.
        if (consumeCancelledSend(workspaceId)) {
          router.replace("/dashboard");
          return;
        }
        setOpenFailed(false);
        setWorkspace(ws);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (recoverFromOpenFailure(workspaceId, err).action === "home")
          router.replace("/dashboard");
        else setOpenFailed(true);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setRetrying(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authLoaded, isSignedIn, params.id, router, openAttempt]);

  // Load canvas state when workspace is ready
  useEffect(() => {
    if (workspace) {
      loadCanvas(workspace.id);
    }
    return () => {
      // Go-live hardening — flush any pending debounced canvas save
      // BEFORE reset() wipes the store. Without this, switching
      // workspaces (or any in-SPA navigation) within the 2s debounce
      // window silently dropped the last edit. flushPendingSave reads
      // live state synchronously up to its first await, so the PUT
      // body is captured before reset() clears it; keepalive lets the
      // request finish even though this page is unmounting.
      void flushPendingSave({ keepalive: true });
      resetCanvas();
    };
  }, [workspace, loadCanvas, resetCanvas, flushPendingSave]);

  // Go-live hardening — flush on tab-close / hard navigation / app
  // backgrounding. The unmount cleanup above covers in-SPA route
  // changes; this covers the cases React's unmount never runs for.
  // pagehide fires on tab close + bfcache; visibilitychange→hidden is
  // the reliable mobile-Safari signal (pagehide is flaky there). Both
  // use keepalive so the save survives the document going away.
  //
  // Sprint 3 (G-3) — the same two signals are the right moment to
  // snapshot the layout too (localStorage write is synchronous, no
  // keepalive needed): a tab close / hard navigation never runs the
  // React unmount cleanup that normally persists it.
  // The workspace whose opening layout (restore, launch intent or
  // default) has been applied on this mount. It also gates every layout
  // SAVE: the restore below reads the saved layout only once the
  // documents and canvas have loaded, so a save before that point writes
  // the not-yet-restored store (an empty tab strip, or the previous
  // workspace's tabs) over the very record the restore is about to
  // read. Seen 09-19: four tabs open, reload, the saved layout held
  // `openTabs: []`. Anything that saves early does it — the page going
  // hidden while it loads, this component's cleanup re-running.
  const defaultLayoutAppliedRef = useRef<string | null>(null);
  const persistLayoutIfApplied = useCallback((workspaceId: string) => {
    if (defaultLayoutAppliedRef.current !== workspaceId) return;
    useWorkspaceStore.getState().persistCurrentWorkspaceLayout(workspaceId);
  }, []);

  useEffect(() => {
    const flush = () => {
      void flushPendingSave({ keepalive: true });
      if (workspace) persistLayoutIfApplied(workspace.id);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushPendingSave, workspace, persistLayoutIfApplied]);

  // Pass 31: Load the document list into the document-store whenever a
  // workspace becomes active. Pre-Pass-30 this happened implicitly when
  // SuperDoc's DocPanel mounted and called loadDocument; under the
  // OnlyOffice model DocPanel just renders whatever the store reports,
  // so the workspace page has to own the fetch lifecycle.
  //
  // Wave 2.9 — the post-load openTab() call that auto-restored the last
  // active doc moved into the unified initial-layout effect below.
  // Reason: openTab() flips docPanelOpen=true, but the analyst-first
  // default rule wants Moe+Canvas (no doc) when the canvas has work.
  // Doing the openTab here would race with that rule — closing the doc
  // only for openTab to re-open it a microtask later. The unified
  // effect below waits for both fetches to settle, then applies the
  // right opening shot atomically.
  // Keyed on the workspace id, not the object: a rename replaces the
  // object, and re-running this would reset the documents and close
  // every open tab for a change of name.
  const loadedWorkspaceId = workspace?.id ?? null;
  useEffect(() => {
    if (!loadedWorkspaceId || !authLoaded || !isSignedIn) return;
    void useDocumentStore.getState().loadDocuments(loadedWorkspaceId);
    return () => {
      // Snapshot the tabs for this workspace BEFORE they are cleared: the
      // reset + reconcile below empties the strip, and cleanups run in
      // declaration order, so a save from any later cleanup wrote
      // `openTabs: []` on every in-app move to another workspace (seen
      // 09-21: three tabs open, sidebar click to a second workspace, the
      // record held none).
      persistLayoutIfApplied(loadedWorkspaceId);
      useDocumentStore.getState().reset();
      useWorkspaceStore.getState().reconcileOpenTabsWithDocuments();
    };
  }, [loadedWorkspaceId, authLoaded, isSignedIn, persistLayoutIfApplied]);

  // Opening document (WX-1): the landing's panes are already set (above).
  // A launch intent, a ?doc deep link or the workspace's persisted tabs
  // decide which document shows; with none, the last active doc opens,
  // or the new-document panel shows.
  //
  // Fires exactly once per workspace mount, gated on BOTH the canvas
  // fetch and the document-list fetch having settled (ok or error).
  // The ref-based guard tracks the last-applied workspace.id so route
  // changes between workspaces re-trigger the rule; same-workspace
  // re-renders skip.
  const canvasFetchStatus = useCanvasStore((s) => s.fetchStatus);
  const docFetchStatus = useDocumentStore((s) => s.fetchStatus);
  const docOrder = useDocumentStore((s) => s.docOrder);
  useEffect(() => {
    if (!workspace || docFetchStatus !== "ok") return;
    useWorkspaceStore.getState().reconcileOpenTabsWithDocuments();
  }, [workspace, docFetchStatus, docOrder]);

  // WX-1 — the panes are set the moment the workspace is known, before
  // anything is clickable, so a pane the analyst opens while documents
  // load is never undone. The effect below only chooses the document.
  // Re-walk N3 — the tab names the workspace (and follows a rename), not the marketing line.
  const liveWorkspaceName = useWorkspaceStore((s) =>
    s.activeWorkspace && workspace && s.activeWorkspace.id === workspace.id
      ? s.activeWorkspace.name
      : null
  );
  const tabName = liveWorkspaceName ?? workspace?.name ?? null;
  // 3.5.11 — a deck on screen names the tab (and follows a rename); otherwise the workspace does.
  const openDeckName = useDocumentStore((s) => {
    const open = s.activeDocumentId ? s.docsById[s.activeDocumentId] : undefined;
    return open?.format === "simpleslides" && open.title ? open.title : null;
  });
  // Walk bug 1 — sticks on a hard load too, where the layout's streamed metadata title used to win.
  useStickyDocumentTitle(
    openDeckName ? TAB_TITLE.deck(openDeckName) : tabName ? TAB_TITLE.workspace(tabName) : null,
    `/workspace/${params.id}`
  );

  const landingAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!workspace || landingAppliedRef.current === workspace.id) return;
    landingAppliedRef.current = workspace.id;
    useWorkspaceStore.getState().applyLandingLayout();
  }, [workspace]);

  useEffect(() => {
    if (!workspace || !authLoaded || !isSignedIn) return;
    if (defaultLayoutAppliedRef.current === workspace.id) return;
    const canvasSettled = canvasFetchStatus === "ok" || canvasFetchStatus === "error";
    const docsSettled = docFetchStatus === "ok" || docFetchStatus === "error";
    if (!canvasSettled || !docsSettled) return;

    defaultLayoutAppliedRef.current = workspace.id;

    // Review S-1 — once this workspace has opened, it is no longer "the workspace a Home send never reached":
    // the next Home send makes a new one rather than reusing a workspace the analyst may have worked in.
    clearPendingSend(workspace.id);
    const consumed = consumeWorkspaceLaunchIntent(workspace.id);
    // Home's chip about this workspace (CEO, 22 Oct): Moe opens with the chip's message in the box, sent by no one
    // but the analyst; the rest of the workspace opens as it would on any visit (the code below).
    if (consumed?.kind === "moe-prefill" && consumed.prompt.trim())
      useWorkspaceStore.getState().openMoeWithPrompt({ prompt: consumed.prompt, append: true });
    const launchIntent = consumed?.kind === "moe-prefill" ? null : consumed;
    if (launchIntent) {
      const workspaceStore = useWorkspaceStore.getState();
      const docState = useDocumentStore.getState();
      const requestedDocId =
        "activeDocumentId" in launchIntent ? launchIntent.activeDocumentId : null;
      const fallbackDocId = docState.activeDocumentId;
      const docId = requestedDocId ?? fallbackDocId;
      const targetDoc = docId ? docState.docsById[docId] : null;
      const shouldOpenDoc =
        launchIntent.kind === "document" ||
        launchIntent.kind === "upload" ||
        (launchIntent.kind === "moe-auto-run" && Boolean(launchIntent.activeDocumentId)) ||
        (launchIntent.kind === "template" && launchIntent.hasDocuments);

      useSessionsStore.getState().setCurrentRunId(null, workspace.id);
      workspaceStore.applyWorkspaceLaunchLayout();
      workspaceStore.setActiveContext({ source: "workspace", label: workspace.name });

      if (shouldOpenDoc && targetDoc) {
        if (
          targetDoc.format === "docx" ||
          targetDoc.format === "pptx" ||
          targetDoc.format === "xlsx" ||
          targetDoc.format === "pdf"
        ) {
          workspaceStore.openTab(targetDoc.id, targetDoc.format);
        } else {
          docState.switchTo(targetDoc.id);
          workspaceStore.setDocPanelOpen(true);
        }
      }

      if (launchIntent.kind === "moe-auto-run") {
        // The workspace has the question now: Home's box can let it go (it kept it until this point).
        clearHomeDraftIfSent(launchIntent.prompt);
        workspaceStore.setPendingMoeAutoRun({
          prompt: launchIntent.prompt,
          nonce: `${workspace.id}:${Date.now()}`,
          ...(launchIntent.files?.length ? { files: launchIntent.files } : {}),
        });
      }
      return;
    }

    // Deep-link: ?doc=<id> opens a SPECIFIC document on mount. Set by a
    // cross-workspace sidebar click (workspace-documents-panel.handleClick
    // sibling-workspace branch), which used to drop the clicked id and
    // land the user on the workspace's default first-editable Word doc.
    // Handled here — inside the once-per-mount layout effect — rather than
    // in a separate effect, so it can't race the default-open logic below
    // (which, for a canvas-primary workspace, force-hides the doc panel).
    const deepLinkDocId = searchParams.get("doc");
    if (deepLinkDocId) {
      const ds = useDocumentStore.getState();
      const target = ds.docsById[deepLinkDocId];
      if (target) {
        const tabbable =
          target.format === "docx" ||
          target.format === "pptx" ||
          target.format === "xlsx" ||
          target.format === "pdf" ||
          isPlainFileDoc(target);
        if (tabbable) {
          useWorkspaceStore.getState().openTab(deepLinkDocId, target.format);
        } else {
          ds.switchTo(deepLinkDocId);
          useWorkspaceStore.getState().setDocPanelOpen(true);
        }
        // Strip the consumed param so a refresh doesn't replay it.
        router.replace(`/workspace/${params.id}`);
        return;
      }
      // Target not in this workspace (stale link): strip the param and
      // fall through to the default opening below.
      router.replace(`/workspace/${params.id}`);
    }

    // Sprint 3 (G-3) — restore this workspace's own last-persisted
    // layout (openTabs / docPanelOpen / dataPanelOpen), if any. Each
    // workspace keeps its own record, so the tabs the analyst left
    // here come back however many other workspaces they visited in
    // between; loadWorkspaceLayout returns null when this workspace
    // has no record, and the workspace falls through to the
    // analyst-first rules below instead.
    //
    // Placed after launchIntent/deep-link (both are explicit signals
    // about what THIS visit should show) but before the canvas-primary
    // /last-active-doc defaults below — a real prior session on this
    // workspace is a stronger signal than either heuristic.
    const persistedLayout = loadWorkspaceLayout(workspace.id);
    if (persistedLayout) {
      const docState = useDocumentStore.getState();
      // Re-validate each docId against the freshly-loaded document
      // store — a doc deleted since the last visit shouldn't
      // resurrect a dead tab (mirrors reconcileOpenTabsWithDocuments'
      // own invariant, applied up front here so we never render even
      // a one-frame stale tab).
      const validTabs = persistedLayout.openTabs.filter((tab) => docState.docsById[tab.docId]);
      // S4 (C) / D11 — a tab the analyst closed must stay closed
      // across a reload. `loadDocuments` auto-selects the first
      // editable document as `activeDocumentId` on every mount, and
      // DocPanel's store-invariant guarantor synthesizes a tab for any
      // activeDocumentId that lacks one — together they resurrected
      // the tab this restore is meant to leave closed. When the
      // persisted layout has no tabs left, clear that auto-selection
      // FIRST: the guarantor then has nothing to resurrect, and the
      // panel lands on the new-document panel (D4's surface). Clearing
      // before the restore rather than after means there is never an
      // ordering where a subscriber observes an auto-selected document
      // alongside an empty tab strip.
      if (validTabs.length === 0) {
        docState.showNewDocument();
      }
      useWorkspaceStore.getState().restoreWorkspaceLayout({ openTabs: validTabs });
      // Mirror openTab's cross-store contract: whichever tab was
      // active-most-recently (if any) also becomes useDocumentStore's
      // activeDocumentId, so the restored strip and the mounted
      // viewer agree on which doc is showing.
      if (validTabs.length > 0) {
        const mostRecent = validTabs.reduce((acc, t) =>
          t.lastActiveAt > acc.lastActiveAt ? t : acc
        );
        docState.switchTo(mostRecent.docId);
      }
      return;
    }

    // No other signal: open the last active doc as a tab, or leave the
    // new-document panel showing.
    const docState = useDocumentStore.getState();
    const activeId = docState.activeDocumentId;
    if (!activeId) return;
    const active = docState.docsById[activeId];
    if (!active) return;
    useWorkspaceStore.getState().openTab(activeId, active.format);
  }, [
    workspace,
    authLoaded,
    isSignedIn,
    canvasFetchStatus,
    docFetchStatus,
    searchParams,
    router,
    params.id,
  ]);

  // Sprint 35 Phase C — one-shot URL-param consumer for the
  // /studio* + /settings/api-keys redirect shims. When the workspace
  // mounts with ?moe=studio|settings|... (optionally &expert=<id>)
  // we deep-link the MoePanel to the matching tab + focus, then
  // clear the params via router.replace so a refresh doesn't loop.
  //
  // Reasonable defaults baked in here (CTPO note: pick + comment):
  //   - moe values outside the known tab union ignore (e.g. typo'd
  //     param). The closed-on-default panel just stays closed.
  //   - `expert` is only honored when `moe=studio` so we don't
  //     accidentally focus an Expert from the Settings tab.
  //   - The ref guard fires the consumer exactly once per workspace
  //     mount; otherwise a re-render that touches searchParams could
  //     re-open the panel after the user closed it.
  const moeParamConsumedRef = useRef(false);
  useEffect(() => {
    if (!workspace) return;
    if (moeParamConsumedRef.current) return;
    const moeParam = searchParams.get("moe");
    if (!moeParam) return;
    moeParamConsumedRef.current = true;

    // Sprint 36 — accept the legacy 6-value tab union via the URL param
    // and route through the migration helper. `?moe=settings` and
    // `?moe=spend` both map to Studio + Keys; `?moe=skills` maps to
    // Studio + Skills. Direct tabs (`chat`, `studio`, `history`) pass
    // through unchanged. Unknown values land on `chat` (the safe default).
    const validParams: ReadonlyArray<string> = [
      "chat",
      "studio",
      "history",
      "settings",
      "skills",
      "spend",
    ];

    const ws = useWorkspaceStore.getState();
    if (validParams.includes(moeParam)) {
      const { tab, section } = migrateLegacyMoePanelTab(moeParam);
      ws.setMoePanelTab(tab);
      if (section) {
        ws.setMoePanelStudioSection(section);
      }
      // PR-D (2026-06) — the Experts deep-link arm (`?expertId`/
      // `?studioView`/`?newExpert` from the retired /studio/expert/*
      // redirect shims) is gone with the Experts pipeline. `?moe=studio`
      // still opens the Studio tab on its default section.
      if (!ws.moePanelOpen) {
        ws.toggleMoePanel();
      }
    }

    // Strip the consumed params so a refresh doesn't replay. We keep
    // the route path (`/workspace/[id]`) untouched and just blank the
    // query string; router.replace avoids creating a history entry.
    router.replace(`/workspace/${params.id}`);
  }, [workspace, searchParams, router, params.id]);

  // Publish minimal workspace metadata to the store so the global
  // AppHeader can render the breadcrumb + workspace-scoped controls
  // (artifact switcher, undo/redo). Cleared on unmount so nav away
  // collapses the header back to its dashboard layout.
  //
  // The layout snapshot for this workspace is NOT taken here: by the
  // time this cleanup runs the document effect's cleanup above has
  // already emptied the tab strip. It saves there, before the reset.
  useEffect(() => {
    if (workspace) {
      setActiveWorkspace({ id: workspace.id, name: workspace.name });
    }
    return () => {
      setActiveWorkspace(null);
    };
  }, [workspace, setActiveWorkspace]);

  // Keep local workspace state in sync when the header renames it.
  // The header writes to the store; this effect mirrors that back
  // into local state so children (CanvasArea, DocPanel) keep seeing
  // a fresh workspaceName prop without a route refresh.
  useEffect(() => {
    if (workspace && activeWorkspaceName && activeWorkspaceName !== workspace.name) {
      setWorkspace({ ...workspace, name: activeWorkspaceName });
    }
  }, [activeWorkspaceName, workspace]);

  // Keyboard shortcuts.
  //
  // Shortcut semantics by category:
  //   - Panel toggles (Ctrl+M, Ctrl+\, Ctrl+Shift+C, Ctrl+Shift+D):
  //     fire from ANYWHERE, including when a Moe/doc
  //     input is focused. Without this carveout, pressing Ctrl+M while
  //     Moe's input is focused just typed "m" into the input — the
  //     shortcut was getting swallowed by the browser default.
  //   - Canvas ops (Ctrl+Shift+B new block, Ctrl+Z undo, Ctrl+Shift+Z
  //     redo): DO respect the focus guard — undo-in-input should be
  //     the editor's own undo, not the canvas history.
  useEffect(() => {
    function inInput(target: EventTarget | null): boolean {
      const el = target as HTMLElement | null;
      if (!el) return false;
      return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable === true;
    }

    function handleKeyDown(e: KeyboardEvent) {
      const targetIsInput = inInput(e.target);
      const ctrl = e.ctrlKey || e.metaKey;

      // Panel toggles — always-fire so Ctrl+M closes Moe even when
      // its input is focused.
      if (ctrl && e.key === "\\") {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (ctrl && e.key.toLowerCase() === "m" && !e.shiftKey) {
        e.preventDefault();
        toggleMoePanel();
        return;
      }
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        toggleDocPanel();
        return;
      }
      // Sprint 41 — Ctrl+Shift+C toggles canvas visibility. Mirrors
      // the always-fire semantics of the other panel toggles.
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        toggleCanvas();
        return;
      }

      // Ctrl+N: a new simple.doc (the lightweight default, matching the
      // sidebar's "New Document"). Always fires: creating a document is
      // a workspace action, not typing.
      if (ctrl && e.key.toLowerCase() === "n" && !e.shiftKey) {
        e.preventDefault();
        void useDocumentStore.getState().createSimpleDoc("Untitled");
        useWorkspaceStore.getState().setDocPanelOpen(true);
        toast("New simpledoc created");
        return;
      }
      // Ctrl+S: autosave already writes; this confirms the save state.
      if (ctrl && e.key.toLowerCase() === "s" && !e.shiftKey) {
        const el = e.target as HTMLElement | null;
        if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA") return;
        e.preventDefault();
        const d = useDocumentStore.getState();
        if (d.isSaving) toast("Saving…");
        else if (d.isDirty) toast("Will save automatically");
        else if (d.lastSavedAt) toast("All changes saved");
        return;
      }

      // From here on, guard against input focus so typing works.
      if (targetIsInput) return;

      if (ctrl && e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        takeSnapshot();
        const now = new Date().toISOString();
        addBlock({
          id: crypto.randomUUID(),
          type: "text",
          x: 200,
          y: 200,
          width: 360,
          height: 120,
          data: { type: "text", content: "" },
          tags: [],
          locked: false,
          createdAt: now,
          updatedAt: now,
        });
        return;
      }
      if (ctrl && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (ctrl && e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        redo();
        return;
      }
      // Sprint 36 polish — Ctrl+Y (Windows-style redo) parallel to
      // Ctrl+Shift+Z. The Sprint 36A canvas undo/redo button tooltip
      // promises "Redo (Ctrl+Y)" but the binding was missing. Same
      // editable-element guard as the Z handlers above.
      if (ctrl && e.key.toLowerCase() === "y" && !e.shiftKey) {
        e.preventDefault();
        redo();
        return;
      }
      if (isShortcutsHelpKey(e)) {
        // `?` opens the shortcuts-help modal. The component listens
        // for a custom event so the modal state lives locally.
        e.preventDefault();
        window.dispatchEvent(new Event("blitz:open-shortcuts-help"));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    toggleSidebar,
    toggleMoePanel,
    toggleDocPanel,
    toggleCanvas,
    addBlock,
    removeBlock,
    takeSnapshot,
    undo,
    redo,
  ]);

  if (loading) {
    // Sprint 12.5 (3.1): skeleton in place of plain "Loading
    // workspace..." text. Mimics the canvas-area frame so the
    // transition to loaded state doesn't shift layout.
    return (
      <div
        className="flex-1 flex bg-paper-white overflow-hidden"
        role="status"
        aria-label="Loading workspace"
      >
        <div className="flex-1 relative">
          <div className="absolute inset-4 border border-paper-parchment rounded-md bg-paper-cream/40 animate-pulse" />
          <div className="absolute top-12 left-12 h-6 w-48 bg-paper-sand rounded animate-pulse" />
          <div className="absolute top-24 left-12 h-4 w-72 bg-paper-sand/60 rounded animate-pulse" />
        </div>
      </div>
    );
  }

  if (!workspace) {
    if (!openFailed) return null;
    return (
      <div
        role="alert"
        data-testid="workspace-open-failed"
        className="flex flex-1 flex-col items-center justify-center gap-3 bg-paper-white px-6 text-center"
      >
        <p className="text-[14px] text-ink-dark">{WORKSPACE_OPEN_COPY.failed}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpenAttempt((n) => n + 1)}
            disabled={retrying}
            aria-busy={retrying || undefined}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-paper-parchment bg-paper-white px-3 py-1.5 text-[13px] font-medium text-ink-dark transition-colors hover:border-ink-light focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:cursor-wait disabled:opacity-70"
          >
            {retrying ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null}
            {WORKSPACE_OPEN_COPY.retry}
          </button>
          <button
            type="button"
            onClick={() => router.push("/dashboard")}
            className="rounded-[6px] px-3 py-1.5 text-[13px] text-ink-medium transition-colors hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
          >
            {WORKSPACE_OPEN_COPY.home}
          </button>
        </div>
      </div>
    );
  }

  return (
    // ReactFlowProvider wraps everything that uses useReactFlow —
    // FloatingPalette (via screenToFlowPosition for new-block
    // placement) lives inside CanvasArea now, but the provider is
    // hoisted here so DocPanel/StatusBar can also consume.
    <ReactFlowProvider>
      {/* Sprint 35 Phase A — workspace row is now a flex ROW with
          MoePanel as the left-anchored sibling of the existing
          tabstrip+canvas+doc column. Pre-35 the outer wrapper was a
          flex COL (DocTabs above, canvas+doc row, StatusBar below);
          MoePrompt floated inside canvas-area and dragged into place.
          The dock kills the float. The new layout reads, left-to-right:
          AppSidebar (in app layout) | MoePanel (renders nothing when
          closed) | flex-col {DocTabs, canvas+doc row, StatusBar}.
          MoePanel renders nothing when closed, so the canvas/doc
          column claims the full row width on a closed Moe — same
          footprint as pre-35.

          Sprint 34 (Layout v2) — CanvasArea + DocPanel are still
          siblings in the inner flex row; canvas is `flex-1` (absorbs
          whatever doc doesn't claim), doc has a width-from-store +
          ResizeHandle. Sprint 31's mode-swap (canvas hidden when doc
          open) is gone — only `fullScreenEditor=true` hides the canvas
          now. Multi-mount perf win is unchanged. */}
      <div className="flex-1 flex min-w-0 overflow-hidden">
        <MoePanel workspaceId={workspace.id} workspaceName={workspace.name} />
        {/* 3.5.16: a long deck's storyline, beside the chat (renders nothing until opened from its card). */}
        <StorylinePane />
        <div
          className="flex-1 flex flex-col min-w-0 overflow-hidden"
          data-testid="workspace-content-column"
        >
          {/* Topbar removed — global AppHeader (app/(app)/layout.tsx)
              now owns identity, breadcrumb, artifact switching, undo,
              dark mode, and user menu. The old BlockPalette (fixed
              36px rail) is replaced by the FloatingPalette mounted
              inside CanvasArea — see components/workspace/canvas-area.tsx */}
          {/* Sprint 41 — WorkspaceBreadcrumb retired; the workspace
              name now lives at the top of AppSidebar
              (SidebarWorkspaceTitle). Reclaims the 28px row tax. */}
          {/* Wave 2.1 — DocTabs lives in the AppHeader's middle slot
              now (between the [Moe][Canvas][Doc] cluster and the
              right rail). Removing the standalone mount here reclaims
              the ~36px (h-9) band the strip used to occupy AND fixes
              the documented chip↔pane misalignment by construction
              (tabs are global navigation chrome now, not aligned with
              any particular pane below). */}
          {/* Sprint 41 — canvas + doc render independently as flex
              siblings. Each is mounted only when its visibility flag
              is true; the canvas is `flex-1` (absorbs whatever doc
              doesn't claim), DocPanel reads its persisted width from
              the store and exposes a left-edge ResizeHandle when
              sharing the row. CanvasArea still uses display:none for
              the in-DOM-but-hidden case (full-screen editor) so its
              ReactFlow viewport state survives; conditional unmount
              here is for the pure "user toggled canvas off" case. */}
          <div className="flex-1 flex overflow-hidden">
            {canvasVisible && (
              <ErrorBoundary scope="the canvas">
                <CanvasArea workspaceName={workspace.name} workspaceId={workspace.id} />
              </ErrorBoundary>
            )}
            {(docPanelOpen || hasOpenDocTabs) && (
              <ErrorBoundary
                scope="the document editor"
                resetKnownGoodLabel="Reset document"
                onResetKnownGood={() =>
                  useDocumentStore.getState().resetActiveDocumentToKnownGood()
                }
              >
                <DocPanel workspaceId={workspace.id} workspaceName={workspace.name} />
              </ErrorBoundary>
            )}
            {/* S4 (C) — the right-hand COMPANIONS: the Source reader
                and simple.data. They mount here, as flex siblings of
                the canvas and document panel, so the layout engine
                keeps every seam flush during ANY drag — Moe's, the
                sidebar's, or their own. The earlier revision had them
                as `position: fixed` drawers with a computed gutter,
                which desynced whenever a panel kept its live drag
                width in local state (Moe's did: a blank band opened
                between Moe and the reader, or the reader covered
                Moe's Send button).

                They still render `fixed` in the one case a column
                cannot work — a window too narrow to seat the pane
                beside a 480px work surface, and full-screen editor —
                and `position: fixed` on a flex child is out of flow,
                so the same mount serves both. Each shell decides
                whether to mount at all; the store keeps the two
                mutually exclusive, so the row gains at most one
                column. */}
            <SourcePaneShell workspaceId={workspace.id} />
            <SimpleDataPaneShell />
          </div>
          <StatusBar />
        </div>
      </div>
      <FullPageViewerShell />
      <ShortcutsHelpModal />
    </ReactFlowProvider>
  );
}
