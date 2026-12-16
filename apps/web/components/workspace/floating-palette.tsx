"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "@simplesurface/ui";
import { ImagePlus, Plus, Type as TypeIcon, Table as TableIcon, Upload } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@simplesurface/ui";
import { useCanvasStore } from "@/lib/canvas-store";
import { useDocumentStore } from "@/lib/document-store";
import { useReactFlow } from "@xyflow/react";
import { OfficeIcon } from "@/components/icons/office-icon";
import { useCanvasHistory } from "@/lib/use-canvas-history";
import { apiUploadImage } from "@/lib/api";
import { keepUploadable, uploadErrorLine } from "@/lib/upload-errors";
import {
  createBlankPptxFile,
  createBlankXlsxFile,
  uniqueDefaultName,
} from "@/lib/blank-file-generators";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  buildDefaultCanvasBlockData,
  defaultCanvasBlockSize,
  friendlyCanvasBlockLabel,
  isCreatableCanvasBlockType,
  type CreatableCanvasBlockType,
} from "@/lib/canvas-block-defaults";
import type { CanvasBlock, BlockType, BlockData } from "@simplesurface/shared";

/**
 * Block creation surface — Sprint 39E (B5+B6) rebuild.
 *
 * History:
 *   - Sprint 12.5 (2.4) — 5-tool freefloat-with-dock surface.
 *   - Sprint 12.5b — pinned vertical pill, top-left of canvas (~24/24).
 *   - Sprint 36B Cleanup 2 — Moe trigger retired (moved to AppHeader).
 *   - Sprint 36B Cleanup 4 — Upload retired (moved to sidebar dropdown).
 *   - Sprint 37A — Image becomes the 4th canvas primitive on the rail.
 *   - Sprint 39E (B5+B6) — the always-visible vertical pill retires.
 *     The user-reported failure mode: the rail floated at the canvas
 *     left edge in dead space whenever a doc squeezed the canvas, and
 *     the connection between "click T" and "where the block landed"
 *     was non-obvious (palette pinned far-left, blocks landed at
 *     viewport center). It also persisted as visual chrome when the
 *     canvas had nothing meaningful to do (B6).
 *
 *     The replacement: an "Add block" pill at the top-right of the
 *     canvas pane that opens a dropdown menu listing the settled block
 *     types. Clicking a menu item creates the block at the React-Flow
 *     viewport center (the user's current focus area) — same model
 *     Notion's slash-command + Linear's "/" use. Hidden when the
 *     canvas is hidden (the Tailwind `hidden` ancestor cascades),
 *     so B6 falls out for free.
 *   - 19 Nov 2026 — the separate new-file / upload icons under the
 *     trigger retire into the same menu: one "Add" menu with a
 *     "Blocks" group (text, table, image) and a "Files" group (new
 *     simpledoc, DOCX, deck, spreadsheet, upload). Drag-and-drop upload
 *     stays on canvas-area.
 *
 * The image-create hook (`useCreateImageBlock`) stays exported because
 * canvas-area's drag-drop handler also calls into it for image MIME
 * types; the rebuild only swaps the visible chrome.
 */

/**
 * Sprint 37A — viewport-center coordinate calculator. Extracted from
 * the inner closure so the new image-create helper can share the
 * "where does a freshly-spawned block land?" logic with the standard
 * primitive create path. Falls back to (200, 200) if React Flow
 * hasn't mounted (which is fine — the block's centerOnCreate effect
 * pans there afterwards).
 */
function getViewportCenter(
  reactFlow: ReturnType<typeof useReactFlow>,
  width: number,
  height: number
): { x: number; y: number } {
  try {
    const pane = document.querySelector(".react-flow__pane") as HTMLElement | null;
    const rect =
      pane?.getBoundingClientRect() ??
      ({
        left: 0,
        top: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      } as DOMRect);
    const pos = reactFlow.screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    return { x: pos.x - width / 2, y: pos.y - height / 2 };
  } catch {
    return { x: 200, y: 200 };
  }
}

export function useCreateBlock() {
  const addBlock = useCanvasStore((s) => s.addBlock);
  // Sprint 17.8 #4 — request center+select on the freshly-created
  // block so it doesn't spawn off-screen when the user has panned
  // away from the viewport center.
  const focusBlock = useCanvasStore((s) => s.focusBlock);
  const { takeSnapshot } = useCanvasHistory();
  const reactFlow = useReactFlow();

  // Sprint 42b — optional `coords` override. The pane context-menu
  // wants to spawn at the right-click point (flow-coords already
  // converted via screenToFlowPosition). FloatingPalette callers
  // continue to omit it and get the viewport-center default.
  return (
    type: CreatableCanvasBlockType,
    extraData?: Record<string, unknown>,
    coords?: { x: number; y: number }
  ) => {
    if (!isCreatableCanvasBlockType(type)) return;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    const defaultSize = defaultCanvasBlockSize(type);
    const halfW = defaultSize.width / 2;
    const halfH = defaultSize.height / 2;

    // Place at viewport center (accounting for sidebar/doc panel)
    // unless the caller passed flow-coords (e.g. pane context-menu
    // right-click point).
    let x = 200;
    let y = 200;
    if (coords) {
      x = coords.x - halfW;
      y = coords.y - halfH;
    } else {
      try {
        const pane = document.querySelector(".react-flow__pane") as HTMLElement | null;
        const rect =
          pane?.getBoundingClientRect() ??
          ({
            left: 0,
            top: 0,
            width: window.innerWidth,
            height: window.innerHeight,
          } as DOMRect);
        const pos = reactFlow.screenToFlowPosition({
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        });
        x = pos.x - halfW;
        y = pos.y - halfH;
      } catch {
        // screenToFlowPosition throws if flow hasn't mounted — fine,
        // use fallback coords above.
      }
    }

    // Sprint 18.4 E5 — auto-slug new blocks so they're navigable.
    //
    // Pre-18.4 every fresh block was anonymous: text blocks had empty
    // content, tables had "Column 1 / Column 2", notes had no title.
    // The canvas became hard to scan once 5+ blocks of the same type
    // landed — analyst had to open each to figure out which was which.
    //
    // Each new block gets a count-based slug:
    //   - Text  → "Text 3" (the 3rd text block in this canvas)
    //   - Table → title preset to "Table 2"
    //   - Note  → title preset to "Note 1"
    //
    // The slug is the DEFAULT only — the user typing into the block
    // overwrites it (text content, table cell, note title-edit). It's
    // a navigation aid, not a permanent label.
    const existingCount = useCanvasStore.getState().blocks.filter((b) => b.type === type).length;
    const slug = `${friendlyCanvasBlockLabel(type)} ${existingCount + 1}`;
    const defaultData = buildDefaultCanvasBlockData(type, slug);

    const block: CanvasBlock = {
      id,
      type: type as BlockType,
      x,
      y,
      width: defaultSize.width,
      height: defaultSize.height,
      data: {
        ...defaultData,
        ...extraData,
      } as unknown as BlockData,
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
    };

    takeSnapshot();
    addBlock(block);
    focusBlock(id);

    // Sprint 25.6 (P3-C) — confirm-on-create toast. Pre-25.6 the
    // user reported the "T" button as silent-fail: the block DID
    // spawn and the canvas DID pan to it, but with no explicit
    // confirmation the analyst couldn't tell creation succeeded
    // (especially when the canvas was already populated and the
    // new block landed near existing content). The toast pins the
    // cause-effect link the same way the SSE skill spawn now does
    // (see skill-event-canvas-handlers.onSkillStarted).
    const friendlyLabel = friendlyCanvasBlockLabel(type);
    toast(`Created ${friendlyLabel} block on canvas →`);
  };
}

/**
 * Sprint 37A — `createImageBlock` helper.
 *
 * Three steps:
 *   1. POST /workspaces/:wsid/images/upload (multipart) with the
 *      raw File. Server validates MIME + size, stores in GCS,
 *      returns { imageId, gcsPath, mimeType, sizeBytes, widthPx,
 *      heightPx }.
 *   2. Spawn a canvas image block whose `data` carries the new
 *      `source: "user-upload"` discriminator + the upload response.
 *      Block dimensions clamp the natural pixel size to a sane
 *      canvas footprint (max 600 wide / 480 tall, scaled
 *      proportionally) so a 4000×3000 photo doesn't blow up the
 *      canvas viewport.
 *   3. takeSnapshot() so undo/redo see the spawn as one history
 *      entry per Sprint 36A semantics.
 *
 * Coords: caller passes flow-coords (drag-drop endpoint) or omits
 * (palette path) → falls back to viewport center.
 */
const IMAGE_BLOCK_MAX_W = 600;
const IMAGE_BLOCK_MAX_H = 480;

function clampImageDims(natW: number, natH: number): { width: number; height: number } {
  if (natW <= 0 || natH <= 0) return { width: 320, height: 240 };
  const wScale = IMAGE_BLOCK_MAX_W / natW;
  const hScale = IMAGE_BLOCK_MAX_H / natH;
  const scale = Math.min(1, wScale, hScale);
  return {
    width: Math.max(64, Math.round(natW * scale)),
    height: Math.max(64, Math.round(natH * scale)),
  };
}

export function useCreateImageBlock(workspaceId: string | undefined) {
  const addBlock = useCanvasStore((s) => s.addBlock);
  const focusBlock = useCanvasStore((s) => s.focusBlock);
  const { takeSnapshot } = useCanvasHistory();
  const reactFlow = useReactFlow();

  return async ({
    file,
    coords,
    takeSnapshot: takeSnap = true,
  }: {
    file: File;
    /** Flow-coords; omit to spawn at viewport center. */
    coords?: { x: number; y: number };
    /** Override the default snapshot-on-create. Only off in tests. */
    takeSnapshot?: boolean;
  }): Promise<void> => {
    if (!workspaceId) {
      toast("Workspace not loaded yet — try again in a moment");
      return;
    }
    // 10MB matches the API ceiling. Pre-check for a clean toast
    // rather than the server-side 400 round-trip.
    if (file.size > 10 * 1024 * 1024) {
      toast(`Image is too large (${Math.round(file.size / (1024 * 1024))}MB) — max 10MB`);
      return;
    }

    let response;
    try {
      response = await apiUploadImage(workspaceId, file);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown error";
      console.error("Image upload failed:", err);
      toast(`Couldn't upload image — ${msg}`);
      return;
    }

    const { width, height } = clampImageDims(response.widthPx, response.heightPx);
    const center = coords ?? getViewportCenter(reactFlow, width, height);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    const block: CanvasBlock = {
      id,
      type: "image",
      x: center.x,
      y: center.y,
      width,
      height,
      data: {
        type: "image",
        source: "user-upload",
        imageId: response.imageId,
        gcsPath: response.gcsPath,
        widthPx: response.widthPx,
        heightPx: response.heightPx,
        alt: file.name,
      },
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
    };

    if (takeSnap) takeSnapshot();
    addBlock(block);
    focusBlock(id);
    toast("Created Image block on canvas →");
  };
}

type PaletteItem = {
  id: CreatableCanvasBlockType | "image";
  /** Long-form tooltip used as aria-label for screen readers. */
  title: string;
  icon: React.ReactNode;
};

const paletteItems: PaletteItem[] = [
  {
    id: "text",
    title: "Text block",
    icon: <TypeIcon size={14} strokeWidth={1.5} className="stroke-current" />,
  },
  {
    id: "table",
    title: "Table block",
    icon: <TableIcon size={14} strokeWidth={1.5} className="stroke-current" />,
  },
  {
    id: "image",
    title: "Image block",
    icon: <ImagePlus size={14} strokeWidth={1.5} className="stroke-current" />,
  },
];

type FileKind = "document" | "word" | "ppt" | "excel" | "upload";

type FileItem = {
  /** Also the testid suffix: `canvas-create-{kind}`. */
  kind: FileKind;
  label: string;
  icon: React.ReactNode;
};

/**
 * The Files group of the Add menu (19 Nov 2026). These were a column of
 * separate icon buttons under the Add trigger; they now sit in the one
 * menu beside the block types. Labels are read by the Moe parity test
 * (lib/__tests__/moe-parity.test.ts), so a change here needs its row in
 * packages/shared/src/moe/parity.ts.
 */
const fileItems: FileItem[] = [
  {
    kind: "document",
    label: "New simpledoc",
    icon: <OfficeIcon kind="simpledoc" size={14} />,
  },
  {
    kind: "word",
    label: "New DOCX",
    icon: <OfficeIcon kind="word" size={14} />,
  },
  {
    kind: "ppt",
    label: "New deck",
    icon: <OfficeIcon kind="ppt" size={14} />,
  },
  {
    kind: "excel",
    label: "New spreadsheet",
    icon: <OfficeIcon kind="excel" size={14} />,
  },
  {
    kind: "upload",
    label: "Upload files…",
    icon: <Upload size={14} strokeWidth={1.5} className="stroke-current" />,
  },
];

/**
 * Sprint 39E (B5+B6) — block-creation popover.
 *
 * Renamed from `FloatingPalette` in everything but its export shape:
 * the visible affordance is now a single "Add block" pill in the
 * top-right of the canvas chrome layer. The underlying create
 * machinery (useCreateBlock + useCreateImageBlock) is unchanged.
 *
 * Pre-39E `FloatingPalette` was an always-visible vertical 4-button
 * pill at the canvas top-left. Two flaws closed in this sprint:
 *   - B5: the rail's left-edge anchor + viewport-center spawn meant
 *     the user clicked Text in the corner and watched a block appear
 *     somewhere else. The connection wasn't obvious.
 *   - B6: when canvas was squeezed by an open doc, the rail floated
 *     in dead space (the user-reported "two surfaces fighting"
 *     screenshot from the bug inventory).
 *
 * The new "Add block" button:
 *   - Anchors top-right of the canvas pane (chrome territory; matches
 *     the zoom-controls register in the bottom-right).
 *   - Opens a DropdownMenu with the settled primitives.
 *   - Spawns at React-Flow viewport center (kept from the legacy
 *     useCreateBlock helper) — same as pre-39E behavior, but now the
 *     button-and-spawn-area share the same screen quadrant so the
 *     visual link is preserved.
 *   - Hides automatically when the canvas is hidden (a doc tab is
 *     active or fullscreen is on) because canvas-area's outer
 *     `display:none` wraps this surface (B6 mooted).
 *
 * The function is still named `FloatingPalette` to keep the
 * canvas-area mount site stable and avoid touching every test that
 * imports the symbol; the on-disk filename also stays for the same
 * reason. Internally the visual register is the dropdown described
 * above.
 */
export function FloatingPalette({
  workspaceId,
  workspaceName: _workspaceName,
  demoMode = false,
  onDemoGate,
}: {
  /**
   * Pre-39E: ref to canvas-area's outer div for magnetic-edge math
   * on the legacy free-float palette. Sprint 39E retires the
   * free-float chrome entirely so the ref is unused; we keep it on
   * the prop list so the canvas-area mount site doesn't need
   * editing this sprint.
   */
  containerRef?: React.RefObject<HTMLElement | null>;
  /**
   * The Image picker's upload route is workspace-scoped, so the
   * popover needs the active workspace id. workspaceName is
   * untouched for symmetry with the legacy mount site (kept
   * unused).
   */
  workspaceId?: string;
  workspaceName?: string;
  demoMode?: boolean;
  onDemoGate?: () => void;
}) {
  const createBlock = useCreateBlock();
  const createImageBlock = useCreateImageBlock(workspaceId);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const documentUploadInputRef = useRef<HTMLInputElement>(null);
  const setDocPanelOpen = useWorkspaceStore((s) => s.setDocPanelOpen);
  // Open state lifted so the menu closes when an item is chosen
  // (DropdownMenu's controlled mode). Without this the menu stayed
  // open while the create handler ran, giving a brief flash where
  // the user could click a second item before the spawn completed.
  const [open, setOpen] = useState(false);
  const [docBusy, setDocBusy] = useState<FileKind | null>(null);

  function handleSelect(id: CreatableCanvasBlockType | "image") {
    if (demoMode) {
      onDemoGate?.();
      return;
    }
    setOpen(false);
    if (id === "image") {
      // Open the hidden picker. The change handler (below) does the
      // upload + block-spawn round trip.
      imageInputRef.current?.click();
      return;
    }
    createBlock(id);
  }

  function handleFileSelect(kind: FileKind) {
    if (demoMode) {
      onDemoGate?.();
      return;
    }
    setOpen(false);
    if (kind === "upload") {
      if (docBusy) return;
      documentUploadInputRef.current?.click();
      return;
    }
    void handleCreateDocument(kind);
  }

  async function handleCreateDocument(kind: "document" | "word" | "ppt" | "excel") {
    if (demoMode) {
      onDemoGate?.();
      return;
    }
    if (docBusy) return;
    if (!workspaceId) {
      toast("Workspace not loaded yet — try again in a moment");
      return;
    }
    setDocBusy(kind);
    try {
      if (kind === "document") {
        const newId = await useDocumentStore.getState().createSimpleDoc("Untitled");
        if (newId) setDocPanelOpen(true);
        return;
      }
      if (kind === "word") {
        const newId = await useDocumentStore.getState().createDocument("Untitled");
        if (newId) setDocPanelOpen(true);
        return;
      }

      const state = useDocumentStore.getState();
      const existingNames = state.docOrder
        .map((id) => state.docsById[id]?.title)
        .filter((title): title is string => Boolean(title));
      const file =
        kind === "ppt"
          ? await createBlankPptxFile(
              uniqueDefaultName(existingNames, "Untitled Presentation", ".pptx")
            )
          : await createBlankXlsxFile(
              uniqueDefaultName(existingNames, "Untitled Spreadsheet", ".xlsx")
            );
      const newId = await useDocumentStore.getState().uploadFile(file);
      if (newId) setDocPanelOpen(true);
      toast(`Created ${file.name}`);
    } catch (err) {
      toast(`Couldn't create document — ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setDocBusy(null);
    }
  }

  async function handleDocumentUpload(event: ChangeEvent<HTMLInputElement>) {
    if (demoMode) {
      onDemoGate?.();
      event.target.value = "";
      return;
    }
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;
    if (docBusy) {
      event.target.value = "";
      return;
    }
    if (!workspaceId) {
      toast("Workspace not loaded yet — try again in a moment");
      event.target.value = "";
      return;
    }
    if (files.length > 5) {
      toast("You can upload up to 5 files at a time");
      event.target.value = "";
      return;
    }

    // A file over 30 MB is named and left out; the rest go on.
    const fit = keepUploadable(files, toast);
    if (fit.length === 0) {
      event.target.value = "";
      return;
    }

    setDocBusy("upload");
    try {
      let uploaded = 0;
      let landed: File | null = null;
      for (const file of fit) {
        try {
          const newId = await useDocumentStore.getState().uploadFile(file);
          if (newId) {
            uploaded += 1;
            landed = file;
          }
        } catch (err) {
          toast(uploadErrorLine(err, file));
        }
      }
      if (uploaded > 0) {
        setDocPanelOpen(true);
        toast(uploaded === 1 ? `Uploaded ${landed!.name}` : `Uploaded ${uploaded} files`);
      }
    } finally {
      setDocBusy(null);
      event.target.value = "";
    }
  }

  return (
    // Top-right anchor on the canvas chrome layer. z-index 40
    // matches the legacy palette so it sits above the doc panel
    // (which is hidden by the tab pair anyway) and below modal
    // overlays. We keep the toolbar role + aria-label so existing
    // accessibility tests still locate the surface.
    <div
      role="toolbar"
      aria-label="Canvas palette"
      className="absolute top-4 right-4 select-none"
      style={{ zIndex: 40 }}
    >
      <DropdownMenu open={demoMode ? false : open} onOpenChange={demoMode ? undefined : setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="canvas-add-block-trigger"
            aria-label="Add"
            title="Add a block or a file"
            onClick={demoMode ? onDemoGate : undefined}
            className="flex h-8 items-center gap-1.5 rounded-md border border-paper-parchment bg-paper-white px-3 text-[12px] font-medium text-ink-medium shadow-elevation-1 hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast cursor-pointer"
          >
            <Plus size={14} strokeWidth={2} />
            <span>Add</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[200px]">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Blocks</DropdownMenuLabel>
            {paletteItems.map((item) => (
              <DropdownMenuItem
                key={item.id}
                data-testid={`canvas-add-block-${item.id}`}
                aria-label={item.title}
                onSelect={(e) => {
                  e.preventDefault();
                  handleSelect(item.id);
                }}
                className="flex items-center gap-2 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="flex h-5 w-5 items-center justify-center text-ink-medium"
                >
                  {item.icon}
                </span>
                <span className="flex-1 text-ink-dark">{item.title}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Files</DropdownMenuLabel>
            {fileItems.map((item) => (
              <DropdownMenuItem
                key={item.kind}
                data-testid={`canvas-create-${item.kind}`}
                aria-label={item.label}
                disabled={docBusy !== null}
                onSelect={(e) => {
                  e.preventDefault();
                  handleFileSelect(item.kind);
                }}
                className="flex items-center gap-2 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className="flex h-5 w-5 items-center justify-center text-ink-medium"
                >
                  {docBusy === item.kind ? (
                    <span className="h-3 w-3 rounded-full border border-ink-light border-t-transparent animate-spin" />
                  ) : (
                    item.icon
                  )}
                </span>
                <span className="flex-1 text-ink-dark">{item.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Hidden file input the Image item triggers. PNG/JPEG/WebP,
          single file, 10MB max (server enforces). aria-hidden +
          tabIndex=-1 keep it off keyboard tab order; the menu item
          carries the user-facing aria-label. */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          await createImageBlock({ file });
          if (imageInputRef.current) imageInputRef.current.value = "";
        }}
      />
      <input
        ref={documentUploadInputRef}
        type="file"
        accept=".pdf,.docx,.xlsx,.pptx,.csv,.png,.jpg,.jpeg,.svg,.webp,.gif"
        multiple
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(event) => void handleDocumentUpload(event)}
      />
    </div>
  );
}
