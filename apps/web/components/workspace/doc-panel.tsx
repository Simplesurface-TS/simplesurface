"use client";

/**
 * DocPanel — Sprint 34 (Layout v2: side-by-side restored).
 *
 * Layout model (Sprint 34):
 *
 *   1. Side-by-side with the canvas. Sprint 31 routed `docPanelOpen=true`
 *      through a mode-swap that hid the canvas; that was wrong for the
 *      McKinsey-style read-while-build workflow (analyst reads source
 *      in the doc panel WHILE building artifacts on the canvas). Sprint
 *      34 restores the side-by-side: this panel renders as a sibling of
 *      CanvasArea inside the workspace's flex row. The panel claims a
 *      width-from-store value (default 50% of the row) and the canvas
 *      absorbs the rest. A ResizeHandle anchored to the panel's left
 *      edge lets the user drag the split; commits go through
 *      `setEditorPanelWidth`, which clamps to [480, 80vw] in the store.
 *      `fullScreenEditor=true` collapses the split — panel fills the
 *      row (sidebar still visible) — but `docPanelOpen=true` alone no
 *      longer hides the canvas.
 *
 *   2. Multi-mount with off-screen positioning — kept from Sprint 31.
 *      The panel renders N viewer mounts, one per `openTab` whose
 *      `live === true`. The active tab sits at `position:relative`
 *      and fills the slot; inactive live tabs are anchored at
 *      `position:absolute; left:-200vw; visibility:hidden`.
 *
 *      What a hidden mount keeps differs by viewer. The ONLYOFFICE
 *      viewers (docx / xlsx / pptx) do NOT keep their editor: a hidden
 *      OnlyOfficeEditor runs no editor at all, and one that was just
 *      hidden lets go of its editor a few seconds later
 *      (onlyoffice-editor.tsx, HIDDEN_EDITOR_RELEASE_MS) — so switching
 *      back opens the document afresh, and tabs restored on page load
 *      boot only when first shown. Each ONLYOFFICE editor is a whole
 *      office suite running on the page's main thread; with four of
 *      them kept warm off-screen the page starved (2 timer ticks in
 *      22 s). Edits are not lost by this: the editor sends them to the
 *      Document Server as they are made, and the Document Server saves
 *      the file through our callback when the editor goes.
 *      Lighter viewers (PDF, simple.doc, simpleslides) keep their own
 *      isHidden rules below.
 *
 *      Per-format routing inside the multi-mount:
 *        - docx → OnlyOfficeEditor kind="word"
 *        - xlsx → XlsxViewer (kind="cell")
 *        - pptx → PptxViewer (kind="slide")
 *        - pdf  → PdfViewer (isHidden={!isActive} — under windowed
 *                 rendering a hidden tab mounts zero page canvases, so
 *                 backgrounded PDFs hold ~no canvas memory)
 *        - csv / tsv / json / txt / md (stored as "other") →
 *                 PlainFileViewer, a read-only view
 *        - image / other → defensive empty-state (A.1's filter
 *                 shouldn't put these in openTabs, but we don't
 *                 want to crash if it does)
 *
 *      The OnlyOffice-backed viewers receive `isHidden={!isActive}`,
 *      which unmounts their editor (above) and, while it is still
 *      mounted, skips editor-ref registration so the off-screen mounts
 *      don't clobber Moe's slot bindings (see A.4's onlyoffice-editor.tsx).
 *
 * # Back-compat
 *
 * Pre-tabs flows that flip `activeDocumentId` directly without
 * touching `openTabs` (older Moe tool results, click-to-view from
 * the sidebar before A.1 rolled openTabs into those paths) keep
 * working: when `liveTabs` is empty BUT `activeDocumentId` points
 * at a doc, we render that single doc as a regular mount. This
 * mirrors the pre-31 behavior for any caller A.1 hasn't migrated
 * yet, and naturally retires once every entry point goes through
 * `openTab(...)`.
 *
 * # Chrome
 *
 * The DocPanel is now a chrome-less viewer slot. The Sprint 34
 * follow-up consolidated all chrome (title, save status, last-save-
 * error chip, Moe button, fullscreen toggle, close X) into the
 * DocTabs strip that sits above this panel. Pre-consolidation the
 * panel rendered its own header row WITH the same title that's
 * already shown on each tab — ~36px of duplicated chrome eaten on a
 * 13" laptop floor. The active-tab fullscreen toggle is inline on
 * the active tab; the right rail of the strip carries save status +
 * Moe; the close-X was redundant with the "← Canvas" back button on
 * the strip and was dropped. Title editability isn't lost — the
 * workspace-documents-panel (sidebar) provides double-click rename
 * and a kebab → Rename for every doc.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useDocumentStore } from "@/lib/document-store";
import { PdfViewer } from "./pdf-viewer-lazy";
import { XlsxViewer } from "./xlsx-viewer-lazy";
import { PptxViewer } from "./pptx-viewer-lazy";
import { MadeFromLine } from "./made-from-line";
import { PlainFileViewer } from "./plain-file-viewer-lazy";
import { SimpleSlidesViewer } from "@/components/simpleslides/simpleslides-viewer-lazy";
import { DeckBuildBar, DeckBuildView } from "@/components/simpleslides/deck-build-view";
import { isPlainFileDoc } from "@/lib/plain-file";
import { SimpleDocEditorLazy } from "./simpledoc/simpledoc-editor-lazy";
import { setDocumentEditorRef } from "@/lib/document-editor-ref";
import {
  OnlyOfficeEditor,
  type OnlyOfficeEditorHandle,
} from "@/components/workspace/onlyoffice-editor";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { DocTabs } from "./doc-tabs";
import { NewDocumentPanel } from "./new-document-panel";
import { CollabCheckoutBar } from "@/components/collab/checkout-bar";
import { SimplesheetFrame } from "@/components/simplesheets/simplesheet-frame";
import { checkoutKindOf } from "@/lib/collab/checkout-kind";

/** K7 — the Office files: their editor opens for editing only for the holder, so a change of holder reopens it. */
const OFFICE_FORMATS = new Set(["docx", "xlsx", "pptx"]);

export interface DocPanelProps {
  workspaceId?: string;
  workspaceName?: string;
}

export function DocPanel({ workspaceId, workspaceName }: DocPanelProps) {
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);
  // Sprint 31 (A.2): the open-tabs slice owned by A.1. We only read it
  // — never mutate. `openTabs` is the array of tabs the user has
  // opened (live or hibernated); we filter to `live === true` for
  // the multi-mount and trust A.1 to manage hibernation policy.
  const openTabs = useWorkspaceStore((s) => s.openTabs);
  // Sprint 3 (F-1) — per-doc remount counter. Folded into each tab
  // mount's React `key` below so DocTabs' reload button can force a
  // full teardown/rebuild of the active viewer (fresh config fetch,
  // fresh iframe) rather than relying solely on OnlyOfficeEditor's
  // own internal error-triggered retry.
  const docReloadKeys = useWorkspaceStore((s) => s.docReloadKeys);

  // Sprint 41 — side-by-side restored. When canvas is visible alongside
  // the doc panel, the panel claims a width-from-store value (default
  // 50% of the row) and the canvas absorbs the rest. When canvas is
  // hidden (toggle off) OR fullScreenEditor is active, the panel fills
  // the full row. The ResizeHandle on the panel's left edge drives
  // setEditorPanelWidth in the store; intermediate frames render against
  // local drag state to avoid localStorage thrash.
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  const editorPanelWidth = useWorkspaceStore((s) => s.editorPanelWidth);
  const setEditorPanelWidth = useWorkspaceStore((s) => s.setEditorPanelWidth);
  const panelRef = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);

  const activeDocumentId = useDocumentStore((s) => s.activeDocumentId);
  // Sprint 13 (C1): the active doc's full DocState — needed for
  // format-based viewer routing below. Subscribe to the docsById
  // entry for the active id so format / mimeType / fileId are
  // current after a switchTo. Sprint 31: also used to drive the
  // back-compat single-mount fallback when openTabs is empty.
  const activeDoc = useDocumentStore((s) =>
    s.activeDocumentId ? (s.docsById[s.activeDocumentId] ?? null) : null
  );
  // Sprint 31: subscribe to docsById so the multi-mount picks up
  // newly-opened tabs as soon as A.1 inserts them. We use it in
  // the render pass to look each tab's doc up by id.
  const docsById = useDocumentStore((s) => s.docsById);

  const handleRef = useRef<OnlyOfficeEditorHandle | null>(null);

  // Publish the editor handle to the global singleton so Moe and
  // canvas can write into it without prop-drilling. Only the active
  // mount publishes — off-screen mounts skip this (the viewer
  // wrappers gate setEditorRef on isHidden).
  const handleRefCallback = useCallback((handle: OnlyOfficeEditorHandle | null) => {
    handleRef.current = handle;
    setDocumentEditorRef(handle);
  }, []);

  // Clean up the singleton on unmount.
  useEffect(
    () => () => {
      setDocumentEditorRef(null);
    },
    []
  );

  // 2026-05-15 — store-invariant guarantor.
  //
  // The two stores feeding this panel can drift out of sync:
  //
  //   useDocumentStore.activeDocumentId — which doc is being viewed
  //   useWorkspaceStore.openTabs[]      — which docs have tabs in the strip
  //
  // The previous architecture left it up to every call site to keep
  // those in sync. Six known paths set `activeDocumentId` without
  // populating `openTabs`:
  //
  //   1. document-store.loadDocuments() — workspace mount auto-selects
  //      first editable doc into activeDocumentId, never touches openTabs.
  //      Fires on every workspace open with existing docs.
  //   2. document-store.createDocument() — internal switchTo on the new
  //      doc, no openTab emission.
  //   3. document-store.uploadFile() — same.
  //   4. document-store.switchTo() called directly from callers that
  //      bypass workspace-store.openTab (command-palette, etc.).
  //   5. workspace-documents-panel sidebar-click on image / "other"
  //      formats (intentional — those aren't tabbable, but the user
  //      still lands on a doc-panel surface with no chrome).
  //   6. Any future caller that thinks setting activeDocumentId is
  //      enough.
  //
  // Each one strands the user: DocPanel renders the doc via its back-
  // compat single-mount path (the block below), but DocTabs returns
  // null at `if (openTabs.length === 0) return null` and there is no
  // tab strip, no close-X, no escape — the "tab is missing" symptom
  // Joshua flagged.
  //
  // The robust fix is to enforce the invariant in ONE place rather
  // than chase six call sites (and any future regressions). DocPanel
  // already consumes both stores, so it can detect the orphan state
  // on render and self-heal via a cross-store call to openTab(). The
  // heal is:
  //   - idempotent (openTab is a no-op if the tab already exists)
  //   - format-aware (silently no-ops for non-tabbable formats per
  //     workspace-store.ts:1423, so image/other previews stay outside
  //     the strip as intended)
  //   - one round-trip (useEffect fires post-commit; the same render
  //     pass renders via back-compat, the next render picks up the
  //     synthesized tab and routes through the multi-mount path)
  //
  // With this guarantor in place the back-compat single-mount block
  // below becomes a one-frame transient renderer rather than a
  // permanent fallback, and DocTabs is reliably present whenever a
  // doc is on screen.
  useEffect(() => {
    if (!activeDocumentId || !activeDoc) return;
    const hasTab = openTabs.some((t) => t.docId === activeDocumentId);
    if (hasTab) return;
    // openTab itself guards against non-tabbable formats; we pass
    // through and let it decide. Image/other → no-op (correct, no
    // tab is the intent for those); docx/pptx/xlsx/pdf → tab synthesized.
    useWorkspaceStore.getState().openTab(activeDocumentId, activeDoc.format);
  }, [activeDocumentId, activeDoc, openTabs]);

  // #7 fix (2026-06-07) — keep the panel (and its OnlyOffice / PDF /
  // XLSX editor mounts) MOUNTED when the user "closes" the doc panel
  // while documents are still open, and render it hidden
  // (display:none → zero layout footprint) instead of unmounting.
  // Pre-fix, `docPanelOpen=false` returned null → every viewer mount
  // unmounted → re-opening cold-reloaded the document (Joshua's
  // "closing and re-opening reloads the doc" report). An open document
  // should stay loaded. We only fully drop out when there are no open
  // tabs at all (nothing to keep warm); the parent stops rendering us
  // in that same no-tabs case.
  const hasOpenTabs = openTabs.length > 0;
  if (!docPanelOpen && !hasOpenTabs) return null;

  // Sprint 31 (A.2): the live-tab list drives the multi-mount.
  // A.1 manages live/hibernated state; we just consume it.
  const liveTabs = openTabs.filter((t) => t.live);
  const hasLiveTabs = liveTabs.length > 0;

  // Sprint 41 — width contract:
  //   - panel closed (but kept warm) → display:none, zero footprint.
  //   - canvas hidden OR fullScreenEditor → panel fills row (flex-1).
  //   - canvas visible → panel uses persisted/dragged width, default
  //     50% of viewport. Canvas (flex-1) absorbs the rest, but never
  //     below CANVAS_MIN_PX (the #8 max-width cap on the className).
  const sharingRow = canvasVisible && !fullScreenEditor;
  const effectiveWidth = dragWidth ?? editorPanelWidth;
  const widthStyle: React.CSSProperties = !docPanelOpen
    ? { display: "none" }
    : sharingRow
      ? effectiveWidth !== null
        ? { width: effectiveWidth, flex: "0 0 auto" }
        : { width: "50%", flex: "0 0 auto" }
      : { width: "100%", flex: "1 1 0%" };

  return (
    <div
      ref={panelRef}
      data-doc-panel
      data-testid="document-panel"
      // Sprint 41: width comes from the inline style above (drag /
      // store / 50%-default when sharing the row; flex-1 when alone).
      // The wrapper is `relative` so the ResizeHandle's
      // `absolute -left-[3px]` anchors against this box rather than
      // some ancestor.
      //
      // 2026-05-15 — `border-l` on sharingRow gives the canvas/panel
      // seam a permanent 1px parchment stripe. Pre-fix the panel and
      // the canvas both painted `bg-paper-cream`, so the edge was
      // invisible at rest — analysts reported "hard to locate the
      // drag edge if I want to drag open/close." The ResizeHandle
      // anchors at `-left-[3px]`, so its 6px hit area straddles this
      // border; the line is the visible mark, the handle is the grab.
      // Mirrors the MoePanel pattern (`border-r border-paper-parchment`)
      // on the left rail.
      // #8 fix (2026-06-07) — `max-w-[calc(100%-360px)]` when sharing
      // the row guarantees the flex-1 canvas keeps ≥360px. Pre-fix the
      // panel was `flex:0 0 auto` with a fixed/persisted px width that
      // did NOT shrink, so when Moe + doc both opened on a tight row the
      // canvas was starved to ~0px ("canvas pressed but won't open") and
      // the doc's own right edge overflowed off-screen. The cap is
      // relative to the *current* row, so it self-corrects as the Moe
      // panel / viewport change. It also fixes the visible half of the
      // canvas-block bug (#4): spawned blocks were landing in the
      // starved sliver, off the visible area.
      //
      // `min-w-0` — the panel is a flex item, and without it its floor is
      // its content's min-content width. The tab strip's is the sum of its
      // chips (five tabs ≈ 600–950px), so with the canvas hidden
      // (`flex: 1 1 0%`) the panel refused to shrink below that and the
      // Source reader beside it — `flex: 0 1 auto; min-w-0` — was crushed
      // to ~0px: "Sources opens, then disappears" with Moe open. The strip
      // compacts and scrolls on its own (doc-tabs.tsx); the row's floor is
      // the layout's job (lib/companion-pane-layout.ts), not min-content.
      // canvas-area.tsx has carried `min-w-0` for the same reason.
      className={
        "relative flex h-full min-w-0 flex-col bg-paper-cream" +
        (sharingRow ? " border-l border-paper-parchment max-w-[calc(100%-360px)]" : "")
      }
      style={widthStyle}
      // Sprint M3-C (Bundle F) — mirror of canvas-area.tsx's pointerdown
      // tracker. Side-by-side (canvas + doc both visible), clicking back
      // into the doc panel doesn't touch docPanelOpen/canvasVisible, so
      // nothing else signals that the user's attention moved here — this
      // is what onlyoffice-editor.tsx's focus-restore effect and
      // canvas-area.tsx's keydown gating key off of. Capture phase so it
      // fires even if the OnlyOffice iframe's outer wrapper or DocTabs
      // stop propagation on the initial mousedown.
      onPointerDownCapture={() => {
        if (useWorkspaceStore.getState().activePane !== "doc") {
          useWorkspaceStore.getState().setActivePane("doc");
        }
      }}
    >
      {/*
        Wave 3.0 — doc-tab strip mounted here at the top of the
        DocPanel. Pre-3.0 the strip lived in the global AppHeader's
        middle slot (Wave 2.1) — global navigation chrome that stayed
        visible regardless of pane state. That made the tabs decouple
        cleanly from the panel, but it left them visually unanchored:
        Joshua's directive — "align the document icons to the left
        start of the document/reader panel… these icons move (and
        condense when many) as the left document editor/reader
        container boundary moves" — calls for the tabs to track the
        panel's left edge specifically, not the header's middle.

        Cleanest implementation is moving the mount inside DocPanel
        itself. The strip then naturally inherits the panel's width
        contract (the inline `widthStyle` above — store-driven width
        when sharing the row with the canvas, full-row when alone),
        so dragging the ResizeHandle drags the tab strip along with
        the panel's left edge by construction. No manual offset
        calculations, no observer on the ResizeHandle drag state.

        Side effect — when the doc panel is closed (`docPanelOpen=false`,
        the early-return at top of this component) the tabs go away
        too. That follows from "the tabs belong to the panel": with
        no panel, there's no surface for the tabs to point at. The
        [Doc] toggle in the AppHeader is the always-visible affordance
        for re-opening; tabs reappear when the panel does.
      */}
      <DocTabs />
      {/* 3.5.7: a new deck just made beside the chat: what it cost, above the deck that opened. */}
      <DeckBuildBar />

      {/* Sprint 41 — ResizeHandle on the panel's left edge, only
          rendered when actually sharing the row with the canvas.
          When the panel fills the row alone there's nothing to
          resize against. */}
      {sharingRow && (
        <ResizeHandle
          getInitialWidth={() => panelRef.current?.getBoundingClientRect().width ?? 480}
          minWidth={480}
          maxWidth={typeof window !== "undefined" ? Math.floor(window.innerWidth * 0.8) : 1600}
          direction="left"
          onResize={setDragWidth}
          onResizeEnd={(w) => {
            setDragWidth(null);
            setEditorPanelWidth(w);
          }}
          aria-label="Resize document panel"
        />
      )}

      {/* Content slot — multi-mount when openTabs is populated, with
          off-screen positioning for inactive live tabs. The slot must
          be a flex container so each mount's `flex-1 flex flex-col`
          editor body can participate in flex layout (Sprint 12.5f
          Bug B carried forward from the previous incarnation). The
          slot is also `relative` so absolutely-positioned inactive
          mounts anchor relative to the slot rather than to whatever
          ancestor happened to be `position:relative` first. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* 3.5.7: a new deck being built, over what the panel holds (which stays mounted beneath it). */}
        <DeckBuildView />
        {hasLiveTabs ? (
          <>
            {/* The tab strip's "+" shows the new-document panel over the open tabs, which stay mounted. */}
            {!activeDocumentId && <NewDocumentPanel />}
            {liveTabs.map((tab) => {
              const doc = docsById[tab.docId];
              if (!doc || !workspaceId) return null;
              const isActive = tab.docId === activeDocumentId;
              // Active mount: normal flow, fills the slot. Inactive
              // mounts: anchored off-screen at left:-200vw with
              // visibility:hidden so they don't paint or accept pointer
              // events (an ONLYOFFICE viewer there holds no editor — see
              // the header). aria-hidden masks them from AT.
              const containerStyle: React.CSSProperties = isActive
                ? { position: "relative", width: "100%", height: "100%" }
                : {
                    position: "absolute",
                    left: "-200vw",
                    top: 0,
                    width: "100%",
                    height: "100%",
                    visibility: "hidden",
                  };
              const sharedProps = {
                fileId: doc.id,
                fileName: doc.title,
                workspaceId,
              };
              const reloadKey = docReloadKeys[tab.docId] ?? 0;
              return (
                <div
                  // Sprint 3 (F-1) — the reload counter rides along in the
                  // key so bumpDocReloadKey(docId) forces React to unmount
                  // + remount this entire subtree (whichever viewer it is)
                  // instead of patching in place.
                  key={`${tab.docId}:${reloadKey}`}
                  data-tab-doc-id={tab.docId}
                  // The mount is a flex column so the viewer's
                  // `flex-1 flex flex-col` expands to fill it.
                  className="flex flex-col"
                  style={containerStyle}
                  aria-hidden={!isActive}
                >
                  {/* K7 — check-out on every stored file that has one (switch on, more than one person). An Office
                      file opens for editing only for its holder, so a change of holder reopens it; a deck follows
                      the lease itself. A simpledoc's bar sits above its own status bar. */}
                  {checkoutKindOf(doc.format) === "file" && (
                    <CollabCheckoutBar
                      documentId={doc.id}
                      docTitle={doc.title}
                      kind="file"
                      onMineChange={
                        OFFICE_FORMATS.has(doc.format)
                          ? () => useWorkspaceStore.getState().bumpDocReloadKey(doc.id)
                          : undefined
                      }
                    />
                  )}
                  {doc.format === "docx" ? (
                    <OnlyOfficeEditor
                      // Only the active mount owns the document-editor-
                      // ref singleton. Off-screen mounts pass null for
                      // the ref so Moe's write_to_doc path always
                      // points at whatever the user is looking at.
                      ref={isActive ? handleRefCallback : undefined}
                      {...sharedProps}
                      kind="word"
                      hideHeader
                      isHidden={!isActive}
                    />
                  ) : doc.format === "xlsx" && doc.simplesheet ? (
                    // A simplesheet: a marker in the tab strip says so and opens its Versions; a restore opens the editor
                    // again.
                    <SimplesheetFrame documentId={doc.id} isHidden={!isActive}>
                      {(reload) => (
                        <XlsxViewer key={reload} {...sharedProps} isHidden={!isActive} />
                      )}
                    </SimplesheetFrame>
                  ) : doc.format === "xlsx" ? (
                    <XlsxViewer {...sharedProps} isHidden={!isActive} />
                  ) : doc.format === "pptx" ? (
                    <>
                      {/* A PPTX made from a deck (Open as PPTX) names it; the deck stays the original. */}
                      {doc.madeFromDocumentId ? (
                        <MadeFromLine deckId={doc.madeFromDocumentId} />
                      ) : null}
                      <PptxViewer {...sharedProps} isHidden={!isActive} />
                    </>
                  ) : doc.format === "pdf" ? (
                    // 2026-05-24 — PdfViewer now takes isHidden. With
                    // windowed rendering a backgrounded PDF tab mounts NO
                    // page canvases when hidden (placeholders only), so N
                    // open PDFs no longer each hold a full rasterized page
                    // set in memory. State (zoom/page/scroll) survives the
                    // hidden→active flip. (The prior "off-screen is enough"
                    // assumption was false: the old viewer eagerly
                    // rasterized every page regardless of visibility.)
                    <PdfViewer {...sharedProps} isHidden={!isActive} />
                  ) : doc.format === "simpledoc" ? (
                    <>
                      {/* A simpledoc made from a deck (by Open as simpledoc, before 8 Dec) still names it. */}
                      {doc.madeFromDocumentId ? (
                        <MadeFromLine deckId={doc.madeFromDocumentId} />
                      ) : null}
                      <SimpleDocEditorLazy
                        documentId={doc.id}
                        workspaceId={workspaceId}
                        isHidden={!isActive}
                      />
                    </>
                  ) : doc.format === "simpleslides" ? (
                    // A deck Moe made as HTML pages: each page in a sandboxed frame, read only.
                    // Hidden tabs mount no slide frame (many open decks froze the page on every switch).
                    <SimpleSlidesViewer {...sharedProps} isHidden={!isActive} />
                  ) : isPlainFileDoc(doc) ? (
                    // CSV / TSV / JSON / text / markdown: a read-only view.
                    <PlainFileViewer {...sharedProps} />
                  ) : (
                    // image / other shouldn't end up in openTabs per
                    // A.1's filter, but if they do we render an empty-
                    // state placeholder rather than crashing.
                    <div className="flex h-full items-center justify-center text-sm text-ink-medium">
                      Preview not available for this file type
                    </div>
                  )}
                </div>
              );
            })}
          </>
        ) : activeDocumentId && workspaceId && activeDoc ? (
          // Back-compat single-mount path: pre-tabs flows that flip
          // activeDocumentId directly without populating openTabs.
          // Once every caller goes through A.1's openTab(...), this
          // branch effectively never runs.
          activeDoc.format === "docx" ? (
            <OnlyOfficeEditor
              ref={handleRefCallback}
              fileId={activeDocumentId}
              fileName={activeDoc.title || "Untitled.docx"}
              workspaceId={workspaceId}
              kind="word"
              hideHeader
            />
          ) : activeDoc.format === "xlsx" ? (
            <XlsxViewer
              fileId={activeDocumentId}
              fileName={activeDoc.title}
              workspaceId={workspaceId}
            />
          ) : activeDoc.format === "pptx" ? (
            <PptxViewer
              fileId={activeDocumentId}
              fileName={activeDoc.title}
              workspaceId={workspaceId}
            />
          ) : activeDoc.format === "pdf" ? (
            <PdfViewer
              fileId={activeDocumentId}
              fileName={activeDoc.title}
              workspaceId={workspaceId}
            />
          ) : activeDoc.format === "simpledoc" ? (
            <SimpleDocEditorLazy
              documentId={activeDocumentId}
              workspaceId={workspaceId}
              isHidden={false}
            />
          ) : activeDoc.format === "simpleslides" ? (
            <SimpleSlidesViewer
              fileId={activeDocumentId}
              fileName={activeDoc.title}
              workspaceId={workspaceId}
            />
          ) : isPlainFileDoc(activeDoc) ? (
            <PlainFileViewer
              fileId={activeDocumentId}
              fileName={activeDoc.title}
              workspaceId={workspaceId}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-ink-medium">
              Preview not available for this file type
            </div>
          )
        ) : activeDocumentId ? (
          <div className="flex h-full items-center justify-center text-sm text-ink-medium">
            Preparing document…
          </div>
        ) : (
          <NewDocumentPanel />
        )}
      </div>

      {/* Legacy workspaceName reference silenced to keep linter happy */}
      <span hidden>{workspaceName ?? ""}</span>
    </div>
  );
}
