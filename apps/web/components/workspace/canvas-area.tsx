"use client";

import { useCallback, useMemo, useState, useRef, useEffect, type ReactNode } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Panel,
  SelectionMode,
  PanOnScrollMode,
  useNodesState,
  useEdgesState,
  addEdge,
  useReactFlow,
  type Node,
  type Edge,
  type Connection,
  type NodeTypes,
  type NodeProps,
  type OnConnect,
  type OnNodesChange,
  type OnBeforeDelete,
  type OnSelectionChangeParams,
  type NodeMouseHandler,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Minus,
  Plus,
  Maximize2,
  Type as TypeIcon,
  Table as TableIcon,
  ImagePlus,
} from "lucide-react";

import { InteractiveRow, toast } from "@simplesurface/ui";
// Sprint 35 Phase A: MoePrompt no longer mounts inside canvas-area.
// It now lives in the workspace row as MoePanel (flex sibling
// between AppSidebar and the canvas+doc column). The MoePrompt
// import retired with the float chrome.
// Sprint 42b — the pane context-menu reuses both block-creation hooks
// from floating-palette so we keep create-logic in one place. `coords`
// override on `useCreateBlock` lets the menu spawn at the right-click
// point rather than viewport center.
import { FloatingPalette, useCreateBlock, useCreateImageBlock } from "./floating-palette";
import { CanvasHistoryControls } from "./canvas-history-controls";
import { CanvasSearch } from "../canvas/canvas-search";
// Sprint 37 — bottom-right collapsed-by-default mini-map. Mounts
// inside ReactFlow (as a Panel) so MiniMap can read the live
// viewport from React Flow context. Toggle persists across reloads.
// Sprint 38 — split: the toggle button moves INTO the zoom-controls
// pill (before Minus) so it's no longer a floating orphan; the
// MiniMap frame stays inside <ReactFlow>. Shared open/closed state
// via useMinimapToggle().
import {
  CanvasMinimapFrame,
  CanvasMinimapToggle,
  useMinimapToggle,
} from "../canvas/canvas-minimap";
// One renderer per drawn block type, from the shared list of types (C2).
import { BLOCK_NODE_COMPONENTS } from "../canvas/canvas-node-types";
import { LandingCanvasHero } from "@/components/marketing/landing/landing-canvas-hero";
import type { LandingCanvasPageId } from "@/components/marketing/landing/landing-content-pages";
import { BlockContextMenu } from "../canvas/block-context-menu";
import { CollabCanvasOverlay } from "../collab/canvas-overlay";
import { dropSharedRow, useSharedCanvas } from "@/lib/collab/shared";
import { useCollab } from "@/lib/collab/use-collab";
import { MultiSelectToolbar } from "../canvas/multi-select-toolbar";
import { CanvasAskBox, FOCUS_CANVAS_ASK_EVENT } from "../canvas/canvas-ask-box";
import { ConfirmDeleteDialog } from "../canvas/confirm-delete-dialog";
// Sprint 42b — SaveTemplateModal retired from the pane context-menu.
// Joshua's review of Sprint 42: leaving a "Save as Template" entry
// pointing at a broken loop (write succeeds but no consumer UI since
// Sprint 17.3 cut "From Template") is misleading chrome. The modal
// component itself stays (file-on-disk) in case a future template-
// consumer UI revives it.
import { useCanvasStore } from "@/lib/canvas-store";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { useDeleteBlocks } from "@/lib/use-delete-blocks";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  copyBlockToClipboard,
  copyBlocksToClipboard,
  dispatchShellAction,
} from "../canvas/nodes/_block-shared/block-shell";
import { useDocumentStore } from "@/lib/document-store";
import { blocksToNodes, connectionsToEdges } from "@/lib/canvas-sync";
import {
  FIT_OPTIONS_ANIMATED,
  FIT_OPTIONS_SNAP,
  applyFocusBlock,
  canFitContent,
} from "@/lib/canvas-fit";
import { parseCsv } from "@/lib/csv-parser";
import { extractImageFilesFromClipboard, parseClipboardToBlocks } from "@/lib/block-clipboard";
import type { CanvasBlock } from "@simplesurface/shared";
import { uploadErrorLine } from "@/lib/upload-errors";
import { MarkerType } from "@xyflow/react";

const DEMO_LANDING_ARTBOARD = {
  width: 1440,
  height: 6200,
  heroHeight: 780,
  // Top offset of the hero content block within the artboard (the hero's
  // `top-[119px]`). Used by the mobile fit to pin the hero just under the
  // header rather than vertically centering against the desktop heroHeight.
  heroContentTop: 119,
} as const;

// Below this viewport width the landing demo uses the mobile fit branch:
// the hero content is responsive (narrower + smaller type) and centered in
// the true viewport instead of the desktop fixed-zoom artboard fit. Matches
// the `md` breakpoint used by the header + Moe-default-closed logic.
const DEMO_LANDING_MOBILE_MAX_WIDTH = 768;

// Mobile hero placement. The hero block is centered in the artboard and sized
// via the responsive classes in landing-canvas-hero.tsx; these values place it
// a fixed gap in from the canvas-area's left edge (not centered — that pulled
// it under the sidebar) and a fixed pad below the header. Keep `heroWidth` in
// sync with the hero block's mobile `w-[…px]` class.
const DEMO_LANDING_MOBILE = {
  heroWidth: 344,
  leftGap: 12,
  topPad: 40,
} as const;

const DEMO_LANDING_FIT = {
  targetZoomWhenMoeOpen: 0.8,
  targetZoomWhenMoeClosed: 0.9,
  reserveRight: 24,
  reserveBottom: 82,
  minEffectiveWidth: 520,
  minEffectiveHeight: 420,
} as const;

// Sprint 42 — shared style fn for the pane-context-menu rows so the
// 5 entries don't drift on padding / cursor / disabled colour. Mirrors
// the inline style the menu carried pre-rebuild (when it was a single
// "Save as Template" row) — the rebuild just lifts it to one place.
function paneMenuItemStyle(enabled: boolean): React.CSSProperties {
  return {
    padding: "6px 12px",
    cursor: enabled ? "pointer" : "not-allowed",
    borderRadius: 2,
    color: enabled ? "var(--color-ink-dark)" : "var(--color-ink-light)",
    display: "flex",
    alignItems: "center",
    gap: 8,
  };
}

function isCanvasInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("[data-canvas-interactive='true']");
}

type LandingPageCanvasNodeData = {
  page?: LandingCanvasPageId;
};

function LandingPageCanvasContentNode({ data }: NodeProps<Node<LandingPageCanvasNodeData>>) {
  return (
    <div
      className="landing-page-canvas-content nodrag nopan overflow-hidden"
      style={{ width: DEMO_LANDING_ARTBOARD.width, height: DEMO_LANDING_ARTBOARD.height }}
      onPointerDownCapture={(event) => {
        if (isCanvasInteractiveTarget(event.target)) return;
        event.stopPropagation();
      }}
      onMouseDownCapture={(event) => {
        if (isCanvasInteractiveTarget(event.target)) return;
        event.stopPropagation();
      }}
      onClickCapture={(event) => {
        if (isCanvasInteractiveTarget(event.target)) return;
        event.stopPropagation();
      }}
    >
      <LandingCanvasHero artifact page={data.page ?? "home"} />
    </div>
  );
}

const nodeTypes: NodeTypes = BLOCK_NODE_COMPONENTS;

// The marketing site's public demo canvas (app-replica) also shows a landing
// page as a node. That node is registered for the demo only, never on the
// product canvas.
const demoNodeTypes: NodeTypes = {
  ...nodeTypes,
  landingPageCanvasContent: LandingPageCanvasContentNode,
};

function CanvasAreaInner({
  workspaceName,
  workspaceId,
  demoMode = false,
  onDemoGate,
  demoBlocks,
  demoOverlay,
  demoNodes,
  demoMoeOpen,
}: {
  workspaceName: string;
  workspaceId?: string;
  demoMode?: boolean;
  onDemoGate?: () => void;
  demoBlocks?: CanvasBlock[];
  demoOverlay?: ReactNode;
  demoNodes?: Node[];
  demoMoeOpen?: boolean;
}) {
  const { zoomIn, zoomOut, setViewport, fitView, fitBounds, screenToFlowPosition } = useReactFlow();

  const storeBlocks = useCanvasStore((s) => s.blocks);
  const blocks = demoBlocks ?? storeBlocks;
  const storeConnections = useCanvasStore((s) => s.connections);
  const connections = useMemo(
    () => (demoMode ? [] : storeConnections),
    [demoMode, storeConnections]
  );
  const updateBlock = useCanvasStore((s) => s.updateBlock);
  const addBlock = useCanvasStore((s) => s.addBlock);
  const { takeSnapshot } = useCanvasHistory();
  // Inc 8.3 — every block deletion (keyboard, toolbar, shell, menu)
  // flows through this one path: snapshot + store removal + the
  // shared "Deleted … — Undo" toast.
  const { deleteBlocks } = useDeleteBlocks();
  // Sprint 37A — image-as-canvas-primitive. Drag-drop of image MIME
  // types now spawns a canvas image block at the drop coordinates,
  // routing through this hook. Doc files (docx/xlsx/pptx/pdf) keep
  // routing through apiUploadFile to the doc panel.
  // Sprint 42b — pane context-menu's "Add image" item also fires the
  // same hook, after the user picks a file via the hidden input below.
  const createImageBlock = useCreateImageBlock(workspaceId);
  // Sprint 42b — pane context-menu's Add Text/Table items reuse
  // FloatingPalette's create hook with a `coords` override so the new
  // block lands at the right-click point, not viewport center.
  const createBlock = useCreateBlock();
  const addConnection = useCanvasStore((s) => s.addConnection);
  const removeConnection = useCanvasStore((s) => s.removeConnection);
  // Front-door launch flow: the large empty-workspace picker is no
  // longer mounted inside the canvas. New workspaces now open into
  // the real app surface with Moe and a blank canvas available.
  // Sprint 41 — canvas visibility is independent of docPanelOpen.
  //
  // History:
  //   - Sprint 31 routed `docPanelOpen=true` through "canvas hidden,
  //     panel fills row" mode-swap.
  //   - Sprint 34 reversed that and brought back side-by-side: canvas
  //     stayed visible while a doc was open, with a ResizeHandle
  //     between them.
  //   - Sprint 39E forced mutual exclusivity again to avoid the 299px
  //     canvas dead-band on a 13" laptop with Moe + Canvas + Doc all
  //     open. The Canvas+Doc tab pair lived in DocTabs.
  //   - Sprint 41 restores side-by-side: canvas + doc are independent
  //     toggles in the AppHeader's [Moe][Canvas][Doc] cluster, each
  //     gated by its own visibility flag (canvasVisible / docPanelOpen).
  //     The 13" guardrail moves into toggleDocPanel: opening Doc on
  //     a tight viewport with Moe+Canvas already visible auto-collapses
  //     the sidebar to recover ~200px.
  //
  // Hide via display:none (not unmount) so FloatingPalette state,
  // Moe context, and ReactFlow's internal viewport survive the
  // round-trip; toggling canvas feels instant, not "the canvas
  // reloaded."
  const fullScreenEditor = useWorkspaceStore((s) => s.fullScreenEditor);
  const docPanelOpen = useWorkspaceStore((s) => s.docPanelOpen);
  const canvasVisible = useWorkspaceStore((s) => s.canvasVisible);
  const canvasHidden = fullScreenEditor || !canvasVisible;
  // Sprint M3-C (Bundle F) — canvas + doc panel side-by-side: neither
  // `canvasHidden` nor `isHidden` flips when the user clicks from the
  // canvas back into an already-open, already-foreground doc panel, so
  // the canvas-scoped keydown/paste handlers below would otherwise keep
  // intercepting keystrokes the user clearly meant for the document.
  // `activePane` (set on pointerdown — see the canvas-root handler
  // further down, and doc-panel.tsx's mirror) is the click-driven
  // "who's focused" signal for exactly this case; it's a no-op outside
  // side-by-side (docHasFocus is only ever true when both panes share
  // the row).
  const activePane = useWorkspaceStore((s) => s.activePane);
  const docHasFocus = docPanelOpen && canvasVisible && !fullScreenEditor && activePane === "doc";
  // Sprint 42 — canvas pane context-menu rebuild. The wheel-mode
  // preference drives ReactFlow's pan/zoom-on-scroll plumbing further
  // down, and the toggle row in the menu calls toggleCanvasWheelMode()
  // to flip it. Selecting individual setters (rather than the whole
  // store) so the canvas re-renders only when wheel-mode or
  // moePanelOpen actually change.
  const canvasWheelMode = useWorkspaceStore((s) => s.canvasWheelMode);
  const moePanelOpen = useWorkspaceStore((s) => s.moePanelOpen);
  const effectiveMoePanelOpen = demoMode && demoMoeOpen !== undefined ? demoMoeOpen : moePanelOpen;

  // Sprint 38 — mini-map state lifted to canvas-area so the toggle
  // button can live in the zoom-controls pill (chrome layer, outside
  // ReactFlow) while the frame mounts inside ReactFlow. Both pieces
  // read the same `open` flag; toggling either rebroadcasts to both.
  const { open: minimapOpen, toggle: toggleMinimap } = useMinimapToggle();

  const [zoom, setZoom] = useState(() => (demoMode ? (effectiveMoePanelOpen ? 80 : 90) : 100));
  const [selectedNodes, setSelectedNodes] = useState<Node[]>([]);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    nodeId: string;
  } | null>(null);
  const [paneContextMenu, setPaneContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  // Inc 8.3 — single confirm dialog shared by both bulk-delete entry
  // points (keyboard Delete via onBeforeDelete, and the multi-select
  // toolbar trash button). The async gate parks its resolver here so
  // a click on Cancel/Delete settles the awaiting promise.
  const [bulkDeleteCount, setBulkDeleteCount] = useState(0);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const bulkDeleteResolveRef = useRef<((confirmed: boolean) => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Sprint 42b — image picker for the pane context-menu's "Add image"
  // item. Separate from `fileInputRef` (which accepts docs + raster)
  // because this one is image-only (matches FloatingPalette behavior).
  // The pending-coords ref captures the right-click point at the
  // moment the user clicks "Add image"; the picker fires async, so
  // closing the menu wipes paneContextMenu state before the file
  // lands. Using a ref (not state) keeps the value alive across the
  // user picking a file without forcing a re-render.
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const pendingImageCoordsRef = useRef<{ x: number; y: number } | null>(null);
  // Ref on the canvas-area's outer positioned div — the magnetic
  // palette snaps to this container's edges.
  const canvasRootRef = useRef<HTMLDivElement>(null);

  // File drop handler for canvas
  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = demoMode ? "none" : "copy";
    },
    [demoMode]
  );

  const handleFileDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      // K4 — a row dragged in from the Shared list lands where it was dropped.
      if (!demoMode && dropSharedRow(e, screenToFlowPosition)) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0 || !workspaceId) return;

      // Sprint 9 audit: removed broken `if (!token) return` guard —
      // the Sprint-7 auth-store compat shim makes `token` always
      // null, so this short-circuited every drop. `apiUploadFile`
      // reads the live Clerk token internally.

      const basePosition = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const COLS = 3;
      const GAP_X = 220;
      const GAP_Y = 280;

      await Promise.allSettled(
        files.map(async (file, i) => {
          const col = i % COLS;
          const row = Math.floor(i / COLS);
          const x = basePosition.x + col * GAP_X;
          const y = basePosition.y + row * GAP_Y;
          const now = new Date().toISOString();

          try {
            // CSV files → table block directly (no GCS upload needed)
            if (file.type === "text/csv" || file.name.endsWith(".csv")) {
              const text = await file.text();
              const { columns, rows } = parseCsv(text);
              if (columns.length > 0) {
                const block: CanvasBlock = {
                  id: crypto.randomUUID(),
                  type: "table",
                  x,
                  y,
                  width: Math.max(400, columns.length * 120),
                  height: Math.max(200, (Math.min(rows.length, 20) + 1) * 36 + 60),
                  data: { type: "table", columns, rows },
                  tags: [],
                  locked: false,
                  createdAt: now,
                  updatedAt: now,
                };
                addBlock(block);
                return;
              }
            }

            // Sprint 37A — image MIME types spawn a canvas image
            // block at the drop coordinates rather than uploading
            // into the doc panel. Per the locked spec, image is a
            // first-class canvas primitive; the doc panel is for
            // OnlyOffice-shaped artifacts (DOCX/XLSX/PPTX) + PDFs.
            // SVG is intentionally NOT in the canvas-image set —
            // SVG is treated as a doc/file artifact (it's editable
            // text, lives in the sidebar) for parity with the
            // existing PNG/JPEG/SVG mixed-input handling.
            if (
              file.type === "image/png" ||
              file.type === "image/jpeg" ||
              file.type === "image/webp"
            ) {
              await createImageBlock({ file, coords: { x, y } });
              return;
            }

            // Sprint 12.6 (D2.9): drag-drop of non-CSV files
            // uploads into the workspace and surfaces them in the
            // sidebar's documents panel — no canvas block spawns.
            // Pre-12.6 we'd create a 200×260 file block that
            // duplicated the sidebar entry; CTPO de-scoped that
            // path. The user finds the uploaded artifact in the
            // sidebar (post-12.5h: same list as docx-native rows)
            // and clicks to open in the right panel.
            // Route through the document STORE so the dropped doc syncs
            // into client state immediately (added to the store +
            // activeDocumentId) and appears in the sidebar without a
            // reload. The raw apiUploadFile POSTed but never synced the
            // store, so dropped files only surfaced after a refresh.
            await useDocumentStore.getState().uploadFile(file);
            // The (x, y) drop coordinates intentionally go unused now
            // that drops land in the documents panel, not a canvas block.
            void x;
            void y;
            void now;
          } catch (err) {
            // Sprint 12.5 (3.3): toast on every file-op failure.
            // Silent catches hid upload regressions (e.g. GCS quota)
            // for too long pre-12.5.
            console.error(`File upload failed for ${file.name}:`, err);
            toast(uploadErrorLine(err, file));
          }
        })
      );
    },
    [workspaceId, screenToFlowPosition, addBlock, createImageBlock, demoMode]
  );

  // Upload button handler (reused by empty state + block palette).
  //
  // Sprint 12.5 (2.3): when called from the empty-state picker,
  // OnlyOffice-shaped uploads (DOCX/PPTX/XLSX) spawn at 800x600 so
  // the analyst sees an editor with actual page content, not a
  // 200x260 thumbnail-only "looks broken" tile. Drag-drop keeps
  // the small thumbnail size — drag is a quick stash, not "I'm
  // starting work on this big artifact."
  //
  // Detection: the optional `opts.prominent` flag flips the size.
  // The picker passes it; drag-drop omits it.
  const handleFileUpload = useCallback(
    async (file: File, opts?: { prominent?: boolean }) => {
      if (!workspaceId) return;
      // Sprint 9 audit: same fix as handleFileDrop — apiUploadFile
      // reads the live Clerk token internally; the compat-shim
      // `token` here was always null, short-circuiting every upload.
      const now = new Date().toISOString();
      const maxY = useCanvasStore
        .getState()
        .blocks.reduce((max, b) => Math.max(max, b.y + b.height), 0);
      const y = maxY > 0 ? maxY + 40 : 200;

      try {
        // CSV files → table block directly
        if (file.type === "text/csv" || file.name.endsWith(".csv")) {
          const text = await file.text();
          const { columns, rows } = parseCsv(text);
          if (columns.length > 0) {
            addBlock({
              id: crypto.randomUUID(),
              type: "table",
              x: 200,
              y,
              width: Math.max(400, columns.length * 120),
              height: Math.max(200, (Math.min(rows.length, 20) + 1) * 36 + 60),
              data: { type: "table", columns, rows },
              tags: [],
              locked: false,
              createdAt: now,
              updatedAt: now,
            });
            return;
          }
        }

        // Sprint 12.6 (D2.9): uploads land in the documents panel, not a
        // canvas file block (pre-12.6 the block duplicated the sidebar
        // row for no UX win).
        // Route through the document STORE (not the raw apiUploadFile)
        // so the new doc enters client state immediately: it's added to
        // the store, becomes activeDocumentId, and we open the doc panel
        // — mirroring the New Word/PPT/Excel handlers. The raw
        // apiUploadFile POSTs to the server but never syncs the store,
        // so the upload was invisible (no sidebar row, no panel) until a
        // full reload — i.e. the Upload button looked broken.
        const newId = await useDocumentStore.getState().uploadFile(file);
        if (newId) useWorkspaceStore.getState().setDocPanelOpen(true);
        // opts.prominent is meaningless now (no canvas block spawns);
        // kept in the signature so existing callers don't need editing.
        void opts;
        void now;
        void y;
      } catch (err) {
        // Sprint 12.5 (3.3): toast on file-op failure.
        console.error("File upload failed:", err);
        toast(uploadErrorLine(err, file));
      }
    },
    [workspaceId, addBlock]
  );

  // Ctrl+F for canvas search
  useEffect(() => {
    function handleSearchKey(e: KeyboardEvent) {
      // Canvas-scoped shortcut: inert when the canvas is hidden (doc panel
      // foreground / full-screen editor) so Ctrl+F reaches the document's
      // own find instead of toggling the canvas search (PR C — same
      // canvasHidden standard #647 applied to the delete key). Sprint
      // M3-C — also inert when side-by-side and the doc pane is active.
      if (canvasHidden || docHasFocus) return;
      if (e.ctrlKey && e.key === "f") {
        const target = e.target as HTMLElement;
        if (isTypingTarget(target)) return;
        e.preventDefault();
        if (demoMode) {
          onDemoGate?.();
          return;
        }
        setShowSearch((s) => !s);
      }
    }
    window.addEventListener("keydown", handleSearchKey);
    return () => window.removeEventListener("keydown", handleSearchKey);
  }, [canvasHidden, docHasFocus, demoMode, onDemoGate]);

  // No single-letter shortcuts on the canvas (C3): a bare "D" used to duplicate the selected block whenever its editor
  // was closed, so the analyst's first keystroke on a selected block cloned it. Duplicate is in the block's menu.

  // Ctrl/Cmd+C — copy selected block to OS clipboard (Pass 15).
  //
  // One or several selected blocks; several copy as one combined item.
  //
  // Skips when a text input / textarea / contenteditable has focus so
  // Ctrl+C on selected text inside a cell / input does the normal
  // browser copy. Also skips when the user has a text range selected
  // in the document — window.getSelection() exposes that.
  useEffect(() => {
    function handleCopyKey(e: KeyboardEvent) {
      // PR C — when the canvas is hidden, Ctrl+C belongs to the document,
      // never a canvas block. Sprint M3-C — same when side-by-side and
      // the doc pane is the active one.
      if (canvasHidden || docHasFocus) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key !== "c" && e.key !== "C") return;
      const target = e.target as HTMLElement;
      if (isTypingTarget(target)) return;
      // If there's an active text selection, let the browser handle
      // the copy — the user is copying text, not a block. This also
      // covers "user selected text across multiple blocks" which
      // block-level copy wouldn't honor anyway.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) return;

      if (selectedNodes.length === 0) return;
      const selectedIds = new Set(selectedNodes.map((n) => n.id));
      const selectedBlocks = blocks.filter((b) => selectedIds.has(b.id));
      if (selectedBlocks.length === 0) return;
      e.preventDefault();
      // One block: the usual single copy (images included). Several: one
      // combined clipboard item in board reading order.
      if (selectedBlocks.length === 1) void copyBlockToClipboard(selectedBlocks[0]);
      else void copyBlocksToClipboard(selectedBlocks);
    }
    window.addEventListener("keydown", handleCopyKey);
    return () => window.removeEventListener("keydown", handleCopyKey);
  }, [canvasHidden, docHasFocus, selectedNodes, blocks]);

  // Pass 19c: Ctrl+N / Ctrl+S. In the app these are workspace-level and
  // live on the workspace page (the canvas is often not mounted there,
  // WX-1); this copy serves the demo canvas only, where they gate.
  //
  // Ctrl+N: creates a new blank document. Open existing Ctrl+K
  //   command palette already serves "Open…" — no separate Ctrl+O
  //   modal needed.
  // Ctrl+S: explicit save toast. Autosave already writes to the
  //   server; Ctrl+S is a "confirm save is done" affordance that
  //   users trained on Word/Google Docs reach for reflexively. If
  //   the doc IS saving, we wait for it; if it's dirty with no
  //   save in flight, we tell the user it'll happen momentarily.
  //
  // Both guard against editable focus so the user's own Ctrl+N /
  // Ctrl+S inside the browser / an input works normally.
  useEffect(() => {
    if (!demoMode) return;
    function handleShortcut(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement;
      const inEditable = isTypingTarget(target);

      if (e.key.toLowerCase() === "n" && !e.shiftKey) {
        // Ctrl+N: new document. Always fires (document creation is
        // a workspace-level action, not a "typing" action). Creates a
        // native simple.doc — the lightweight default, matching the
        // sidebar's "New Document" entry; "New Word" is an explicit
        // menu choice, not the reflexive shortcut.
        e.preventDefault();
        if (demoMode) {
          onDemoGate?.();
          return;
        }
        void useDocumentStore.getState().createSimpleDoc("Untitled");
        useWorkspaceStore.getState().setDocPanelOpen(true);
        toast("New simpledoc created");
        return;
      }
      if (e.key.toLowerCase() === "s" && !e.shiftKey) {
        // Ctrl+S: skip if user is inside an input (might mean
        // something else locally). Otherwise show save status.
        if (inEditable && target.tagName !== "DIV") return;
        e.preventDefault();
        if (demoMode) {
          onDemoGate?.();
          return;
        }
        const s = useDocumentStore.getState();
        if (s.isSaving) {
          toast("Saving…");
        } else if (s.isDirty) {
          toast("Will save automatically");
        } else if (s.lastSavedAt) {
          toast("All changes saved");
        }
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [demoMode, onDemoGate]);

  // S4 (D16) — the full-screen shortcuts (Cmd/Ctrl+Shift+Enter, Esc)
  // moved to `lib/use-fullscreen-editor-shortcuts.ts` and are mounted by
  // the shell instead. They were unreachable from here whenever the
  // canvas was hidden, which is exactly the state full-screen is entered
  // from. See that file for the full account.

  // Phase 2 (BlockShell) — keyboard shortcuts for the floating panel
  // (spec §7). These all target the FIRST selected block (a reasonable
  // default for the multi-select case; the floating panel itself only
  // shows on single-select per spec §11 OQ 3).
  //
  //   Cmd/Ctrl+E   → expand to fullscreen
  //   Cmd/Ctrl+M   → send to Moe
  //   Cmd/Ctrl+L   → toggle lock
  //   Enter/Space  → enter edit mode (delegated to shell's `edit`)
  //   /            → open "Ask Moe" on the selection (live, 17 Nov: the box shows as a chip until asked for). Not a
  //                  letter (C3: no single-letter shortcuts), and never while typing, so a "/" in a block's text or
  //                  a simpledoc's slash menu is untouched.
  //
  // Each binding skips while the user is typing in an editable
  // surface so it doesn't fight the editor's own shortcuts. Esc
  // dismissal of edit/select is owned by individual blocks + the
  // pre-existing full-screen handler above (two-stage spec §7).
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (canvasHidden || docHasFocus) return; // PR C / M3-C — block shortcuts are canvas-scoped
      const target = e.target as HTMLElement;
      const inEditable = isTypingTarget(target);
      if (inEditable) return;
      if (selectedNodes.length === 0) return;
      if (demoMode) {
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        const wouldAct =
          (mod && (key === "e" || key === "m" || key === "l")) ||
          ((e.key === "Enter" || e.key === " ") && !e.shiftKey && !mod && !e.altKey);
        if (wouldAct) {
          e.preventDefault();
          onDemoGate?.();
        }
        return;
      }
      const firstId = selectedNodes[0].id;

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "e") {
        e.preventDefault();
        dispatchShellAction(firstId, "expand");
        return;
      }
      if (mod && key === "m") {
        e.preventDefault();
        dispatchShellAction(firstId, "moe");
        return;
      }
      if (mod && key === "l") {
        e.preventDefault();
        dispatchShellAction(firstId, "lock");
        return;
      }
      if (e.key === "/" && !mod && !e.altKey) {
        // preventDefault: the "/" is not typed into the box it opens.
        e.preventDefault();
        window.dispatchEvent(new Event(FOCUS_CANVAS_ASK_EVENT));
        return;
      }
      // Enter / Space enters edit mode when not in editable. No
      // modifiers — modifier+Enter is reserved for Cmd+Shift+Enter
      // (full-screen toggle, handled above).
      if ((e.key === "Enter" || e.key === " ") && !e.shiftKey && !mod && !e.altKey) {
        // Only fire when the block has an `edit` slot wired —
        // dispatchShellAction returns true if the handler ran. If
        // the shell's edit handler is absent (no extraSlots: ["edit"]),
        // returning true on Enter would prevent the page-level
        // default; gate on whether dispatch succeeded.
        const dispatched = dispatchShellAction(firstId, "edit");
        if (dispatched) e.preventDefault();
      }
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [canvasHidden, docHasFocus, selectedNodes, demoMode, onDemoGate]);

  // Paste TSV / HTML / OOXML-rich content into the canvas as one or
  // more new blocks (Sprint 12). Triggered by any paste event on
  // window, guarded so the native paste still reaches inputs /
  // textareas / contenteditable surfaces — we only intercept when the
  // target isn't an editable field (i.e. the user really meant to
  // paste onto the canvas).
  //
  // Sprint 12 expanded the parser from "tables only" to "any clip-
  // board content" — paragraphs/headings paste as text blocks, tables
  // paste as table blocks, mixed clipboards (e.g. a Word selection
  // that has both a heading and a table) produce multiple blocks
  // stacked vertically.
  //
  // Sprint 37C — image MIME types are now first-class on the paste
  // path too (matching Sprint 37A's drag-drop image branch). Pre-37C,
  // Ctrl+V with a Snipping Tool screenshot / browser "Copy image" /
  // Word inline image silently dropped: the original Sprint 12
  // implementation read only text/html + text/plain. We now scan
  // `clipboardData.items` for image bytes FIRST; when found, route
  // each file through the same createImageBlock helper drag-drop
  // uses (upload to GCS → addBlock with `type: "image"`). Mixed
  // clipboards (image bytes + Word-style `<img>` HTML wrapper around
  // the same bitmap) hit the image branch and return early — the
  // text path would otherwise paste a useless `<img>`-less fallback
  // alongside the real image block.
  //
  // Source can be Word, Excel, PowerPoint (post-download), Google
  // Sheets/Docs, OnlyOffice's editor, or anything that puts text/html
  // + text/plain on the clipboard. parseClipboardToBlocks returns []
  // for unrecognized content, in which case we don't preventDefault —
  // the paste falls through to whatever default the browser would
  // have done (usually nothing on the canvas, which is fine).
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      // PR C — a paste while the canvas is hidden belongs to the document,
      // not the canvas. Sprint M3-C — same when side-by-side and the doc
      // pane is active.
      if (canvasHidden || docHasFocus) return;
      const target = e.target as HTMLElement | null;
      if (target && isTypingTarget(target)) {
        return;
      }
      if (demoMode) {
        e.preventDefault();
        onDemoGate?.();
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      // Sprint 37C — image bytes branch. extractImageFilesFromClipboard
      // pulls every `file`-kind entry with an `image/*` MIME type off the
      // DataTransferItemList. Module-scope so the unit test can hit it
      // directly without mounting CanvasArea.
      const imageFiles = extractImageFilesFromClipboard(cd.items);
      if (imageFiles.length > 0) {
        // Sprint 37C — preventDefault BEFORE the awaits so the
        // browser doesn't also paste an `<img>`-as-text fallback
        // into whatever has focus. takeSnapshot here so the whole
        // paste is one undo step regardless of file count.
        e.preventDefault();
        takeSnapshot();
        const baseCenter = screenToFlowPosition({
          x: typeof window !== "undefined" ? window.innerWidth / 2 : 400,
          y: typeof window !== "undefined" ? window.innerHeight / 2 : 300,
        });
        // Horizontal stagger so a multi-image clipboard (rare —
        // most OS clipboards only hold one bitmap at a time, but
        // some apps export image + thumbnail or multi-select Drive
        // copies) reads left-to-right instead of stacking on top of
        // itself. 320px ≤ the default clamp ceiling, so neighbours
        // touch but don't overlap.
        const IMAGE_STAGGER = 320;
        void (async () => {
          for (let i = 0; i < imageFiles.length; i++) {
            const file = imageFiles[i]!;
            await createImageBlock({
              file,
              coords: { x: baseCenter.x + i * IMAGE_STAGGER, y: baseCenter.y },
              // Snapshot already taken at the top of the paste so
              // the whole batch is one undo entry. Per-file
              // snapshots would split a 3-image paste into 3
              // undos, which contradicts the user's "one paste"
              // mental model.
              takeSnapshot: false,
            });
          }
          // useCreateImageBlock already toasts per-image ("Created
          // Image block on canvas →"). Extra paste-level toast on
          // multi-image only — single image is covered by that
          // per-image toast.
          if (imageFiles.length > 1) {
            toast(`Pasted ${imageFiles.length} images`);
          }
        })();
        return;
      }

      const html = cd.getData("text/html");
      const plain = cd.getData("text/plain");
      const parsed = parseClipboardToBlocks(html || null, plain || null);
      if (parsed.length === 0) return;

      // Self-paste dedupe (2026-05): blockToClipboard stamps emitted
      // HTML with an origin marker. If the source block is still
      // present on this workspace's canvas, the paste is "duplicate
      // myself" — silently no-op rather than create a visual copy.
      // External paste (Word/Excel/OnlyOffice → canvas) has no marker
      // and falls through. Ctrl+D is the supported "duplicate" path.
      const currentState = useCanvasStore.getState();
      const currentWorkspaceId = currentState.workspaceId ?? undefined;
      const currentBlockIds = new Set(currentState.blocks.map((b) => b.id));
      const itemsToCreate = parsed.filter((item) => {
        if (!item.sourceBlockId) return true; // external paste
        if (!currentBlockIds.has(item.sourceBlockId)) return true; // source deleted → recreate
        // Marker carries workspaceId; if it's set AND differs from the
        // current workspace, treat as cross-canvas paste and create.
        if (
          item.sourceWorkspaceId &&
          currentWorkspaceId &&
          item.sourceWorkspaceId !== currentWorkspaceId
        ) {
          return true;
        }
        return false; // dedupe — same block on same canvas
      });
      const skippedCount = parsed.length - itemsToCreate.length;

      e.preventDefault();

      if (itemsToCreate.length === 0) {
        // All items were self-paste dedupes — don't pollute undo stack
        // with a no-op snapshot, just inform the user.
        toast("Already on canvas — Ctrl+D to duplicate");
        return;
      }

      takeSnapshot();

      // Position: center of the current viewport. Using viewport
      // center (not pointer position) because paste is usually
      // keyboard-triggered and we don't want to track every
      // mousemove just to answer this question. Multi-block pastes
      // stack vertically with a small gap so they read in clipboard
      // order — first paragraph at top, table below, etc.
      const { x: baseX, y: baseY } = screenToFlowPosition({
        x: typeof window !== "undefined" ? window.innerWidth / 2 : 400,
        y: typeof window !== "undefined" ? window.innerHeight / 2 : 300,
      });
      const STACK_GAP = 24;

      const now = new Date().toISOString();
      let cursorY = baseY;
      let textCount = 0;
      let tableRowCount = 0;
      let tableColCount = 0;

      for (const item of itemsToCreate) {
        if (item.kind === "table") {
          const columns = item.columns.map((name, i) => ({
            id: `c${i}`,
            name,
            type: "text" as const,
          }));
          const rows = item.rows.map((cells, i) => ({
            id: `r${i}`,
            cells: Object.fromEntries(columns.map((col, j) => [col.id, cells[j] ?? ""])),
          }));
          const width = Math.max(400, columns.length * 120);
          const height = Math.max(200, (Math.min(rows.length, 20) + 1) * 36 + 60);
          const block: CanvasBlock = {
            id: crypto.randomUUID(),
            type: "table",
            x: baseX,
            y: cursorY,
            width,
            height,
            data: { type: "table", columns, rows },
            tags: [],
            locked: false,
            createdAt: now,
            updatedAt: now,
          };
          addBlock(block);
          cursorY += height + STACK_GAP;
          tableRowCount += rows.length;
          tableColCount = Math.max(tableColCount, columns.length);
        } else if (item.kind === "text") {
          // Tiptap accepts HTML on init and downgrades unknown tags,
          // so passing the sanitized clipboard HTML straight into
          // `data.content` lands as a real rich-text block. The
          // height is a reasonable starting estimate; the block
          // resizer + Tiptap auto-grow take it from there.
          const width = 480;
          const height = 160;
          const block: CanvasBlock = {
            id: crypto.randomUUID(),
            type: "text",
            x: baseX,
            y: cursorY,
            width,
            height,
            data: { type: "text", content: item.html },
            tags: [],
            locked: false,
            createdAt: now,
            updatedAt: now,
          };
          addBlock(block);
          cursorY += height + STACK_GAP;
          textCount++;
        }
      }

      // Toast: prefer the most informative summary. Single table is
      // the common case and keeps the row × col detail; mixed pastes
      // collapse to a count. If some items were deduped against
      // already-on-canvas sources, tell the user how many landed vs
      // how many were skipped so they don't wonder where the missing
      // blocks went.
      if (skippedCount > 0) {
        toast(
          `Pasted ${itemsToCreate.length} of ${parsed.length} items (others already on canvas)`
        );
      } else if (itemsToCreate.length === 1 && itemsToCreate[0].kind === "table") {
        toast(
          `Pasted ${tableRowCount} ${tableRowCount === 1 ? "row" : "rows"} × ${tableColCount} ${
            tableColCount === 1 ? "column" : "columns"
          }`
        );
      } else if (itemsToCreate.length === 1 && itemsToCreate[0].kind === "text") {
        toast("Pasted text block");
      } else {
        toast(
          `Pasted ${itemsToCreate.length} blocks (${textCount} text, ${itemsToCreate.length - textCount} table)`
        );
      }
    }
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [
    canvasHidden,
    docHasFocus,
    addBlock,
    screenToFlowPosition,
    takeSnapshot,
    createImageBlock,
    demoMode,
    onDemoGate,
  ]);

  // Convert store → ReactFlow
  // K4 — other people's shared blocks on my canvas render locked (their words are the author's).
  const foreignIds = useCanvasStore((s) => s.foreignIds);
  const initialNodes = useMemo(
    () => demoNodes ?? blocksToNodes(blocks, null, new Set(foreignIds)),
    [demoNodes, blocks, foreignIds]
  );
  const initialEdges = useMemo(() => connectionsToEdges(connections), [connections]);

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  // K4 — collaboration (switch on): the Shared list's blocks I placed join my canvas's blocks in the store; the list
  // and my placements are re-read on focus and after each of my actions. Off: nothing is fetched.
  const collab = useCollab();
  useSharedCanvas(!!collab && !demoMode ? (workspaceId ?? null) : null);
  const renderedNodes = nodes;
  const renderedEdges = edges;

  useEffect(() => {
    if (!demoMode) return;
    setNodes(initialNodes);
    setEdges([]);
  }, [demoMode, initialNodes, setNodes, setEdges]);

  const hasLandingDemoNode = useMemo(
    () => demoMode && initialNodes.some((node) => node.type === "landingPageCanvasContent"),
    [demoMode, initialNodes]
  );
  const [landingDemoViewportReady, setLandingDemoViewportReady] = useState(!hasLandingDemoNode);

  const fitLandingDemoHero = useCallback(
    (duration = 0) => {
      if (!hasLandingDemoNode) return;
      const root = canvasRootRef.current;
      if (!root) return;

      const width = root.clientWidth;
      const height = root.clientHeight;
      if (width <= 0 || height <= 0) return;

      // Mobile — the hero content is responsive (narrower block + bigger,
      // bolder type). Rather than the desktop fixed-zoom artboard fit, place
      // the hero block a fixed gap in from the canvas-area's left edge and a
      // fixed pad below the header. The rest of the artboard stays desktop-
      // width; the user pans to explore it (deliberate — sections are being
      // made responsive one at a time).
      if (typeof window !== "undefined" && window.innerWidth < DEMO_LANDING_MOBILE_MAX_WIDTH) {
        const zoom = DEMO_LANDING_FIT.targetZoomWhenMoeClosed;
        // The hero block is centered in the artboard, so its left edge sits at
        // (ARTBOARD.width - heroWidth) / 2 in artboard px. Offset the viewport
        // so that edge lands `leftGap` px in from the canvas-area's left edge.
        const heroLeftArtboard = (DEMO_LANDING_ARTBOARD.width - DEMO_LANDING_MOBILE.heroWidth) / 2;
        const x = DEMO_LANDING_MOBILE.leftGap - heroLeftArtboard * zoom;
        const y = DEMO_LANDING_MOBILE.topPad - DEMO_LANDING_ARTBOARD.heroContentTop * zoom;
        setViewport({ x, y, zoom }, { duration });
        setZoom(Math.round(zoom * 100));
        setLandingDemoViewportReady(true);
        return;
      }

      const effectiveWidth = Math.max(
        DEMO_LANDING_FIT.minEffectiveWidth,
        width - DEMO_LANDING_FIT.reserveRight
      );
      const effectiveHeight = Math.max(
        DEMO_LANDING_FIT.minEffectiveHeight,
        height - DEMO_LANDING_FIT.reserveBottom
      );
      const nextZoom = effectiveMoePanelOpen
        ? DEMO_LANDING_FIT.targetZoomWhenMoeOpen
        : DEMO_LANDING_FIT.targetZoomWhenMoeClosed;

      const x = (effectiveWidth - DEMO_LANDING_ARTBOARD.width * nextZoom) / 2;
      const y = (effectiveHeight - DEMO_LANDING_ARTBOARD.heroHeight * nextZoom) / 2;

      setViewport({ x, y, zoom: nextZoom }, { duration });
      setZoom(Math.round(nextZoom * 100));
      setLandingDemoViewportReady(true);
    },
    [effectiveMoePanelOpen, hasLandingDemoNode, setViewport]
  );

  useEffect(() => {
    if (!hasLandingDemoNode) return;
    const root = canvasRootRef.current;
    if (!root) return;

    let frame = 0;
    const timers: number[] = [];
    const scheduleFit = (delay = 0) => {
      const run = () => {
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => fitLandingDemoHero(0));
      };
      if (delay === 0) {
        run();
      } else {
        timers.push(window.setTimeout(run, delay));
      }
    };

    scheduleFit(0);
    scheduleFit(80);
    scheduleFit(240);
    scheduleFit(600);

    const observer = new ResizeObserver(() => {
      scheduleFit(0);
    });
    observer.observe(root);

    return () => {
      window.cancelAnimationFrame(frame);
      for (const timer of timers) window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [hasLandingDemoNode, fitLandingDemoHero]);

  const handleFlowInit = useCallback(() => {
    if (!hasLandingDemoNode) return;
    window.requestAnimationFrame(() => fitLandingDemoHero(0));
  }, [fitLandingDemoHero, hasLandingDemoNode]);

  // Sync store blocks → ReactFlow nodes when store changes.
  //
  // Sprint 17.8 #4 — pass pendingFocusBlockId so the freshly-created
  // block lands selected. consumeFocusBlock() clears the field after
  // pan + selection so subsequent block edits don't keep re-focusing.
  const pendingFocusBlockId = useCanvasStore((s) => s.pendingFocusBlockId);
  const consumeFocusBlock = useCanvasStore((s) => s.consumeFocusBlock);
  const prevBlocksRef = useRef(blocks);
  useEffect(() => {
    if (prevBlocksRef.current !== blocks) {
      prevBlocksRef.current = blocks;
      setNodes((currentNodes) => {
        const selectedIds = new Set(
          currentNodes.filter((node) => node.selected).map((node) => node.id)
        );
        const foreign = new Set(useCanvasStore.getState().foreignIds);
        return blocksToNodes(blocks, pendingFocusBlockId, foreign).map((node) => ({
          ...node,
          selected: pendingFocusBlockId
            ? node.id === pendingFocusBlockId
            : selectedIds.has(node.id),
        }));
      });
    }
  }, [blocks, setNodes, pendingFocusBlockId]);

  // Sprint 17.8 #4 / canvas-focus-zoom — zoom-to-fit the pending-focus
  // block and clear the request. Runs after the sync effect above so
  // the node exists. fitBounds re-scales the viewport so the block
  // fills the canvas with ~20% padding; the maxZoom 1.5 clamp keeps
  // tiny blocks (e.g. skill-refusal cards) from blowing up to 4x, and
  // the minZoom 0.5 clamp keeps very large blocks from yanking the
  // user out to a useless overview. Fires once per request: the
  // consumeFocusBlock() below clears the field so subsequent block
  // edits / autosave roundtrips don't keep re-zooming.
  useEffect(() => {
    if (!pendingFocusBlockId) return;
    const block = blocks.find((b) => b.id === pendingFocusBlockId);
    applyFocusBlock(block, fitBounds, consumeFocusBlock);
  }, [pendingFocusBlockId, blocks, fitBounds, consumeFocusBlock]);

  const prevConnsRef = useRef(connections);
  useEffect(() => {
    if (prevConnsRef.current !== connections) {
      prevConnsRef.current = connections;
      setEdges(connectionsToEdges(connections));
    }
  }, [connections, setEdges]);

  // Handle node position changes — sync back to store on drag end.
  //
  // Sprint 17.3 #2 (audit A3): snapshot the canvas BEFORE any
  // structural mutation (drag-end commit OR Backspace/Delete remove)
  // so the topbar undo/redo buttons enable for the two most common
  // canvas interactions. Pre-fix the keyboard / context-menu paths
  // (add block, paste, duplicate, delete-from-context-menu) all
  // snapshotted, but drag-end and Backspace-delete didn't — leaving
  // the buttons present-but-disabled for analysts who only ever
  // moved or deleted via the canvas itself.
  //
  // Snapshot ONCE per change-batch even when ReactFlow emits
  // multiple structural changes in a single tick (multi-block drag,
  // Backspace on a multi-selection). Otherwise a 3-block delete
  // would create 3 separate undo entries when the user's mental
  // model is "one delete action."
  //
  // Position commits snapshot AFTER `onNodesChange(changes)` (which
  // only updates ReactFlow's internal node state) but BEFORE the
  // store update below — so the snapshot captures the pre-move store
  // state. `dragging: true` events (in-flight drag frames) are
  // ignored; only the `dragging: false` commit triggers the snapshot.
  //
  // Inc 8.3 — removals (keyboard Delete/Backspace; bulk deletes are
  // already gated by handleBeforeDelete's confirm) route through the
  // shared `deleteBlocks`, which does its own snapshot + store removal
  // + the unified "Deleted … — Undo" toast. So keyboard delete now
  // gives the same undo affordance as the toolbar/menu/shell paths.
  // A single change-batch is one logical action → one snapshot, one
  // toast (multi-block Backspace = "Deleted N blocks", not N toasts).
  const handleNodesChange: OnNodesChange = useCallback(
    (changes) => {
      onNodesChange(changes);
      const positionCommits = changes.filter(
        (c) => c.type === "position" && c.position && c.dragging === false
      );
      if (positionCommits.length > 0) {
        takeSnapshot();
        for (const change of positionCommits) {
          if (change.type === "position" && change.position) {
            updateBlock(change.id, { x: change.position.x, y: change.position.y });
          }
        }
      }
      const removedIds = changes.flatMap((c) => (c.type === "remove" ? [c.id] : []));
      if (removedIds.length > 0) {
        deleteBlocks(removedIds);
      }
    },
    [onNodesChange, updateBlock, deleteBlocks, takeSnapshot]
  );

  // Inc 8.3 — open the shared confirm dialog and resolve once the user
  // chooses. Single source of truth for both bulk-delete paths.
  const requestBulkDeleteConfirm = useCallback((count: number) => {
    return new Promise<boolean>((resolve) => {
      // Defensive: if a confirm were somehow already pending (the modal
      // normally traps interaction, so this shouldn't happen), settle
      // the prior promise as a cancel rather than leaving React Flow's
      // awaited onBeforeDelete hanging forever.
      bulkDeleteResolveRef.current?.(false);
      bulkDeleteResolveRef.current = resolve;
      setBulkDeleteCount(count);
      setBulkDeleteOpen(true);
    });
  }, []);

  const settleBulkDelete = useCallback((confirmed: boolean) => {
    setBulkDeleteOpen(false);
    const resolve = bulkDeleteResolveRef.current;
    bulkDeleteResolveRef.current = null;
    resolve?.(confirmed);
  }, []);

  // Gate React Flow's native delete (keyboard Delete/Backspace). A
  // single-block delete proceeds immediately — it's cheap to undo and
  // a modal on every Backspace is friction. A bulk delete (≤2 blocks)
  // pauses for the confirm: an accidental Backspace on a multi-
  // selection (or Ctrl+A → Delete) is the costly, surprising case.
  // Returning true lets React Flow proceed (→ handleNodesChange →
  // deleteBlocks does the snapshot + removal + undo toast); returning
  // false cancels with nothing removed. Edge-only deletes pass through.
  const handleBeforeDelete = useCallback<OnBeforeDelete>(
    async ({ nodes }) => {
      // The ReactFlow instance stays mounted (just `display:none` via
      // `canvasHidden`, above) so its viewport survives a panel toggle —
      // but that also means its own document-level Delete/Backspace
      // listener keeps firing while hidden, against whatever node is
      // still `selected` from before the panel closed, regardless of
      // where the analyst's focus actually is (e.g. typing in the Moe
      // composer). This is the single choke point every deletion routes
      // through (keyboard, toolbar, or menu) — block it outright while
      // hidden. Sprint M3-C — same rationale applies side-by-side:
      // React Flow's own listener doesn't know the doc pane has focus,
      // so gate it on docHasFocus too.
      if (canvasHidden || docHasFocus) return false;
      if (nodes.length >= 2) {
        return await requestBulkDeleteConfirm(nodes.length);
      }
      return true;
    },
    [canvasHidden, docHasFocus, requestBulkDeleteConfirm]
  );

  // Multi-select toolbar trash button. Same ≤2-block confirm, then the
  // shared deleteBlocks path. (The toolbar only shows at ≤2 selected,
  // so this always confirms — but the guard keeps the contract honest.)
  const handleToolbarDelete = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      if (ids.length >= 2) {
        const confirmed = await requestBulkDeleteConfirm(ids.length);
        if (!confirmed) return;
      }
      deleteBlocks(ids);
    },
    [requestBulkDeleteConfirm, deleteBlocks]
  );

  // Handle new connections
  const handleConnect: OnConnect = useCallback(
    (connection: Connection) => {
      const edgeId = crypto.randomUUID();
      const edge: Edge = {
        id: edgeId,
        source: connection.source!,
        target: connection.target!,
        style: { stroke: "var(--color-block-border)", strokeWidth: 1.5 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: "var(--color-block-border)",
          width: 12,
          height: 12,
        },
      };
      setEdges((eds) => addEdge(edge, eds));
      addConnection({
        id: edgeId,
        fromBlockId: connection.source!,
        toBlockId: connection.target!,
      });
    },
    [setEdges, addConnection]
  );

  // Selection tracking
  const handleSelectionChange = useCallback(({ nodes: selNodes }: OnSelectionChangeParams) => {
    setSelectedNodes(selNodes);
    // C2 — the selection travels with the next Moe message (whose blocks Moe may change). K4 — someone else's
    // shared block is not Moe's to change, so it does not travel.
    const foreign = new Set(useCanvasStore.getState().foreignIds);
    useCanvasStore
      .getState()
      .setSelectedBlockIds(selNodes.filter((n) => !foreign.has(n.id)).map((n) => n.id));
  }, []);

  // Context menu on right-click node
  const handleNodeContextMenu: NodeMouseHandler = useCallback(
    (event, node) => {
      event.preventDefault();
      if (demoMode) {
        onDemoGate?.();
        return;
      }
      setContextMenu({
        x: (event as unknown as MouseEvent).clientX,
        y: (event as unknown as MouseEvent).clientY,
        nodeId: node.id,
      });
    },
    [demoMode, onDemoGate]
  );

  // Pane context menu (right-click on empty canvas)
  const handlePaneContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent) => {
      event.preventDefault();
      if (demoMode) {
        onDemoGate?.();
        return;
      }
      setPaneContextMenu({
        x: (event as MouseEvent).clientX,
        y: (event as MouseEvent).clientY,
      });
    },
    [demoMode, onDemoGate]
  );

  // Track zoom
  const handleMoveEnd = useCallback(
    (_event: unknown, viewport: { x: number; y: number; zoom: number }) => {
      setZoom(Math.round(viewport.zoom * 100));
    },
    []
  );

  // Sprint 17.8 #3 — canvas-zoom contract.
  //
  // Floating elements on the canvas split into two camps:
  //   ⬢ CHROME (viewport-anchored, does NOT scale with zoom)
  //       - Zoom controls, FloatingPalette dock, MoePrompt dock,
  //         BlockContextMenu, pane context menu, MultiSelectToolbar,
  //         empty-state picker, error / loading banners, search overlay.
  //       - Lives at React Flow Panel level OR portaled to body.
  //   ⬢ ARTIFACT (lives in canvas coords, scales with zoom)
  //       - Block nodes, edges, anything inside ReactFlow's transform
  //         layer.
  //
  // Chrome anchored to an artifact (e.g. a context menu pinned to a
  // block) is "anchored chrome" — it tracks the artifact's screen
  // position via DOM measurement (Task #1) but renders at viewport
  // scale so labels stay readable at any zoom.
  //
  // Pan/zoom contract: chrome that captured a viewport coord on
  // open (right-click menus, transient popovers) MUST dismiss when
  // the canvas viewport moves. Otherwise its anchor goes stale and
  // it floats over the wrong block. We wire this via onMoveStart
  // below — fires once at pan/zoom kickoff.
  const handleMoveStart = useCallback(() => {
    setContextMenu(null);
    setPaneContextMenu(null);
  }, []);

  // Multi-select toolbar position updates
  const handleUpdatePositions = useCallback(
    (updates: Array<{ id: string; x: number; y: number }>) => {
      setNodes((nds) =>
        nds.map((n) => {
          const upd = updates.find((u) => u.id === n.id);
          return upd ? { ...n, position: { x: upd.x, y: upd.y } } : n;
        })
      );
    },
    [setNodes]
  );

  // Sprint 34 (Layout v2): the canvas's empty-state picker only
  // renders when there's truly nothing on screen — no blocks, no
  // open doc, no docs at all. Sprint 41 — `docPanelOpen` is read at
  // the top of the component for canvas visibility logic and reused
  // here for the empty-state guard so we don't render the picker
  // while a doc is showing alongside.
  // Sprint 12.5: terminal-state gate replaces the implicit
  // "isLoaded boolean" check. The old guard fired true on success
  // OR error, which masked auth failures behind a forever-empty
  // canvas. We now distinguish:
  //   - "loading"  → skeleton
  //   - "ok"       → picker (if empty) or content
  //   - "error"    → error banner from 3.2 (sprint 12.5.3.2)
  // The picker renders only when BOTH stores reach terminal state
  // ("ok" with empty results) — fail OPEN means a fetch error
  // surfaces to the banner rather than a frozen splash.
  const storeCanvasFetchStatus = useCanvasStore((s) => s.fetchStatus);
  const storeDocFetchStatus = useDocumentStore((s) => s.fetchStatus);
  const storeDocCount = useDocumentStore((s) => s.docOrder.length);
  const canvasFetchStatus = demoMode ? "ok" : storeCanvasFetchStatus;
  const docFetchStatus = demoMode ? "ok" : storeDocFetchStatus;
  const docCount = demoMode ? 0 : storeDocCount;
  const isLoading = canvasFetchStatus === "loading" || docFetchStatus === "loading";
  const isErrored = canvasFetchStatus === "error" || docFetchStatus === "error";
  const isEmpty =
    !isLoading && !isErrored && blocks.length === 0 && !docPanelOpen && docCount === 0;
  const canFitCanvas = canFitContent(blocks.length);

  // Sprint 34 (Layout v2): hide the canvas (along with its hosted
  // FloatingPalette + Moe) via display:none ONLY in fullscreen mode.
  // Sprint 31's "doc panel open also hides canvas" mode-swap is gone —
  // split mode renders canvas + doc panel as siblings in the flex row.
  // We still use display:none (not unmount) for fullscreen toggling so
  // Moe's conversation history and ReactFlow's internal viewport state
  // survive the round-trip; the resize observers in ReactFlow go quiet
  // while hidden, no measurable cost versus unmount. The outer wrapper
  // keeps `flex-1` so canvas absorbs whatever width the doc panel
  // doesn't claim while in split mode.
  return (
    <div
      ref={canvasRootRef}
      data-testid="canvas-container"
      className={canvasHidden ? "hidden" : "flex-1 relative overflow-hidden min-w-0"}
      // Sprint M3-C (Bundle F) — click-driven "who's focused" signal for
      // the canvas+doc side-by-side layout. Capture phase so it still
      // fires even if a descendant (ReactFlow's own pane handling, a
      // block's internal click handler) calls stopPropagation. Reading
      // via getState() + a same-value guard avoids a store write (and
      // the resulting re-render of every subscriber) on every ordinary
      // click once the canvas is already the active pane.
      onPointerDownCapture={() => {
        if (useWorkspaceStore.getState().activePane !== "canvas") {
          useWorkspaceStore.getState().setActivePane("canvas");
        }
      }}
    >
      <FloatingPalette
        containerRef={canvasRootRef}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        demoMode={demoMode}
        onDemoGate={onDemoGate}
      />
      <ReactFlow
        nodes={renderedNodes}
        edges={renderedEdges}
        nodeTypes={demoMode ? demoNodeTypes : nodeTypes}
        className={
          hasLandingDemoNode && !landingDemoViewportReady
            ? "landing-demo-canvas-fitting"
            : undefined
        }
        onNodesChange={demoMode ? onNodesChange : handleNodesChange}
        onEdgesChange={(changes) => {
          if (demoMode) return;
          onEdgesChange(changes);
          for (const change of changes) {
            if (change.type === "remove") {
              removeConnection(change.id);
            }
          }
        }}
        onConnect={demoMode ? undefined : handleConnect}
        onSelectionChange={handleSelectionChange}
        onBeforeDelete={demoMode ? undefined : handleBeforeDelete}
        onNodeContextMenu={handleNodeContextMenu}
        onPaneContextMenu={handlePaneContextMenu}
        onInit={handleFlowInit}
        onMoveStart={handleMoveStart}
        onMoveEnd={handleMoveEnd}
        fitView={!isEmpty && !hasLandingDemoNode}
        // maxZoom clamps auto-fits to 100% so opening the doc panel
        // (which resizes the canvas container) never snaps the user
        // from e.g. 116% to 200%. Users can still manually zoom past
        // 100% via wheel or the + button.
        fitViewOptions={{
          padding: FIT_OPTIONS_SNAP.padding,
          minZoom: FIT_OPTIONS_SNAP.minZoom,
          maxZoom: FIT_OPTIONS_SNAP.maxZoom,
        }}
        minZoom={0.25}
        maxZoom={2}
        defaultViewport={{
          x: 0,
          y: 0,
          zoom: hasLandingDemoNode ? (effectiveMoePanelOpen ? 0.8 : 0.9) : 1,
        }}
        // Sprint 25.2 (P2-C) — wheel pans the canvas instead of
        // zooming by default. Modern infinite-canvas tools (Figma,
        // Linear, Excalidraw) use wheel-pan + Cmd/Ctrl+wheel-zoom; this
        // aligns with muscle memory and avoids the "I scrolled out of
        // my own work" trap.
        //
        // Sprint 42 — the analyst can flip into wheel-zoom mode (Miro
        // / legacy React Flow muscle memory) from the canvas pane
        // context-menu. canvasWheelMode persists in workspace-store
        // (see CANVAS_WHEEL_MODE_KEY). Pinch-to-zoom stays on in both
        // modes — it's a separate gesture, not a wheel-policy concern.
        //
        // Mode contract:
        //   - "pan"  → wheel pans;  Cmd/Ctrl+wheel zooms.
        //   - "zoom" → wheel zooms; no modifier key needed.
        panOnScroll={canvasWheelMode === "pan"}
        panOnScrollMode={PanOnScrollMode.Free}
        zoomOnScroll={canvasWheelMode === "zoom"}
        zoomOnPinch
        zoomActivationKeyCode={canvasWheelMode === "pan" ? ["Meta", "Control"] : undefined}
        snapToGrid={false}
        deleteKeyCode={["Delete", "Backspace"]}
        multiSelectionKeyCode="Shift"
        selectionMode={SelectionMode.Partial}
        onDragOver={handleDragOver}
        onDrop={demoMode ? undefined : handleFileDrop}
        nodesDraggable
        proOptions={{ hideAttribution: true }}
        connectionLineStyle={{ stroke: "var(--color-accent-amber)", strokeWidth: 1.5 }}
        defaultEdgeOptions={{
          style: { stroke: "var(--color-block-border)", strokeWidth: 1.5 },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: "var(--color-block-border)",
            width: 12,
            height: 12,
          },
        }}
      >
        {/* Wave 2.5 — bumped dot size 1px → 1.5px (50% larger, still
            discreet at the 24px gap) so the canvas surface reads as a
            canvas. Dot color contrast also bumped in globals.css. */}
        <Background
          variant={BackgroundVariant.Dots}
          gap={24}
          size={1.5}
          color="var(--color-canvas-dots)"
          style={{ backgroundColor: "var(--color-canvas-bg)" }}
        />

        {/* Sprint 12.5 — loading skeleton, fires while either store is
            still in terminal-loading state. Stable layout (no flash-
            and-disappear) replaces the previous "splash flicker" race
            where the workspace render passed through three distinct
            empty states (blank, picker, content) in ~1s. */}
        {isLoading && (
          <Panel position="top-center">
            <div
              className="text-center max-w-[640px] mt-[14vh]"
              role="status"
              aria-label="Loading workspace"
            >
              <div className="h-7 w-56 mx-auto bg-paper-sand rounded-md animate-pulse mb-3" />
              <div className="h-4 w-80 mx-auto bg-paper-sand/60 rounded-md animate-pulse mb-8" />
              <div className="flex items-stretch justify-center gap-3 flex-wrap">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="w-[112px] h-[96px] bg-paper-sand/60 rounded-lg animate-pulse"
                  />
                ))}
              </div>
            </div>
          </Panel>
        )}

        {/* Sprint 12.5b (Day 1.2) — error branch. When either store
            is in terminal "error" state, the picker is suppressed
            and we render an inline banner with Retry. Pre-12.5b this
            branch was missing entirely; an API failure left the user
            staring at an empty canvas with the floating palette and
            no signal of what went wrong. The banner re-runs the
            failing store load on click; if the underlying issue is
            still present (e.g. session expired), a second click is
            the user's signal to refresh / sign in again.
            Important fail-open property: the picker still renders
            ONLY when both stores reach terminal "ok" + counts are
            zero — error state goes here, not to the picker. */}
        {isErrored && (
          <Panel position="top-center">
            <div
              role="alert"
              className="text-center max-w-[480px] mt-[14vh] px-4 py-4 bg-semantic-error/10 border border-semantic-error/30 rounded-md"
            >
              <p className="font-display text-[18px] text-semantic-error mb-1">
                Couldn't load this workspace
              </p>
              <p className="text-[12px] text-ink-medium mb-3 leading-relaxed">
                {canvasFetchStatus === "error"
                  ? "Canvas failed to load."
                  : "Documents failed to load."}{" "}
                Click Retry — if this persists, try signing in again.
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (canvasFetchStatus === "error" && workspaceId) {
                      void useCanvasStore.getState().loadCanvas(workspaceId);
                    }
                    if (docFetchStatus === "error" && workspaceId) {
                      void useDocumentStore.getState().loadDocuments(workspaceId);
                    }
                  }}
                  className="px-3 py-1.5 text-[12px] font-medium text-paper-white bg-semantic-error hover:bg-semantic-error/90 rounded-md transition-colors duration-fast cursor-pointer"
                >
                  Retry
                </button>
              </div>
            </div>
          </Panel>
        )}

        {/* The old large empty-state picker is retired in favor of the
            dashboard front door; an empty workspace now stays a blank
            working canvas with normal chrome available. */}
        {/* Hidden upload input remains for drag/drop and context-menu
            upload flows. */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.xlsx,.pptx,.csv,.png,.jpg,.jpeg,.svg"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            for (const file of files) {
              handleFileUpload(file);
            }
            if (fileInputRef.current) fileInputRef.current.value = "";
          }}
        />

        {/* C3 — "Ask Moe" beside the selected blocks. */}
        {!demoMode && workspaceId ? (
          <CanvasAskBox workspaceId={workspaceId} selectedIds={selectedNodes.map((n) => n.id)} />
        ) : null}

        {/* Multi-select toolbar */}
        {selectedNodes.length >= 2 && (
          <Panel position="top-center">
            <MultiSelectToolbar
              selectedNodes={selectedNodes}
              onUpdatePositions={handleUpdatePositions}
              onRequestDelete={handleToolbarDelete}
            />
          </Panel>
        )}

        {/* Sprint 37 — bottom-right collapsed-by-default mini-map.
            Renders inside ReactFlow so MiniMap can read live viewport
            state via React Flow context. The 48px bottom offset on
            the Panel clears the zoom-controls pill that sits below.
            Sprint 38 — frame only; the toggle button moved into the
            zoom pill below (see CanvasMinimapToggle). */}
        <CanvasMinimapFrame open={minimapOpen} />
      </ReactFlow>

      {/* Inc 8.3 — bulk-delete confirm. Radix portals to <body>, so
          its position in the tree doesn't matter; kept here next to
          the canvas it guards. */}
      <ConfirmDeleteDialog
        open={bulkDeleteOpen}
        count={bulkDeleteCount}
        onConfirm={() => settleBulkDelete(true)}
        onCancel={() => settleBulkDelete(false)}
      />
      {demoMode && demoOverlay ? demoOverlay : null}
      {demoMode && !demoOverlay
        ? blocks.map((block) => {
            if (block.data.type !== "text") return null;
            return (
              <div
                key={block.id}
                className="pointer-events-none absolute z-[1] rounded-md border border-paper-parchment bg-paper-white/70 px-12 py-10 text-center shadow-sm backdrop-blur-[1px] [&_h1]:mx-auto [&_h1]:mb-4 [&_h1]:max-w-[620px] [&_h1]:font-display [&_h1]:text-[34px] [&_h1]:font-bold [&_h1]:leading-[1.15] [&_h1]:text-ink-dark [&_p]:mx-auto [&_p]:mb-3 [&_p]:max-w-[640px] [&_p]:text-[15px] [&_p]:leading-relaxed [&_p]:text-ink-medium [&_strong]:font-semibold [&_strong]:text-ink-dark"
                style={{
                  left: block.x,
                  top: block.y,
                  width: block.width,
                  minHeight: block.height,
                }}
                dangerouslySetInnerHTML={{ __html: block.data.content }}
              />
            );
          })
        : null}

      {/* Canvas chrome — unified bottom-right pill.
          Sprint 36A → 38.2 — Undo/Redo lived in their own floating pill
          at bottom-14, but the Sprint 37 mini-map (200×150 frame) sat
          on top of them when opened. Sprint 38.2 merges history controls
          into the same pill as the mini-map toggle + zoom controls.
          Order left → right:
            [Undo] [Redo] | [Map] [Minus] [50%] [Plus] [Rotate] [Maximize]
          History group first (it's "going back" — leftward in mental
          model + matches Word/OnlyOffice toolbar convention), then a
          thin separator, then view + zoom controls. Single pill = no
          stacking math, no mini-map collision. */}
      <div className="absolute bottom-4 right-4 flex items-center gap-0.5 bg-paper-white border border-paper-parchment rounded-md p-0.5 z-[2]">
        <CanvasHistoryControls />
        <CanvasMinimapToggle open={minimapOpen} onToggle={toggleMinimap} />
        <button
          onClick={() => zoomOut()}
          className="w-7 h-7 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast"
          aria-label="Zoom out"
          title="Zoom out"
        >
          <Minus size={14} />
        </button>
        <span className="font-mono text-[11px] text-ink-light px-2 min-w-[40px] text-center">
          {zoom}%
        </span>
        <button
          onClick={() => zoomIn()}
          className="w-7 h-7 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast"
          aria-label="Zoom in"
          title="Zoom in"
        >
          <Plus size={14} />
        </button>
        <button
          onClick={() => {
            if (canFitCanvas) fitView(FIT_OPTIONS_ANIMATED);
          }}
          disabled={!canFitCanvas}
          className="w-7 h-7 flex items-center justify-center rounded-sm text-ink-medium hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-ink-medium"
          aria-label="Fit canvas to content"
          title="Fit to content"
        >
          <Maximize2 size={14} />
        </button>
      </div>

      {/* Sprint 35A: MoePrompt no longer mounts inside canvas-area. It
          now lives in the workspace row as MoePanel (a flex sibling
          between AppSidebar and the canvas+doc column). The floating
          palette's Moe button still toggles moePanelOpen — entry-point
          unchanged. canvasRootRef stays — FloatingPalette still uses
          it for magnetic-edge snap math. */}
      <CanvasSearch open={showSearch} onClose={() => setShowSearch(false)} />

      {/* K1 — collaboration (switch on): the Shared list and the "Show:" avatars. */}
      {collab && !demoMode ? <CollabCanvasOverlay collab={collab} /> : null}

      {/* Node context menu */}
      {contextMenu && (
        <BlockContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          nodeId={contextMenu.nodeId}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Pane context menu — Sprint 42b iteration.
          Right-click on empty canvas. Items, top to bottom:
            ADD section header
            1. Add text   — text block at right-click coords
            2. Add table  — table block at right-click coords
            3. Add image  — opens image picker; spawns at right-click
                            coords on file pick
            4. Open Moe   — opens the Moe panel (no-op when already
                            open so right-click never closes it).
            5. Wheel mode — flips canvasWheelMode pan   zoom.
            6. Fit        — animated fit, disabled when empty.

          Sprint 42 had "Add text block" only + a "Save as Template"
          row. Joshua's review (2026-05-13) wanted parity with the
          FloatingPalette "Add block" button, and the
          template entry removed entirely — its consumer UI was cut
          in Sprint 17.3, so leaving the affordance was misleading.
          Block-creation logic is reused from floating-palette
          (`useCreateBlock` + `useCreateImageBlock`) with a `coords`
          override so the spawn lands at the right-click point. */}
      {paneContextMenu && (
        <>
          <div
            role="presentation"
            style={{ position: "fixed", inset: 0, zIndex: 9998 }}
            onClick={() => setPaneContextMenu(null)}
          />
          <div
            role="menu"
            aria-label="Canvas actions"
            data-testid="canvas-pane-context-menu"
            style={{
              position: "fixed",
              left: paneContextMenu.x,
              top: paneContextMenu.y,
              zIndex: 9999,
              background: "var(--color-menu-bg)",
              border: "1px solid var(--color-block-border)",
              borderRadius: 4,
              padding: 4,
              // Sprint 42 — bumped 160→200 so "Wheel: Pan ✓" / "Fit to
              // content" labels never wrap at the longer end of the
              // menu's content.
              minWidth: 200,
              boxShadow: "var(--shadow-elevation-1)",
              fontFamily: '"Inter", sans-serif',
              fontSize: 13,
            }}
          >
            {/* ADD section header — non-interactive label. Matches the
                pattern in BlockContextMenu (sections separated by a
                thin uppercase header). Keeps the 4 add rows visually
                grouped without needing a sub-menu. */}
            <div
              role="presentation"
              style={{
                padding: "4px 12px 2px",
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: 0.6,
                textTransform: "uppercase",
                color: "var(--color-ink-light)",
                userSelect: "none",
              }}
            >
              Add
            </div>

            {/* 1. Add text — reuses useCreateBlock from floating-palette
                with the right-click coords passed as the spawn override.
                createBlock handles snapshot + addBlock + focusBlock +
                slug + toast in one call so the menu stays thin. */}
            <InteractiveRow
              role="menuitem"
              data-testid="pane-menu-add-text"
              style={paneMenuItemStyle(true)}
              onClick={() => {
                const flowPos = screenToFlowPosition({
                  x: paneContextMenu.x,
                  y: paneContextMenu.y,
                });
                createBlock("text", undefined, flowPos);
                setPaneContextMenu(null);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <TypeIcon size={14} strokeWidth={1.5} className="stroke-current" />
              <span>Add text</span>
            </InteractiveRow>

            {/* 2. Add table */}
            <InteractiveRow
              role="menuitem"
              data-testid="pane-menu-add-table"
              style={paneMenuItemStyle(true)}
              onClick={() => {
                const flowPos = screenToFlowPosition({
                  x: paneContextMenu.x,
                  y: paneContextMenu.y,
                });
                createBlock("table", undefined, flowPos);
                setPaneContextMenu(null);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <TableIcon size={14} strokeWidth={1.5} className="stroke-current" />
              <span>Add table</span>
            </InteractiveRow>

            {/* 3. Add image — fires the hidden image picker. Capture
                the right-click flow-coords in a ref now (menu state is
                wiped before the picker resolves) so the eventual upload
                lands at the same point. */}
            <InteractiveRow
              role="menuitem"
              data-testid="pane-menu-add-image"
              style={paneMenuItemStyle(true)}
              onClick={() => {
                pendingImageCoordsRef.current = screenToFlowPosition({
                  x: paneContextMenu.x,
                  y: paneContextMenu.y,
                });
                setPaneContextMenu(null);
                imagePickerRef.current?.click();
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <ImagePlus size={14} strokeWidth={1.5} className="stroke-current" />
              <span>Add image</span>
            </InteractiveRow>

            <div
              role="separator"
              style={{
                height: 1,
                background: "var(--color-block-border)",
                margin: "4px 0",
              }}
            />

            {/* 5. Open Moe — calls toggleMoePanel only when the panel
                is closed so right-click → Moe is always "open Moe",
                never "close Moe". When already open, we treat the
                click as a focus request (close menu and leave panel
                state alone — focus management lives inside MoePanel). */}
            <InteractiveRow
              role="menuitem"
              data-testid="pane-menu-open-moe"
              style={paneMenuItemStyle(true)}
              onClick={() => {
                if (!useWorkspaceStore.getState().moePanelOpen) {
                  useWorkspaceStore.getState().toggleMoePanel();
                }
                setPaneContextMenu(null);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              {moePanelOpen ? "Focus Moe" : "Open Moe"}
            </InteractiveRow>

            <div
              role="separator"
              style={{
                height: 1,
                background: "var(--color-block-border)",
                margin: "4px 0",
              }}
            />

            {/* 6. Wheel-mode toggle — flips between pan-on-wheel and
                zoom-on-wheel. The active mode shows a "✓" so the user
                can read state from the label. */}
            <InteractiveRow
              role="menuitemcheckbox"
              data-testid="pane-menu-wheel-mode"
              aria-checked={canvasWheelMode === "zoom"}
              aria-label={`Wheel mode: ${canvasWheelMode}. Click to switch to ${
                canvasWheelMode === "pan" ? "zoom" : "pan"
              }`}
              style={paneMenuItemStyle(true)}
              onClick={() => {
                useWorkspaceStore.getState().toggleCanvasWheelMode();
                setPaneContextMenu(null);
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "var(--color-menu-hover)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              <span className="flex w-full items-center justify-between gap-3">
                <span>Wheel mode</span>
                <span className="flex items-center gap-1 text-[11px]">
                  <span
                    className={
                      canvasWheelMode === "pan"
                        ? "rounded-sm bg-paper-sand px-1.5 py-0.5 text-ink-dark"
                        : "rounded-sm px-1.5 py-0.5 text-ink-light"
                    }
                  >
                    Pan
                  </span>
                  <span className="text-ink-light">/</span>
                  <span
                    className={
                      canvasWheelMode === "zoom"
                        ? "rounded-sm bg-paper-sand px-1.5 py-0.5 text-ink-dark"
                        : "rounded-sm px-1.5 py-0.5 text-ink-light"
                    }
                  >
                    Zoom
                  </span>
                </span>
              </span>
            </InteractiveRow>

            <div
              role="separator"
              style={{
                height: 1,
                background: "var(--color-block-border)",
                margin: "4px 0",
              }}
            />

            {/* 7. Fit to content — reuses the Maximize2 button's
                handler exactly (fitView with FIT_OPTIONS_ANIMATED).
                Disabled when the canvas is empty — fitView can't fit
                to nothing. */}
            <InteractiveRow
              role="menuitem"
              data-testid="pane-menu-fit"
              disabled={!canFitCanvas}
              style={paneMenuItemStyle(canFitCanvas)}
              onClick={() => {
                if (canFitCanvas) {
                  fitView(FIT_OPTIONS_ANIMATED);
                  setPaneContextMenu(null);
                }
              }}
              onMouseEnter={(e) =>
                canFitCanvas && (e.currentTarget.style.background = "var(--color-menu-hover)")
              }
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            >
              Fit to content
            </InteractiveRow>
          </div>
        </>
      )}

      {/* Sprint 42b — hidden image picker for the pane-menu "Add image"
          item. Image-only (PNG/JPEG/WebP, 10MB server-enforced); doc
          uploads keep using fileInputRef above. Spawn coords are read
          from pendingImageCoordsRef (captured at click time before the
          menu closed). */}
      <input
        ref={imagePickerRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const coords = pendingImageCoordsRef.current ?? undefined;
          pendingImageCoordsRef.current = null;
          await createImageBlock({ file, coords });
          if (imagePickerRef.current) imagePickerRef.current.value = "";
        }}
      />
    </div>
  );
}

// CanvasArea is rendered inside a ReactFlowProvider that lives one
// level up in app/(app)/workspace/[id]/page.tsx. Hoisting the
// provider lets BlockPalette and other siblings share the same
// flow instance — see the comment in page.tsx for details.
export function CanvasArea({
  workspaceName = "",
  workspaceId,
  demoMode = false,
  onDemoGate,
  demoBlocks,
  demoOverlay,
  demoNodes,
  demoMoeOpen,
}: {
  workspaceName?: string;
  workspaceId?: string;
  demoMode?: boolean;
  onDemoGate?: () => void;
  demoBlocks?: CanvasBlock[];
  demoOverlay?: ReactNode;
  demoNodes?: Node[];
  demoMoeOpen?: boolean;
}) {
  return (
    <CanvasAreaInner
      workspaceName={workspaceName}
      workspaceId={workspaceId}
      demoMode={demoMode}
      onDemoGate={onDemoGate}
      demoBlocks={demoBlocks}
      demoOverlay={demoOverlay}
      demoNodes={demoNodes}
      demoMoeOpen={demoMoeOpen}
    />
  );
}

export function DemoCanvasArea({
  workspaceName,
  workspaceId,
  blocks,
  overlay,
  nodes,
  moeOpen,
  onDemoGate,
}: {
  workspaceName: string;
  workspaceId: string;
  blocks: CanvasBlock[];
  overlay?: ReactNode;
  nodes?: Node[];
  moeOpen?: boolean;
  onDemoGate?: () => void;
}) {
  const didSeedCanvasRef = useRef(false);
  if (!didSeedCanvasRef.current) {
    didSeedCanvasRef.current = true;
    useCanvasStore.setState({
      workspaceId,
      blocks,
      connections: [],
      fetchStatus: "ok",
      isDirty: false,
      isSaving: false,
      saveError: null,
      blockCount: blocks.length,
      pendingFocusBlockId: null,
    });
    useDocumentStore.setState({
      workspaceId,
      docsById: {},
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  }

  useEffect(() => {
    useCanvasStore.setState({
      workspaceId,
      blocks,
      connections: [],
      fetchStatus: "ok",
      isDirty: false,
      isSaving: false,
      saveError: null,
      blockCount: blocks.length,
      pendingFocusBlockId: null,
    });
    useDocumentStore.setState({
      workspaceId,
      docsById: {},
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  }, [blocks, workspaceId]);

  return (
    <CanvasArea
      workspaceName={workspaceName}
      workspaceId={workspaceId}
      demoMode
      onDemoGate={onDemoGate}
      demoBlocks={blocks}
      demoOverlay={overlay}
      demoNodes={nodes}
      demoMoeOpen={moeOpen}
    />
  );
}

/**
 * The analyst may be typing here: a field, or anywhere inside an editable region (a text block's editor). Checked by
 * the attribute as well as `isContentEditable`, which not every environment reports. Every canvas shortcut stands down.
 */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  return el.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}
