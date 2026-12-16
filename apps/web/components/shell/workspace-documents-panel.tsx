"use client";

/**
 * Sprint 12.5h â€” unified Documents panel.
 *
 * Pre-12.5h this component merged two parallel data sources
 * (`documents` table + `files` table) into one list with a
 * `kind === "doc" | "file"` discriminator and per-kind rename /
 * delete / open code paths. After the unification migration
 * (0017) every artifact is a `documents` row, distinguished by a
 * `format` field â€” there's one render path, one rename handler,
 * one delete handler, one open handler.
 *
 *   docx    â†’ DOCX icon, OnlyOffice editor on click
 *   pptx    â†’ PPT icon, OnlyOffice editor on click
 *   xlsx    â†’ XLSX icon, OnlyOffice editor on click
 *   pdf     â†’ PDF icon, PdfViewer on click
 *   image   â†’ image icon, panel preview on click
 *   other   â†’ generic file icon, no inline viewer
 *
 * Every row supports rename (double-click or kebab â†’ Rename) and
 * soft-delete (kebab â†’ Delete) regardless of format. The brief's
 * per-variant playthrough exercises this surface across all six
 * formats â€” single render path means a one-format pass generalizes.
 */

import { LockMarker } from "@/components/collab/markers";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import {
  ChevronDown,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  GripVertical,
  Image,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Upload,
  FolderInput,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button, cn, toast } from "@simplesurface/ui";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { isPlainFileDoc } from "@/lib/plain-file";
import { useDismissableMenu } from "@/lib/use-dismissable-menu";
import { apiFetch, apiUploadFile, type DocumentApiShape } from "@/lib/api";
import { UploadError, keepUploadable } from "@/lib/upload-errors";
import {
  createBlankPptxFile,
  createBlankXlsxFile,
  defaultDocumentName,
  uniqueDefaultName,
} from "@/lib/blank-file-generators";
import { OfficeIcon } from "@/components/icons/office-icon";
import { SourcesGroup } from "@/components/shell/sources-group";
import { ShareDialog } from "@/components/reader/share-dialog";
import { MoveDocumentDialog } from "@/components/shell/move-document-dialog";
import { SimplesheetMarker } from "@/components/simplesheets/simplesheet-marker";
import { MOVE_DOCUMENT_COPY } from "@/lib/home/home-copy";
import {
  saveSimpledoc,
  SIMPLEDOC_EXPORT_FAILED,
  SIMPLEDOC_EXPORTS,
  type SimpledocExport,
} from "@/lib/api-simpledoc-download";
import {
  DOCUMENT_MOVED_EVENT,
  type DocumentMovedEventDetail,
  type MovedDocument,
} from "@/lib/move-document";
import { DECK_EXPORTS, DECK_EXPORT_FAILED, saveDeckFile } from "@/lib/api-simpleslides";
import { fileKind, type DocumentFormat } from "@simplesurface/shared";

interface WorkspaceDocumentsPanelProps {
  workspaceId: string;
  isActiveWorkspace: boolean;
}

// The drag type and the moved-document event now live in lib/ (the drop zones and "Move to…" share them).
export { DOCUMENT_MOVED_EVENT };
export type { DocumentMovedEventDetail };

/**
 * Sprint 12.5h â€” every list row is a documents-table summary,
 * regardless of format. The pre-12.5h `kind === "doc" | "file"`
 * union retired with the unification.
 */
interface ListItem {
  id: string;
  title: string;
  format: DocumentFormat;
  mimeType: string;
  /** An xlsx Moe built as a simplesheet: a quiet mark beside its name. */
  simplesheet?: boolean;
}

/**
 * Pick the right OfficeIcon variant (or a generic lucide fallback)
 * based on a format value. Centralized so the recovery panel and
 * dashboard cards read the same identity.
 */
function iconForFormat(format: DocumentFormat, title = "", mimeType = "") {
  switch (format) {
    case "docx":
      return <OfficeIcon kind="word" size={14} />;
    case "pptx":
      return <OfficeIcon kind="ppt" size={14} />;
    case "xlsx":
      return <OfficeIcon kind="excel" size={14} />;
    case "pdf":
      return <OfficeIcon kind="pdf" size={14} />;
    case "simpledoc":
      return <OfficeIcon kind="simpledoc" size={14} />;
    case "simpleslides":
      return <OfficeIcon kind="simpleslides" size={14} />;
    case "image":
      return <Image size={12} className="text-ink-medium flex-shrink-0" />;
    default: {
      // "other" uploads (CSV, TSV, JSON, text, markdown…): a data file gets a sheet icon, text a page icon.
      const kind = fileKind(format, mimeType, title);
      if (kind === "data")
        return <FileSpreadsheet size={13} className="text-ink-medium flex-shrink-0" />;
      if (kind === "text") return <FileText size={13} className="text-ink-medium flex-shrink-0" />;
      return <FileIcon size={13} className="text-ink-medium flex-shrink-0" />;
    }
  }
}

export function WorkspaceDocumentsPanel({
  workspaceId,
  isActiveWorkspace,
}: WorkspaceDocumentsPanelProps) {
  const router = useRouter();
  const pathname = usePathname();
  const setDocPanelOpen = useWorkspaceStore((s) => s.setDocPanelOpen);
  // Sprint 13 (C1): closePanelFile / openFileInPanel / panelFile
  // retired. Sidebar highlight + click-to-open both derive from
  // useDocumentStore.activeDocumentId now. The pre-13 `panelFile
  // wins over activeDocumentId` priority chain collapses because
  // there's only one source of truth.

  const storeWorkspaceId = useDocumentStore((s) => s.workspaceId);
  const storeDocsById = useDocumentStore((s) => s.docsById);
  const storeDocOrder = useDocumentStore((s) => s.docOrder);
  const storeActiveId = useDocumentStore((s) => s.activeDocumentId);

  const [lazyDocs, setLazyDocs] = useState<DocumentApiShape[] | null>(null);
  const [busy, setBusy] = useState<"upload" | "create" | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [menuForId, setMenuForId] = useState<string | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  // Reader-polish brief §1.3 — Share stays a kebab item (not a bare
  // row icon): it publishes a document to a public URL, and the
  // previous brief fixed a defect where publishing happened too
  // easily. A one-click always-visible button re-creates that risk.
  const [shareDialogForId, setShareDialogForId] = useState<string | null>(null);
  // Home v3 round 2 — "Move to…" (replaces dragging a document onto another workspace in the old sidebar list).
  const [moving, setMoving] = useState<MovedDocument | null>(null);
  /** The row whose ⋯ opened Move to…, focused again when it closes (review N-5). */
  const movedFromIdRef = useRef<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  // Sprint 12.5e: refs feeding `useDismissableMenu`. Two independent
  // menus live in this component:
  //   - the "+" create dropdown (anchored to the header "+" button)
  //   - the per-row kebab menu (anchored to the active row's kebab)
  const createMenuRef = useRef<HTMLDivElement>(null);
  const createTriggerRef = useRef<HTMLButtonElement>(null);
  const kebabMenuRef = useRef<HTMLDivElement>(null);
  const kebabTriggerRef = useRef<HTMLButtonElement>(null);
  // Sprint 14 (C2-RE) â€” dblclick rename retired entirely.
  //
  // 12.5e originally added "double-click a row â†’ enter rename" as a
  // power-user discoverability affordance. It compounded: a user
  // double-clicking a new row to "open it faster" entered rename
  // WHILE the panel was mounting the editor.
  //
  // Sprint 14 first attempt tracked pre-gesture active state in a
  // ref and only entered rename if the row was active before the
  // gesture started. That guard fails because createDocument auto-
  // activates the new row inside its store update (see
  // `apps/web/lib/document-store.ts` createDocument: the same
  // `set()` that adds the row to docsById sets activeDocumentId =
  // state.id). When the user dblclicks a freshly-created row, the
  // FIRST mousedown's `storeActiveId` closure is already item.id,
  // so the ref captures item.id. There is no "fresh row that
  // isn't active yet" state under the current store model.
  //
  // CTPO close-out call: drop the affordance. Rename via kebab â†’
  // Rename remains (one extra click; more discoverable; no race
  // with editor mount). Pre-12.5h convention restored.

  const usingStore = isActiveWorkspace && storeWorkspaceId === workspaceId;

  // Documents source: live store for the active workspace, lazy
  // fetch for sibling workspaces in the tree.
  const docs: DocumentApiShape[] = usingStore
    ? storeDocOrder
        .map((id) => storeDocsById[id])
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
        .map(
          (d): DocumentApiShape => ({
            id: d.id,
            workspaceId: d.workspaceId,
            title: d.title,
            format: d.format,
            mimeType: d.mimeType,
            sizeBytes: d.sizeBytes,
            storagePath: d.storagePath,
            fileId: d.fileId,
            position: d.position,
            version: d.version,
            createdAt: d.createdAt,
            updatedAt: d.updatedAt,
            ...(d.simplesheet ? { simplesheet: true } : {}),
          })
        )
    : (lazyDocs ?? []);

  useEffect(() => {
    const handleDocumentMoved = (event: Event) => {
      const detail = (event as CustomEvent<DocumentMovedEventDetail>).detail;
      if (!detail || usingStore) return;

      if (detail.sourceWorkspaceId === workspaceId) {
        setLazyDocs((prev) => (prev ?? []).filter((doc) => doc.id !== detail.documentId));
      }
      if (detail.targetWorkspaceId === workspaceId) {
        setLazyDocs((prev) => {
          const withoutMoved = (prev ?? []).filter((doc) => doc.id !== detail.document.id);
          return [...withoutMoved, detail.document];
        });
      }
    };

    window.addEventListener(DOCUMENT_MOVED_EVENT, handleDocumentMoved);
    return () => window.removeEventListener(DOCUMENT_MOVED_EVENT, handleDocumentMoved);
  }, [usingStore, workspaceId]);

  useEffect(() => {
    if (usingStore) return;
    let cancelled = false;
    apiFetch<DocumentApiShape[]>(`/workspaces/${workspaceId}/documents`)
      .then((data) => {
        if (!cancelled) setLazyDocs(data);
      })
      .catch(() => {
        if (!cancelled) setLazyDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [usingStore, workspaceId]);

  useEffect(() => {
    if (renamingId) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renamingId]);

  // Sprint 12.5e: outside-click + Escape dismissal via the shared
  // hook. See use-dismissable-menu.ts for the synthetic-vs-native
  // event ordering rationale.
  useDismissableMenu({
    open: createMenuOpen,
    onDismiss: () => setCreateMenuOpen(false),
    contentRef: createMenuRef,
    triggerRef: createTriggerRef,
  });
  useDismissableMenu({
    open: menuForId !== null,
    onDismiss: () => setMenuForId(null),
    contentRef: kebabMenuRef,
    triggerRef: kebabTriggerRef,
  });

  const items: ListItem[] = useMemo(
    () =>
      docs.map((d) => ({
        id: d.id,
        title: d.title || "Untitled",
        format: d.format,
        mimeType: d.mimeType,
        ...(d.simplesheet ? { simplesheet: true } : {}),
      })),
    [docs]
  );

  const isViewingThisWorkspace = pathname === `/workspace/${workspaceId}`;

  /* â”€â”€ Create handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

  const handleNewWord = async () => {
    setCreateMenuOpen(false);
    if (busy) return;
    setBusy("create");
    // S4 (D19) — numbered like the blank Office files below, so a
    // sidebar of new documents is not several rows of "Untitled".
    const name = defaultDocumentName(
      items.map((d) => d.title),
      "docx"
    );
    try {
      if (usingStore) {
        const newId = await useDocumentStore.getState().createDocument(name);
        if (newId) {
          // Sprint 13 (C1): createDocument calls switchTo(newId)
          // inside the store, which sets activeDocumentId. The
          // doc panel reads format from the active doc and routes
          // to the right viewer (docx â†’ OnlyOffice). Sprint 13
          // A1's destroy-and-remount fix in OnlyOfficeEditor
          // ensures the iframe rebinds to the new doc cleanly.
          // No need to clear panelFile â€” it doesn't exist anymore.
          setDocPanelOpen(true);
        }
      } else {
        const created = await apiFetch<DocumentApiShape>(`/workspaces/${workspaceId}/documents`, {
          method: "POST",
          body: JSON.stringify({ title: name }),
        });
        setLazyDocs((prev) => [...(prev ?? []), created]);
        router.push(`/workspace/${workspaceId}`);
        setDocPanelOpen(true);
      }
    } catch (err) {
      toast(`Couldn't create document â€” ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setBusy(null);
    }
  };

  const handleNewSimpleDoc = async () => {
    setCreateMenuOpen(false);
    if (busy) return;
    setBusy("create");
    // S4 (D19) — see handleNewWord.
    const name = defaultDocumentName(
      items.map((d) => d.title),
      "simpledoc"
    );
    try {
      if (usingStore) {
        const newId = await useDocumentStore.getState().createSimpleDoc(name);
        if (newId) setDocPanelOpen(true);
      } else {
        const created = await apiFetch<DocumentApiShape>(`/workspaces/${workspaceId}/documents`, {
          method: "POST",
          body: JSON.stringify({ title: name, format: "simpledoc" }),
        });
        setLazyDocs((prev) => [...(prev ?? []), created]);
        router.push(`/workspace/${workspaceId}`);
        setDocPanelOpen(true);
      }
    } catch (err) {
      toast(`Couldn't create document — ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setBusy(null);
    }
  };

  const handleNewBlankFile = async (kind: "pptx" | "xlsx") => {
    setCreateMenuOpen(false);
    setBusy("create");
    try {
      const existingNames = items.map((d) => d.title);
      const file =
        kind === "pptx"
          ? await createBlankPptxFile(
              uniqueDefaultName(existingNames, "Untitled Presentation", ".pptx")
            )
          : await createBlankXlsxFile(
              uniqueDefaultName(existingNames, "Untitled Spreadsheet", ".xlsx")
            );
      if (usingStore) {
        // Sprint 13 (C1): uploadFile sets activeDocumentId
        // internally; the panel mounts the right viewer.
        const newId = await useDocumentStore.getState().uploadFile(file);
        if (newId) {
          setDocPanelOpen(true);
        }
      } else {
        const created = await apiUploadFile(workspaceId, file);
        setLazyDocs((prev) => [...(prev ?? []), created]);
        // Sibling-workspace branch can't drive activeDocumentId
        // on the active workspace's document store; we just refresh
        // the lazy list and surface a router push so the user
        // navigates to the workspace where the doc lives.
        router.push(`/workspace/${workspaceId}`);
      }
      toast(`Created ${file.name}`);
    } catch (err) {
      toast(`Couldn't create file â€” ${err instanceof Error ? err.message : "unknown"}`);
    } finally {
      setBusy(null);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setCreateMenuOpen(false);
    const picked = Array.from(e.target.files ?? []);
    if (picked.length === 0) return;
    // A file over 30 MB is named and left out; the rest go on.
    const files = keepUploadable(picked, toast);
    if (files.length === 0) {
      e.target.value = "";
      return;
    }
    setBusy("upload");
    let uploaded = 0;
    let failed = 0;
    const createdDocs: DocumentApiShape[] = [];
    try {
      for (const file of files) {
        try {
          if (usingStore) {
            const id = await useDocumentStore.getState().uploadFile(file);
            if (id) uploaded++;
            else failed++;
          } else {
            const created = await apiUploadFile(workspaceId, file);
            createdDocs.push(created);
            uploaded++;
          }
        } catch (err) {
          failed++;
          console.error(`Upload failed for ${file.name}:`, err);
          if (err instanceof UploadError) toast(err.message);
        }
      }
      if (!usingStore && createdDocs.length > 0) {
        setLazyDocs((prev) => [...(prev ?? []), ...createdDocs]);
      }
      if (failed === 0) {
        toast(uploaded === 1 ? `Uploaded ${files[0]!.name}` : `Uploaded ${uploaded} files`);
      } else if (uploaded > 0) {
        toast(`Uploaded ${uploaded} of ${files.length} files; ${failed} failed`);
      } else {
        toast("Upload failed");
      }
    } finally {
      setBusy(null);
      e.target.value = "";
    }
  };

  /* â”€â”€ Click / rename / delete handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

  /**
   * Sprint 13 (C1) â€” single click handler, single source of truth.
   *
   * Pre-13 had two paths: docx â†’ doc-store switchTo; non-docx â†’
   * workspace-store openFileInPanel. Post-13 every artifact goes
   * through `switchTo(item.id)` regardless of format. The doc
   * panel reads format from the active doc's docState and routes
   * to the right viewer (PdfViewer / PptxViewer / XlsxViewer /
   * OnlyOfficeEditor / preview-only state). One handler, one
   * highlight predicate, one mount path.
   *
   * Sprint 12.6 (D2.1) reopen-on-re-click affordance preserved:
   * if the user clicks an already-active row whose panel is
   * closed, we force the panel open. Re-clicks with the panel
   * already open stay no-ops so a typing user doesn't get yanked.
   */
  const handleClick = (item: ListItem) => {
    const isAlreadyActive = storeActiveId === item.id;
    const panelOpen = useWorkspaceStore.getState().docPanelOpen;
    if (isAlreadyActive) {
      if (!panelOpen) setDocPanelOpen(true);
      return;
    }
    if (usingStore) {
      // Sprint 31 (A.7) â€” tabbable formats (docx / pptx / xlsx / pdf)
      // route through workspace-store.openTab so clicks from the
      // sidebar register in the doc-tabs strip. openTab handles
      // switchTo + setDocPanelOpen internally, plus quota / LRU /
      // live-promotion bookkeeping. Image / other stay on the
      // legacy switchTo path â€” openTab is a no-op for those (per
      // A.1's contract) and the inline-preview path lives elsewhere.
      const isTabbable =
        item.format === "docx" ||
        item.format === "pptx" ||
        item.format === "xlsx" ||
        item.format === "pdf" ||
        item.format === "simpledoc" ||
        item.format === "simpleslides" ||
        // CSV / TSV / JSON / text / markdown open in the read-only viewer.
        isPlainFileDoc(item);
      if (isTabbable) {
        useWorkspaceStore.getState().openTab(item.id, item.format);
      } else {
        useDocumentStore.getState().switchTo(item.id);
        setDocPanelOpen(true);
      }
    } else {
      // Sibling workspace (not the one loaded in the document store).
      // Carry the clicked doc id so the destination workspace opens THAT
      // document instead of its default first doc. Pre-fix the id was
      // dropped here â€” `router.push('/workspace/<id>')` only â€” so the
      // user landed on the workspace's default (first-editable) Word doc,
      // never the doc they clicked. The workspace page's mount layout
      // effect consumes `?doc` (app/(app)/workspace/[id]/page.tsx).
      router.push(`/workspace/${workspaceId}?doc=${item.id}`);
      setDocPanelOpen(true);
    }
  };

  const handleRename = async (item: ListItem) => {
    const title = renameValue.trim();
    if (!title) {
      setRenamingId(null);
      return;
    }
    // Sprint 12.5h: a single PATCH /documents/:id rename path
    // covers every format. The server preserves the original
    // extension on artifacts that have one (uploaded files); blank
    // docs without an extension take the new title verbatim.
    try {
      if (usingStore) {
        await useDocumentStore.getState().renameDocument(item.id, title);
      } else {
        const original = lazyDocs?.find((d) => d.id === item.id);
        if (!original) return;
        const updated = await apiFetch<DocumentApiShape>(`/documents/${item.id}`, {
          method: "PATCH",
          body: JSON.stringify({ title }),
        });
        setLazyDocs((prev) => (prev ?? []).map((d) => (d.id === item.id ? updated : d)));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown error";
      toast(`Couldn't rename â€” ${msg}`);
    }
    setRenamingId(null);
  };

  const handleDelete = async (item: ListItem) => {
    setMenuForId(null);
    try {
      if (usingStore) {
        await useDocumentStore.getState().deleteDocument(item.id);
        // Cascade the delete into the open-tabs strip. openTabs lives in
        // the workspace store (separate from the document store), so
        // deleteDocument alone leaves an orphaned tab that renders as
        // "Untitled" (its docsById row is gone) â€” the limbo state. Close
        // it here, only after the delete succeeds, so a failed delete
        // doesn't strand the UI. Cross-store call can't live in
        // deleteDocument itself (workspace-store already imports the
        // document store, so the reverse import would be circular).
        useWorkspaceStore.getState().closeTab(item.id);
      } else {
        await apiFetch(`/documents/${item.id}`, { method: "DELETE" });
        setLazyDocs((prev) => (prev ?? []).filter((d) => d.id !== item.id));
      }
      // Sprint 13 (C1): with panelFile retired, the doc-store's
      // own deleteDocument action handles activeDocumentId
      // bookkeeping (it advances to the next live doc when the
      // active one is removed). The pre-13 panelFile-clearing
      // ghost-viewer fix is now obsolete because the panel reads
      // activeDocumentId straight from the store.
      toast(`Deleted "${item.title}"`);
    } catch (err) {
      toast(`Couldn't delete â€” ${err instanceof Error ? err.message : "unknown"}`);
    }
  };

  /* â”€â”€ Render â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

  // PR C (doc-reader-preview) â€” "Preview" opens the lightweight
  // in-app reader in a new tab instead of the OnlyOffice/PdfViewer
  // mount this row's click already opens. Offered for docx/pptx/pdf
  // only: xlsx has no rendition (download/edit-only, locked product
  // decision) and image/other have no reader at all. Does not touch
  // handleClick / the default-open behavior below.
  const PREVIEWABLE_FORMATS = new Set<DocumentFormat>(["docx", "pptx", "pdf"]);
  const handlePreview = (item: ListItem) => {
    setMenuForId(null);
    window.open(`/preview/${item.id}`, "_blank", "noopener,noreferrer");
  };

  // Reader-polish brief §1.3 — same set POST /documents/:id/share
  // actually accepts (routes/documents/shares.ts's SHAREABLE_FORMATS):
  // docx/pptx/pdf get a rendition, xlsx is download-only-but-shareable,
  // a simpledoc and a simpleslides deck are shared live as read-only pages.
  // image/other have no route support, so the menu item is withheld
  // rather than offering a click that reliably 400s.
  const SHAREABLE_FORMATS = new Set<DocumentFormat>([
    "docx",
    "pptx",
    "pdf",
    "xlsx",
    "simpledoc",
    "simpleslides",
  ]);
  const handleShare = (item: ListItem) => {
    setMenuForId(null);
    setShareDialogForId(item.id);
  };

  // A simpledoc's Download: PDF or DOCX, made by the server on request and saved under its title (walk 23 Nov: a
  // simpledoc could not leave the workspace). A deck's: PDF or PPTX (24 Nov: its ⋯ menu here, no longer the deck's
  // top bar, which keeps Present and Open as PPTX).
  const handleDownload = async (item: ListItem, format: SimpledocExport) => {
    setMenuForId(null);
    const f = SIMPLEDOC_EXPORTS.find((x) => x.id === format)!;
    toast(f.making);
    try {
      await saveSimpledoc(item.id, item.title, format);
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : SIMPLEDOC_EXPORT_FAILED[format]);
    }
  };
  const handleDeckDownload = async (
    item: ListItem,
    format: (typeof DECK_EXPORTS)[number]["id"]
  ) => {
    setMenuForId(null);
    const f = DECK_EXPORTS.find((x) => x.id === format)!;
    toast(f.making);
    try {
      await saveDeckFile(item.id, item.title, format);
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : DECK_EXPORT_FAILED[format]);
    }
  };

  const handleMove = (item: ListItem) => {
    setMenuForId(null);
    movedFromIdRef.current = item.id;
    setMoving({ documentId: item.id, sourceWorkspaceId: workspaceId, title: item.title });
  };

  const handleDuplicate = async (item: ListItem) => {
    setMenuForId(null);
    try {
      if (usingStore) {
        const newId = await useDocumentStore.getState().duplicateDocument(item.id);
        if (newId) setDocPanelOpen(true);
      } else {
        const duplicated = await apiFetch<DocumentApiShape>(`/documents/${item.id}/duplicate`, {
          method: "POST",
        });
        setLazyDocs((prev) => [...(prev ?? []), duplicated]);
        router.push(`/workspace/${workspaceId}?doc=${duplicated.id}`);
        setDocPanelOpen(true);
      }
      toast(`Duplicated "${item.title}"`);
    } catch (err) {
      toast(`Couldn't duplicate — ${err instanceof Error ? err.message : "unknown"}`);
    }
  };
  const isLoading = !usingStore && lazyDocs === null;
  // Sprint 37 â€” the [+] add-document row stays at the TOP when the
  // doc list is empty (so the affordance is the first thing the eye
  // catches), and slides to the BOTTOM once there are docs (so it
  // doesn't open a wasteful gap between the workspace name and the
  // first doc row). One JSX block, two render positions, picked at
  // mount time. menuOpen still anchors against the trigger element
  // either way â€” `top-full mt-1` is correct from either position
  // because the menu uses absolute positioning relative to the row.
  const hasItems = items.length > 0;
  // UI hygiene â€” on an EMPTY workspace the only way in was a 20px grey
  // "+" glyph, which reads as decoration rather than an action. There
  // the trigger becomes a labelled button ("Add document"); once the
  // list has rows the icon is enough, because the rows themselves
  // already say what the panel is for. Same ref / testid / handler /
  // menu either way, so the dropdown and its tests are untouched.
  const addDocRow = (
    <div className="relative flex items-center justify-end px-2 pt-0 pb-0.5">
      {hasItems ? (
        <button
          ref={createTriggerRef}
          onClick={() => setCreateMenuOpen((v) => !v)}
          disabled={busy !== null}
          data-testid="documents-create-trigger"
          className="w-5 h-5 flex items-center justify-center rounded-sm text-ink-light hover:text-ink-dark hover:bg-paper-sand transition-colors duration-fast cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          aria-label="Add document or file"
          aria-expanded={createMenuOpen}
          title="Add"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={12} />}
        </button>
      ) : (
        <Button
          ref={createTriggerRef}
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => setCreateMenuOpen((v) => !v)}
          disabled={busy !== null}
          data-testid="documents-create-trigger"
          className="gap-1"
          aria-label="Add document or file"
          aria-expanded={createMenuOpen}
          title="Add"
        >
          {busy ? <Loader2 size={11} className="animate-spin" /> : <Plus size={12} />}
          <span>Add</span>
        </Button>
      )}
      {createMenuOpen && (
        <div
          ref={createMenuRef}
          role="menu"
          tabIndex={-1}
          aria-label="Add new document or file"
          data-testid="documents-create-menu"
          className="absolute right-0 top-full mt-1 w-44 bg-paper-white border border-paper-parchment rounded-md shadow-elevation-2 py-1 z-30"
        >
          <CreateMenuItem
            icon={<OfficeIcon kind="simpledoc" size={14} />}
            onClick={handleNewSimpleDoc}
            testId="create-menu-new-document"
          >
            New simpledoc
          </CreateMenuItem>
          <CreateMenuItem
            icon={<OfficeIcon kind="word" size={14} />}
            onClick={handleNewWord}
            testId="create-menu-new-word"
          >
            New DOCX
          </CreateMenuItem>
          <CreateMenuItem
            icon={<OfficeIcon kind="ppt" size={14} />}
            onClick={() => handleNewBlankFile("pptx")}
            testId="create-menu-new-ppt"
          >
            New PPTX
          </CreateMenuItem>
          <CreateMenuItem
            icon={<OfficeIcon kind="excel" size={14} />}
            onClick={() => handleNewBlankFile("xlsx")}
            testId="create-menu-new-excel"
          >
            New XLSX
          </CreateMenuItem>
          <CreateMenuItem
            icon={<Upload size={12} className="text-ink-medium" />}
            onClick={() => uploadInputRef.current?.click()}
            testId="create-menu-upload"
          >
            Upload...
          </CreateMenuItem>
        </div>
      )}
      <input
        ref={uploadInputRef}
        type="file"
        accept=".pdf,.docx,.xlsx,.pptx,.csv,.png,.jpg,.jpeg,.svg,.webp,.gif"
        multiple
        className="hidden"
        onChange={handleUpload}
      />
    </div>
  );

  return (
    <div data-testid="workspace-documents-panel" data-has-items={hasItems ? "1" : "0"}>
      {/* Sprint 17.8 #9 â€” minimalist + utilitarian header: "Documents"
          label dropped, "+" dropdown right-aligned alone. The "+"
          opens a 4-option menu (DOCX / PPTX / XLSX / Upload).
          aria-label on the button keeps the screen-reader entry
          intact.

          Sprint 31 (A.7) â€” top padding dropped (mt-0.5 + py-0.5 â†’
          0 + pt-0) so the row nestles up to the workspace pill.

          Sprint 37 â€” the row's POSITION now depends on doc count:
          empty workspace â†’ row sits at the top (so the add affordance
          is visible without scanning); populated â†’ row slides to the
          bottom of the doc list. Trims the wasted gap between the
          workspace name and the first doc row. */}
      {!hasItems && addDocRow}

      {isLoading && items.length === 0 && (
        <div className="px-2 py-2 flex items-center justify-center">
          <Loader2 size={11} className="animate-spin text-ink-light" />
        </div>
      )}

      {!isLoading && items.length === 0 && (
        <div className="px-2 py-1 text-[11px] font-italic italic text-ink-light">
          Nothing here yet
        </div>
      )}

      {/*
        Sprint 38c â€” drag-reorder via @dnd-kit. Only enabled for
        the active workspace (usingStore) because reordering writes
        through the live document store; sibling workspaces still
        render the lazy-fetched list read-only. The PointerSensor's
        activationConstraint requires a small drag distance before a
        click promotes to a drag, so the row's onClick handler still
        fires on a plain click (otherwise every doc-row tap would
        register as a drag-start and the editor never opens).
      */}
      <SortableDocumentList
        items={items}
        disabled={!usingStore}
        onReorder={(nextOrder) => {
          if (!usingStore) return;
          void useDocumentStore
            .getState()
            .reorderDocuments(nextOrder)
            .catch((err) => {
              const msg = err instanceof Error ? err.message : "unknown";
              toast(`Couldn't reorder â€” ${msg}`);
            });
        }}
        renderRow={(item) => {
          const isActive = isViewingThisWorkspace && storeActiveId === item.id;
          if (renamingId === item.id) {
            return (
              <div className="flex items-center gap-1.5 px-2 py-[5px] rounded-md bg-paper-sand">
                <span className="flex-shrink-0">
                  {iconForFormat(item.format, item.title, item.mimeType)}
                </span>
                <input
                  ref={renameInputRef}
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleRename(item);
                    if (e.key === "Escape") setRenamingId(null);
                  }}
                  onBlur={() => handleRename(item)}
                  data-testid={`row-rename-input-${item.id}`}
                  className="flex-1 min-w-0 bg-transparent border-b border-accent-amber outline-none text-[12px] text-ink-dark"
                />
              </div>
            );
          }
          return (
            <DocumentRow
              item={item}
              isActive={isActive}
              menuOpen={menuForId === item.id}
              dragEnabled={usingStore}
              onClickRow={() => handleClick(item)}
              onToggleMenu={() => setMenuForId(item.id === menuForId ? null : item.id)}
              kebabTriggerRef={menuForId === item.id ? kebabTriggerRef : undefined}
              kebabMenuRef={menuForId === item.id ? kebabMenuRef : undefined}
              onStartRename={() => {
                setRenameValue(item.title);
                setRenamingId(item.id);
                setMenuForId(null);
              }}
              onDuplicate={() => handleDuplicate(item)}
              onMove={() => handleMove(item)}
              onDelete={() => handleDelete(item)}
              onPreview={
                PREVIEWABLE_FORMATS.has(item.format) ? () => handlePreview(item) : undefined
              }
              onShare={SHAREABLE_FORMATS.has(item.format) ? () => handleShare(item) : undefined}
              downloads={
                item.format === "simpledoc"
                  ? SIMPLEDOC_EXPORTS.map((f) => ({
                      id: f.id,
                      label: f.label,
                      run: () => void handleDownload(item, f.id),
                    }))
                  : item.format === "simpleslides"
                    ? DECK_EXPORTS.map((f) => ({
                        id: f.id,
                        label: f.label,
                        run: () => void handleDeckDownload(item, f.id),
                      }))
                    : undefined
              }
            />
          );
        }}
      />

      {/* Sprint 37 â€” bottom-anchored [+] row when the list is
          populated. Mirrors the top-positioned row's JSX exactly
          (it's the same `addDocRow` const above) so the trigger
          ref, menu, and upload-input handler don't drift. */}
      {hasItems && addDocRow}

      {/* Sources Phase 1 (2026-05-20) â€” pinned sources group below
          the documents list. Only renders for the active workspace
          (sibling workspaces in the tree don't fetch their saved
          sources). The group is collapsible and starts collapsed â€”
          analysts who don't use the library never see the chrome
          expanded; one click opens it.  */}
      <SourcesGroup workspaceId={workspaceId} isActive={isActiveWorkspace} />

      {shareDialogForId && (
        <ShareDialog documentId={shareDialogForId} onClose={() => setShareDialogForId(null)} />
      )}
      <MoveDocumentDialog
        doc={moving}
        onClose={() => setMoving(null)}
        returnFocusTo={() =>
          movedFromIdRef.current
            ? document.querySelector<HTMLElement>(
                `[data-testid="row-kebab-trigger-${movedFromIdRef.current}"]`
              )
            : null
        }
      />
    </div>
  );
}

function CreateMenuItem({
  icon,
  onClick,
  children,
  testId,
}: {
  icon: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand transition-colors duration-fast cursor-pointer"
    >
      <span className="flex-shrink-0 w-4 flex items-center justify-center">{icon}</span>
      <span>{children}</span>
    </button>
  );
}

/**
 * Sprint 38c â€” drag-reorder shell.
 *
 * Wraps the doc rows in a DndContext + SortableContext. The
 * PointerSensor's `distance: 5` activation constraint means a plain
 * click registers as a click (no drag), and only a 5px pointer move
 * promotes the gesture to a drag. Without that constraint every
 * click on a row would race the open-doc handler against the drag
 * start.
 *
 * When `disabled` (sibling workspace, lazy-fetched list), the
 * sortable context still renders but the drag handle is hidden and
 * the sortable items don't react. Cheaper than two render paths;
 * dnd-kit no-ops when no item activates.
 */
function SortableDocumentList({
  items,
  disabled,
  onReorder,
  renderRow,
}: {
  items: ListItem[];
  disabled: boolean;
  onReorder: (nextOrder: string[]) => void;
  renderRow: (item: ListItem) => React.ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex((it) => it.id === String(active.id));
    const newIndex = items.findIndex((it) => it.id === String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const next = arrayMove(items, oldIndex, newIndex).map((it) => it.id);
    onReorder(next);
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={items.map((it) => it.id)} strategy={verticalListSortingStrategy}>
        {items.map((item) => (
          <SortableItemSlot key={item.id} id={item.id} disabled={disabled}>
            {renderRow(item)}
          </SortableItemSlot>
        ))}
      </SortableContext>
    </DndContext>
  );
}

/**
 * Wrapper that wires a single child into useSortable. The drag
 * handle lives on the wrapper (transform/transition applied here),
 * and the rendered child is whatever the panel hands in â€” either a
 * rename input row (drag-disabled by virtue of not having a handle)
 * or a DocumentRow that consumes the listeners via context.
 */
function SortableItemSlot({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, transform, transition, isDragging, attributes, listeners } = useSortable({
    id,
    disabled,
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        // While dragging, lift the row visually (z-index + slight
        // opacity bump) so it floats above the rest of the list.
        // Without this the drop position is ambiguous when the row
        // travels across other rows.
        opacity: isDragging ? 0.85 : undefined,
        zIndex: isDragging ? 20 : undefined,
        position: "relative",
      }}
      data-testid={`sortable-slot-${id}`}
    >
      <SortableHandleContext.Provider
        value={{
          attributes,
          listeners,
          disabled,
        }}
      >
        {children}
      </SortableHandleContext.Provider>
    </div>
  );
}

/**
 * Context carrying the sortable drag attributes + listeners from
 * SortableItemSlot down to the DocumentRow's grip handle. Keeps the
 * DocumentRow render contract simple (it doesn't need to know about
 * dnd-kit internals) while letting the handle attach the listeners.
 */
const SortableHandleContext = createContext<{
  attributes: ReturnType<typeof useSortable>["attributes"] | null;
  listeners: ReturnType<typeof useSortable>["listeners"] | null;
  disabled: boolean;
}>({
  attributes: null,
  listeners: null,
  disabled: true,
});

/** Arrow keys, Home and End move focus between a menu's items (walk H7). Escape and Tab are left alone. */
export function moveFocusInMenu(e: React.KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  if (items.length === 0) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? items.length - 1
        : e.key === "ArrowDown"
          ? (at + 1) % items.length
          : (at - 1 + items.length) % items.length;
  items[next]!.focus();
}

function DocumentRow({
  item,
  isActive,
  menuOpen,
  dragEnabled,
  onClickRow,
  onToggleMenu,
  kebabTriggerRef,
  kebabMenuRef,
  onStartRename,
  onDuplicate,
  onMove,
  onDelete,
  onPreview,
  onShare,
  downloads,
}: {
  item: ListItem;
  isActive: boolean;
  menuOpen: boolean;
  dragEnabled: boolean;
  onClickRow: () => void;
  onToggleMenu: () => void;
  kebabTriggerRef?: React.Ref<HTMLButtonElement>;
  kebabMenuRef?: React.Ref<HTMLDivElement>;
  onStartRename: () => void;
  onDuplicate: () => void;
  /** "Move to…" another workspace. */
  onMove: () => void;
  onDelete: () => void;
  /** Undefined for formats with no reader (xlsx, image, other) — omits the row icon. */
  onPreview?: () => void;
  /** Undefined for formats the share route doesn't accept (image, other) — omits the menu item. */
  onShare?: () => void;
  /** A simpledoc's Download PDF / DOCX, a deck's Download PDF / PPTX; undefined for every other file. */
  downloads?: { id: string; label: string; run: () => void }[];
}) {
  const { attributes, listeners, disabled } = useContext(SortableHandleContext);
  const showHandle = dragEnabled && !disabled;
  // Walk H7 — the ⋯ menu works from the keyboard like a menu: focus lands on its first item, arrows move.
  const menuWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    menuWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menuOpen]);
  return (
    <div ref={menuWrapRef} className="group/doc relative flex items-center gap-1">
      {showHandle && (
        <button
          type="button"
          aria-label={`Reorder ${item.title}`}
          data-testid={`row-drag-handle-${item.id}`}
          className={cn(
            "flex-shrink-0 w-3.5 h-5 flex items-center justify-center rounded-sm transition-opacity duration-fast text-ink-light hover:text-ink-dark cursor-grab active:cursor-grabbing focus-visible:opacity-100 -ml-0.5",
            isActive
              ? "opacity-100"
              : "opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100"
          )}
          // Sprint 38c â€” dnd-kit listeners attach to the grip
          // handle, not the whole row. This keeps the row's onClick
          // (open the document) clean while preserving keyboard
          // drag-reorder via Tab + Space.
          {...(attributes ?? {})}
          {...(listeners ?? {})}
        >
          <GripVertical size={11} />
        </button>
      )}
      <button
        // Not draggable: nothing accepts a document row since "Move to…" replaced dropping it on another
        // workspace (round 2). Reordering uses the grip (dnd-kit).
        onClick={onClickRow}
        data-testid={`row-${item.id}`}
        data-format={item.format}
        className={cn(
          "flex-1 min-w-0 flex items-center gap-1.5 px-2 py-[5px] rounded-md text-[12px] transition-colors duration-fast cursor-pointer",
          isActive
            ? "text-ink-black font-medium bg-paper-sand"
            : "text-ink-medium hover:bg-paper-sand hover:text-ink-dark"
        )}
        title={item.title}
      >
        <span className="flex-shrink-0">
          {iconForFormat(item.format, item.title, item.mimeType)}
        </span>
        <span className="truncate flex-1 text-left">{item.title}</span>
        {item.simplesheet ? <SimplesheetMarker /> : null}
        {/* K7 — collaboration: who has it checked out (switch on, more than one person). */}
        <LockMarker documentId={item.id} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          onStartRename();
        }}
        className={cn(
          "flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-sm transition-opacity duration-fast text-ink-light hover:text-ink-dark hover:bg-paper-sand cursor-pointer focus-visible:opacity-100",
          isActive
            ? "opacity-100"
            : "opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100"
        )}
        aria-label={`Rename ${item.title}`}
        data-testid={`row-rename-trigger-${item.id}`}
        title="Rename"
      >
        <Pencil size={11} />
      </button>
      {onPreview && (
        // Reader-polish brief §1.3 — promoted out of the kebab to a
        // visible row icon (was `kebab-menu-preview`). Same hover
        // pattern as Rename, verbatim: the `group-focus-within/doc`
        // half is load-bearing, not decoration — a hover-only control
        // is unreachable by keyboard.
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            onPreview();
          }}
          className={cn(
            "flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-sm transition-opacity duration-fast text-ink-light hover:text-ink-dark hover:bg-paper-sand cursor-pointer focus-visible:opacity-100",
            isActive
              ? "opacity-100"
              : "opacity-0 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100"
          )}
          aria-label={`Preview ${item.title}`}
          data-testid={`row-preview-trigger-${item.id}`}
          title="Preview"
        >
          <Eye size={11} />
        </button>
      )}
      <button
        type="button"
        ref={kebabTriggerRef}
        onClick={(e) => {
          e.preventDefault();
          onToggleMenu();
        }}
        className={cn(
          "flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-sm transition-opacity duration-fast text-ink-light hover:text-ink-dark hover:bg-paper-sand cursor-pointer focus-visible:opacity-100",
          // M4-1: the kebab is the only row action reachable without a
          // pointer (it's how keyboard/touch users rename or delete), so
          // unlike the pencil/grip it stays visible at rest — just muted
          // until the row is hovered/focused/active/open.
          menuOpen || isActive
            ? "opacity-100"
            : "opacity-60 group-hover/doc:opacity-100 group-focus-within/doc:opacity-100"
        )}
        aria-label={`More actions for ${item.title}`}
        data-testid={`row-kebab-trigger-${item.id}`}
        title="More"
      >
        <MoreHorizontal size={11} />
      </button>
      {menuOpen && (
        <div
          ref={kebabMenuRef}
          role="menu"
          tabIndex={-1}
          aria-label={`Actions for ${item.title}`}
          data-testid={`row-kebab-menu-${item.id}`}
          onKeyDown={(e) => {
            // Walk F4 — Escape closes the menu and puts focus back on its ⋯ button (it fell to <body>).
            if (e.key === "Escape") {
              e.preventDefault();
              onToggleMenu();
              menuWrapRef.current
                ?.querySelector<HTMLElement>(`[data-testid="row-kebab-trigger-${item.id}"]`)
                ?.focus();
              return;
            }
            moveFocusInMenu(e);
          }}
          className="absolute right-0 top-full mt-1 w-36 bg-paper-white border border-paper-parchment rounded-md shadow-elevation-2 py-1 z-20"
        >
          <button
            onClick={onStartRename}
            role="menuitem"
            data-testid="kebab-menu-rename"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand focus:bg-paper-sand focus:outline-none transition-colors duration-fast cursor-pointer"
          >
            <Pencil size={11} className="text-ink-medium" />
            Rename
          </button>
          <button
            onClick={onDuplicate}
            role="menuitem"
            data-testid="kebab-menu-duplicate"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand focus:bg-paper-sand focus:outline-none transition-colors duration-fast cursor-pointer"
          >
            <Copy size={11} className="text-ink-medium" />
            Duplicate
          </button>
          <button
            onClick={onMove}
            role="menuitem"
            data-testid="kebab-menu-move"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand focus:bg-paper-sand focus:outline-none transition-colors duration-fast cursor-pointer"
          >
            <FolderInput size={11} className="text-ink-medium" />
            {MOVE_DOCUMENT_COPY.item}
          </button>
          {downloads?.map((f) => (
            <button
              key={f.id}
              onClick={f.run}
              role="menuitem"
              data-testid={`kebab-menu-download-${f.id}`}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand focus:bg-paper-sand focus:outline-none transition-colors duration-fast cursor-pointer"
            >
              <Download size={11} className="text-ink-medium" />
              {`Download ${f.label}`}
            </button>
          ))}
          {onShare && (
            <button
              onClick={onShare}
              role="menuitem"
              data-testid="kebab-menu-share"
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-ink-dark hover:bg-paper-sand focus:bg-paper-sand focus:outline-none transition-colors duration-fast cursor-pointer"
            >
              <Share2 size={11} className="text-ink-medium" />
              Share
            </button>
          )}
          <button
            onClick={onDelete}
            role="menuitem"
            data-testid="kebab-menu-delete"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-[12px] text-semantic-error hover:bg-semantic-error/10 focus:bg-semantic-error/10 focus:outline-none transition-colors duration-fast cursor-pointer"
          >
            <Trash2 size={11} />
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

// Re-export the dropdown chevron icon for the sidebar header so the
// open/close affordance reads consistently across surfaces.
export { ChevronDown as DropdownChevron };
