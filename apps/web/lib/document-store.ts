"use client";

import { create } from "zustand";
import {
  apiCreateDocumentFromUrl,
  apiDownloadDocument,
  apiFetch,
  apiReplaceDocumentContent,
  apiUploadFile,
  type DocumentApiShape,
} from "./api";
import type { DocumentFormat } from "@simplesurface/shared";
import { isDocFormat, useWorkspaceStore } from "./workspace-store";

/**
 * Unified document store — Sprint 12.5h.
 *
 * Pre-12.5h there were two parallel data models: this store
 * tracked OnlyOffice-native blank docs (kind="doc") while the
 * `files` table backed uploaded artifacts (kind="file") with no
 * shared store. The frontend branched on `kind` everywhere; the
 * sidebar and recovery panel each had their own merge logic.
 *
 * Migration 0017 collapsed the data model into a single
 * `documents` table, distinguished by a `format` discriminator.
 * This store mirrors that: every artifact in the workspace —
 * blank doc, uploaded PDF, image, standalone DOCX/PPTX/XLSX — is a
 * row in `docsById`. Format-aware behavior (autosave, viewer
 * routing, icon picking) reads from `DocState.format`.
 *
 * Public API is preserved where existing callers depend on it
 * (rename/delete/save/createDocument); a new `uploadFile` action
 * handles the upload path (was outside the store pre-12.5h).
 * Legacy no-op methods (setPageSettings, setHeader, …) stay
 * stubbed for source compat with Plate-era callers.
 */

interface DocState {
  id: string;
  workspaceId: string;
  title: string;
  /** One of: docx | pptx | xlsx | pdf | image | other (Sprint 12.5h). */
  format: DocumentFormat;
  mimeType: string;
  sizeBytes: number;
  /** GCS object identifier; null for an unsaved blank doc. */
  fileId: string | null;
  /** Canonical GCS storage path; null for an unsaved blank doc. */
  storagePath: string | null;
  version: number;
  position: number;
  isDirty: boolean;
  isSaving: boolean;
  lastSavedAt: Date | null;
  saveError: string | null;
  /**
   * Sprint 13 (A5): server-tracked timestamp of the most recent
   * OnlyOffice save-callback failure (DS status 3 / 7). Drives a
   * "Last save failed" warning chip in the doc panel header when
   * non-null and within the last hour. Cleared on the next
   * successful save callback. Distinct from `saveError` — that's
   * a transient client-side error string from the SuperDoc save
   * path; this is the persisted DS-side failure.
   */
  lastSaveError: string | null;
  createdAt: string;
  updatedAt: string;
  /** An xlsx Moe built as a simplesheet (the file list and the editor say so; Versions above the editor). */
  simplesheet?: boolean;
  /** A file made from a deck (Open as PPTX): the deck's id, for the editor's "Made from <deck>" line. */
  madeFromDocumentId?: string;
}

/**
 * Sprint 12.5 — terminal-state load gate, mirrors canvas-store.
 * `isLoaded` is preserved for back-compat callers (the legacy boolean
 * flips to true on either success or failure, which masked errors).
 * `fetchStatus` is the new source of truth.
 */
export type DocumentFetchStatus = "idle" | "loading" | "ok" | "error";

interface DocumentStoreState {
  workspaceId: string | null;
  docsById: Record<string, DocState>;
  docOrder: string[];
  activeDocumentId: string | null;
  /** The workspace whose default active document has already been picked by a finished load; a later load for it keeps the current selection. */
  defaultPickedForWorkspaceId: string | null;
  /** @deprecated Sprint 12.5 — use fetchStatus !== "loading" instead. */
  isLoaded: boolean;
  fetchStatus: DocumentFetchStatus;

  /* Mirrored active-doc fields (legacy surface) */
  title: string;
  version: number;
  isDirty: boolean;
  isSaving: boolean;
  lastSavedAt: Date | null;
  saveError: string | null;
  /** fileId of the active document, mirrored for convenient selection. */
  activeFileId: string | null;

  /* Multi-doc operations */
  loadDocuments: (workspaceId: string) => Promise<void>;
  createDocument: (title?: string) => Promise<string | null>;
  /**
   * simple.docs — create a native collaborative document. Mirrors
   * `createDocument` (POSTs the same route with `format: "simpledoc"`,
   * calls `switchTo` on success) so the panel opens straight to the
   * editor. Re-throws on API failure like `createDocument`.
   *
   * `open: false` lists the document without opening it, for a caller that fills it before showing it (the Moe
   * report) and then calls `switchTo` itself.
   */
  createSimpleDoc: (title?: string, options?: { open?: boolean }) => Promise<string | null>;
  /**
   * Sprint 12.5h — upload a file as a new document. Returns the
   * created document id (which also becomes activeDocumentId), or
   * null if no workspaceId is set. Throws on server failure so the
   * caller's try/catch can surface a toast. Rejects nothing about
   * the file's MIME type or extension — the server enforces the
   * allowlist and returns a 400 the caller renders. `open: false` lists
   * the document without making it active (a file attached to a Moe
   * message must not switch the analyst's open document).
   */
  uploadFile: (file: File, options?: { open?: boolean }) => Promise<string | null>;
  /**
   * Sprint 3 (Work Item A) — create a document by fetching a PDF URL
   * server-side (the "click a PDF link" intercept). Mirrors
   * `uploadFile`'s store-sync shape but never becomes the active
   * document — a PDF opened via link-click is tab-opened explicitly
   * by the caller (see lib/pdf-link-intercept.ts), not auto-focused
   * the way an uploaded editable doc is. Throws on server failure
   * (`PdfFromUrlError`, see lib/api.ts) so the caller's catch can
   * surface the specific reason (not-a-PDF / oversize / SSRF-blocked
   * / network) as a toast.
   */
  createDocumentFromUrl: (url: string) => Promise<string | null>;
  switchTo: (docId: string) => void;
  /**
   * Open a document the server made (a deck from a report). `switchTo` ignores an id this store has not listed, so
   * the document is fetched and listed first. Returns false when it could not be fetched; nothing opens then.
   */
  openCreatedDocument: (docId: string) => Promise<boolean>;
  /** Show the new-document panel: no document is active; open tabs stay open. */
  showNewDocument: () => void;
  renameDocument: (docId: string, title: string) => Promise<void>;
  /**
   * 3.5.11 — a document the server already renamed (Moe's rename_file): the list, the tab and an open deck show the
   * name as saved. Nothing is sent; a document this store does not list is left to the next load.
   */
  noteRenamed: (docId: string, title: string) => void;
  duplicateDocument: (docId: string) => Promise<string | null>;
  deleteDocument: (docId: string) => Promise<void>;
  /**
   * Sprint 12.5h — restore a soft-deleted document. Local mutation
   * is the responsibility of `loadDocuments` (the recovery panel
   * triggers a re-fetch); the action just hits the server.
   */
  restoreDocument: (docId: string) => Promise<void>;
  moveDocument: (docId: string, targetWorkspaceId: string) => Promise<DocumentApiShape>;
  /**
   * Sprint 38c — reorder the workspace documents sidebar.
   * `nextOrder` is the new top-to-bottom list of doc ids. Updates
   * `docOrder` + each row's `position` optimistically, then fires
   * PATCH /workspaces/:wsid/documents/reorder. Reverts the local
   * order on server failure so the UI matches the persisted state.
   */
  reorderDocuments: (nextOrder: string[]) => Promise<void>;

  /* Active-doc operations */
  setTitle: (title: string) => void;
  /**
   * Record a content change has occurred; triggers the debounced
   * autosave. The caller is responsible for supplying the latest
   * DOCX Blob in `pendingDocx` (set via setPendingDocx) before the
   * debounce fires.
   */
  markDirty: () => void;
  /** Stash the latest DOCX bytes for the upcoming save. */
  setPendingDocx: (docId: string, blob: Blob | null) => void;
  /** Force an immediate save of the active document. */
  saveDocument: () => Promise<void>;
  /**
   * Fetch the active document's DOCX bytes from the files API.
   * Returns the raw File suitable to hand to SuperDoc's `document`
   * prop, or null if the doc has no fileId yet (blank-template case).
   */
  loadActiveDocxFile: () => Promise<File | null>;
  reset: () => void;

  /* Legacy no-ops (retained so existing callers don't break) */
  updateContent: (content: unknown[]) => void;
  setPageSettings: (next: unknown) => void;
  setHeader: (next: unknown) => void;
  setFooter: (next: unknown) => void;
  setDifferentFirstPage: (next: boolean) => void;
  setDifferentOddEvenPages: (next: boolean) => void;
  resetActiveDocumentToKnownGood: () => void;

  /** Legacy single-doc entry point used by workspace/[id]/page.tsx. */
  loadDocument: (workspaceId: string, fallbackTitle?: string) => Promise<void>;
}

const SAVE_DEBOUNCE_MS = 2000;

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingDocxBlobs = new Map<string, Blob>();

function apiDocToState(d: DocumentApiShape): DocState {
  return {
    id: d.id,
    workspaceId: d.workspaceId,
    title: d.title,
    format: d.format,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    fileId: d.fileId ?? null,
    storagePath: d.storagePath ?? null,
    version: d.version,
    position: d.position,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    lastSaveError: d.lastSaveError ?? null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    ...(d.simplesheet ? { simplesheet: true } : {}),
    ...(d.madeFromDocumentId ? { madeFromDocumentId: d.madeFromDocumentId } : {}),
  };
}

/**
 * Make documents known to the store (title, format, workspace) without loading a workspace: the workspace, the order
 * and the open document stay as they are. The Moe bench's Document tab mounts the simple.doc editor outside the
 * workspace page, and the editor's title reads `docsById`; nothing a run sends (the open document) changes.
 */
export function addKnownDocuments(docs: readonly DocumentApiShape[]): void {
  if (!docs.length) return;
  useDocumentStore.setState((s) => {
    const docsById = { ...s.docsById };
    for (const d of docs) docsById[d.id] = { ...apiDocToState(d), ...pickLocal(s.docsById[d.id]) };
    return { docsById };
  });
}

/**
 * List a document the server just made (a finished file job) in the open workspace, as other new files are listed,
 * without opening it. Nothing happens when it is already listed or belongs to another workspace; a failed read leaves
 * the list as it was (the next load of the workspace shows the file).
 */
export async function addCreatedDocument(docId: string): Promise<void> {
  const open = useDocumentStore.getState();
  // No workspace is open: there is no file list to join, so don't ask for the document.
  if (!open.workspaceId || open.docsById[docId]) return;
  try {
    const state = apiDocToState(await apiFetch<DocumentApiShape>(`/documents/${docId}`));
    useDocumentStore.setState((s) =>
      s.docsById[docId] || s.workspaceId !== state.workspaceId
        ? s
        : { docsById: { ...s.docsById, [docId]: state }, docOrder: [...s.docOrder, docId] }
    );
  } catch (err) {
    console.error("[document-store] addCreatedDocument failed", err);
  }
}

/** A known document's in-flight local state, kept when it is listed again. */
function pickLocal(d: DocState | undefined): Partial<DocState> {
  return d ? { isDirty: d.isDirty, isSaving: d.isSaving, lastSavedAt: d.lastSavedAt } : {};
}

function mirrorActive(state: DocumentStoreState): Partial<DocumentStoreState> {
  const active = state.activeDocumentId ? state.docsById[state.activeDocumentId] : null;
  return {
    title: active?.title ?? "",
    version: active?.version ?? 0,
    isDirty: active?.isDirty ?? false,
    isSaving: active?.isSaving ?? false,
    lastSavedAt: active?.lastSavedAt ?? null,
    saveError: active?.saveError ?? null,
    activeFileId: active?.fileId ?? null,
  };
}

export const useDocumentStore = create<DocumentStoreState>((set, get) => ({
  workspaceId: null,
  docsById: {},
  docOrder: [],
  activeDocumentId: null,
  defaultPickedForWorkspaceId: null,
  isLoaded: false,
  fetchStatus: "idle",

  title: "",
  version: 0,
  isDirty: false,
  isSaving: false,
  lastSavedAt: null,
  saveError: null,
  activeFileId: null,

  loadDocuments: async (workspaceId) => {
    // A RE-load of the workspace already on screen (the page's load
    // effect re-running, a list refresh, two loads overlapping) must not
    // re-decide which document is active. Seen 09-19: a second load
    // re-selected the first document, DocPanel's guarantor synthesized a
    // tab for it, and a tab the analyst never opened appeared beside
    // their restored ones. Only the FIRST load to finish for a workspace
    // picks a default — judged when the response lands, not when the
    // request leaves, so an overlapping second load cannot undo what the
    // page restored in between.
    set({ workspaceId, isLoaded: false, fetchStatus: "loading" });
    try {
      const docs = await apiFetch<DocumentApiShape[]>(`/workspaces/${workspaceId}/documents`);
      const docsById: Record<string, DocState> = {};
      const docOrder: string[] = [];
      for (const d of docs) {
        docsById[d.id] = apiDocToState(d);
        docOrder.push(d.id);
      }
      if (docOrder.length === 0) {
        // Sprint 12.5: dropped auto-create-on-empty. Empty workspaces
        // now show the picker (canvas-area.tsx) which creates a doc on
        // demand when the user clicks "New Word". Auto-creating
        // shadowed the picker — every new workspace had a phantom
        // "Untitled" doc the moment loadDocuments fired.
        set({
          docsById,
          docOrder,
          activeDocumentId: null,
          defaultPickedForWorkspaceId: workspaceId,
          isLoaded: true,
          fetchStatus: "ok",
          ...mirrorActive({ ...get(), docsById, activeDocumentId: null }),
        });
        return;
      }
      // Sprint 12.5h: prefer an editable doc as the default active.
      // Pre-12.5h every doc in this store was DOCX so the first row
      // was always editable; post-unification the first row might
      // be a PDF/image (non-editable preview) which would mount the
      // wrong viewer. Find the first editable row (docx/pptx/xlsx or
      // simpledoc — the `isDocFormat` set), fall back to the first
      // row if none exist (workspaces with only uploaded artifacts).
      // A `=== "docx"` check here used to hunt *past* a leading
      // simple.doc to open an older Word doc on reload.
      const firstEditable = docOrder.find((id) => {
        const f = docsById[id]?.format;
        return f != null && isDocFormat(f);
      });
      // On a re-load keep the analyst's selection — including "none",
      // which is the new-document panel — unless that document is gone.
      const current = get();
      const currentActiveId = current.activeDocumentId;
      const keepCurrent =
        current.defaultPickedForWorkspaceId === workspaceId &&
        (currentActiveId === null || docsById[currentActiveId] != null);
      const activeDocumentId = keepCurrent ? currentActiveId : (firstEditable ?? docOrder[0]);
      set({
        docsById,
        docOrder,
        activeDocumentId,
        defaultPickedForWorkspaceId: workspaceId,
        isLoaded: true,
        fetchStatus: "ok",
        ...mirrorActive({ ...get(), docsById, activeDocumentId }),
      });
    } catch (err) {
      console.error("[document-store] loadDocuments failed", err);
      set({ isLoaded: true, fetchStatus: "error" });
    }
  },

  createDocument: async (title = "Untitled") => {
    // Sprint 12.5b (Day 1.4) — re-throws on API failure to match
    // the deleteDocument + renameDocument pattern from patch a0fff3c.
    // Pre-fix this method returned null on failure, which the picker
    // couldn't differentiate from "workspaceId not set" — both
    // produced the same `null` and the empty-state's "New Word"
    // click silently no-op'd. With the throw, the picker's try/catch
    // can toast "Couldn't create document — <msg>" with the real
    // failure reason, while the workspaceId-missing branch (returns
    // null without an attempt) stays as a soft signal that callers
    // already handle.
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    try {
      const created = await apiFetch<DocumentApiShape>(`/workspaces/${workspaceId}/documents`, {
        method: "POST",
        body: JSON.stringify({ title }),
      });
      const state = apiDocToState(created);
      set((s) => {
        const docsById = { ...s.docsById, [state.id]: state };
        const docOrder = [...s.docOrder, state.id];
        const activeDocumentId = state.id;
        return {
          docsById,
          docOrder,
          activeDocumentId,
          ...mirrorActive({ ...s, docsById, activeDocumentId }),
        };
      });
      return state.id;
    } catch (err) {
      console.error("[document-store] createDocument failed", err);
      throw err;
    }
  },

  createSimpleDoc: async (title = "Untitled", { open = true } = {}) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    try {
      const created = await apiFetch<DocumentApiShape>(`/workspaces/${workspaceId}/documents`, {
        method: "POST",
        body: JSON.stringify({ title, format: "simpledoc" }),
      });
      const state = apiDocToState(created);
      set((s) => {
        const docsById = { ...s.docsById, [state.id]: state };
        const docOrder = [...s.docOrder, state.id];
        const activeDocumentId = open ? state.id : s.activeDocumentId;
        return {
          docsById,
          docOrder,
          activeDocumentId,
          ...mirrorActive({ ...s, docsById, activeDocumentId }),
        };
      });
      return state.id;
    } catch (err) {
      console.error("[document-store] createSimpleDoc failed", err);
      throw err;
    }
  },

  uploadFile: async (file, options) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    try {
      const created = await apiUploadFile(workspaceId, file);
      const state = apiDocToState(created);
      set((s) => {
        const docsById = { ...s.docsById, [state.id]: state };
        const docOrder = [...s.docOrder, state.id];
        // Sprint 12.5h: uploads become the active document only when
        // they're an editable format. Uploading a PDF while a Word
        // doc is active shouldn't yank the user out of the editor —
        // the file appears in the sidebar and the user clicks it
        // when they want to view it. Editable formats DO become
        // active because users almost always upload-then-edit.
        const becomeActive =
          options?.open !== false &&
          (state.format === "docx" || state.format === "pptx" || state.format === "xlsx");
        const activeDocumentId = becomeActive ? state.id : s.activeDocumentId;
        return {
          docsById,
          docOrder,
          activeDocumentId,
          ...(activeDocumentId ? mirrorActive({ ...s, docsById, activeDocumentId }) : {}),
        };
      });
      return state.id;
    } catch (err) {
      console.error("[document-store] uploadFile failed", err);
      throw err;
    }
  },

  createDocumentFromUrl: async (url) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    // Throws PdfFromUrlError on any failure (not-a-PDF / oversize /
    // SSRF-blocked / rate-limited / network) — the caller's catch
    // reads `.code` to pick the specific toast copy. Never swallowed
    // here: a silent no-op would hide which of those cases occurred.
    const created = await apiCreateDocumentFromUrl(workspaceId, url);
    const state = apiDocToState(created);
    set((s) => {
      const docsById = { ...s.docsById, [state.id]: state };
      const docOrder = [...s.docOrder, state.id];
      return { docsById, docOrder };
    });
    return state.id;
  },

  switchTo: (docId) => {
    set((s) => {
      if (!s.docsById[docId]) return s;
      return { activeDocumentId: docId, ...mirrorActive({ ...s, activeDocumentId: docId }) };
    });
  },

  openCreatedDocument: async (docId) => {
    if (!get().docsById[docId]) {
      try {
        const state = apiDocToState(await apiFetch<DocumentApiShape>(`/documents/${docId}`));
        set((s) =>
          s.docsById[docId]
            ? s
            : { docsById: { ...s.docsById, [docId]: state }, docOrder: [...s.docOrder, docId] }
        );
      } catch (err) {
        console.error("[document-store] openCreatedDocument failed", err);
        return false;
      }
    }
    get().switchTo(docId);
    return true;
  },

  showNewDocument: () => {
    set((s) => ({ activeDocumentId: null, ...mirrorActive({ ...s, activeDocumentId: null }) }));
  },

  renameDocument: async (docId, title) => {
    // Collaboration S4: a document this store does not list (yet) is still renamed on the server. Returning early
    // here dropped the title typed into a just-opened simpledoc without a word; the store mirrors it only when the
    // document is listed.
    const doc = get().docsById[docId];
    // Sprint 13 (A2 part 2): the server preserves the original
    // extension on uploaded artifacts (PPTX/XLSX/PDF/etc.), so the
    // ACTUAL stored title may differ from what the user typed —
    // "Q4 deck" against a .pptx file becomes "Q4 deck.pptx".
    // Pre-13 we wrote the user-typed value optimistically and never
    // reconciled with the server's response, so the store + the DB
    // diverged silently. After page reload, loadDocuments would
    // pull server truth and the UI would suddenly show "Q4 deck.pptx"
    // — a small jank that the e2e test caught (it asserted on the
    // user-typed string and failed once reload happened).
    //
    // Fix: read the PATCH response (server returns toWire(updated))
    // and write THAT to the store. Optimistic update still fires
    // first for UX feel, but the truthful reconciliation lands as
    // soon as the round-trip completes.
    //
    // Sprint 12.5 (12.5.X.6 close-out) silent-success-on-failure
    // mitigation retained: capture prior title, revert + re-throw
    // on PATCH failure.
    const priorTitle = doc?.title;
    const priorActiveTitle = get().activeDocumentId === docId ? get().title : undefined;
    if (doc)
      set((s) => ({
        docsById: { ...s.docsById, [docId]: { ...doc, title, isDirty: true } },
        ...(s.activeDocumentId === docId ? { title } : {}),
      }));
    try {
      const updated = await apiFetch<DocumentApiShape>(`/documents/${docId}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      // Reconcile with server truth. The server may have rewritten
      // the title (extension preservation). Update the store so
      // reads agree with what's persisted; otherwise the next
      // page-reload would jank to a different value.
      set((s) => {
        const current = s.docsById[docId];
        if (!current) return s;
        const reconciled: DocState = {
          ...current,
          title: updated.title,
          version: updated.version,
          isDirty: false,
          updatedAt: updated.updatedAt,
        };
        const isActive = s.activeDocumentId === docId;
        return {
          docsById: { ...s.docsById, [docId]: reconciled },
          ...(isActive ? { title: updated.title, version: updated.version, isDirty: false } : {}),
        };
      });
    } catch (err) {
      // Revert the optimistic update so the UI matches server truth.
      set((s) => {
        const reverted = s.docsById[docId];
        if (!reverted || priorTitle === undefined) return s;
        return {
          docsById: { ...s.docsById, [docId]: { ...reverted, title: priorTitle, isDirty: false } },
          ...(s.activeDocumentId === docId && priorActiveTitle !== undefined
            ? { title: priorActiveTitle }
            : {}),
        };
      });
      console.error("[document-store] renameDocument failed", err);
      throw err;
    }
  },

  noteRenamed: (docId, title) => {
    set((s) => {
      const doc = s.docsById[docId];
      if (!doc || !title) return s;
      return {
        docsById: { ...s.docsById, [docId]: { ...doc, title, isDirty: false } },
        ...(s.activeDocumentId === docId ? { title } : {}),
      };
    });
  },

  duplicateDocument: async (docId) => {
    try {
      const duplicated = await apiFetch<DocumentApiShape>(`/documents/${docId}/duplicate`, {
        method: "POST",
      });
      const state = apiDocToState(duplicated);
      set((s) => {
        const docsById = { ...s.docsById, [state.id]: state };
        const docOrder = [...s.docOrder, state.id];
        const activeDocumentId = state.id;
        return {
          docsById,
          docOrder,
          activeDocumentId,
          ...mirrorActive({ ...s, docsById, activeDocumentId }),
        };
      });
      return state.id;
    } catch (err) {
      console.error("[document-store] duplicateDocument failed", err);
      throw err;
    }
  },

  deleteDocument: async (docId) => {
    try {
      await apiFetch(`/documents/${docId}`, { method: "DELETE" });
    } catch (err) {
      // Sprint 12.5 (12.5.X.6 close-out): re-throw after logging
      // so the panel's try/catch sees the failure and toasts
      // "Couldn't delete — <msg>" instead of the optimistic
      // success copy.
      console.error("[document-store] deleteDocument failed", err);
      throw err;
    }
    // D24 — a deleted document must not keep a tab, because a tab keeps
    // an EDITOR mounted: a simple.doc editor whose document has gone
    // re-opens its collaboration socket every few seconds for as long as
    // the tab lives, and the server refuses every one of them. Dropping
    // the row from `docsById` (below) was never enough — `openTabs` is
    // the workspace store's list and nothing was closing it. Guarded on
    // the tab actually existing: closeTab's empty-strip branch opens the
    // new-document panel, which is not what deleting an untabbed sidebar
    // row should do.
    if (useWorkspaceStore.getState().openTabs.some((t) => t.docId === docId)) {
      useWorkspaceStore.getState().closeTab(docId);
    }
    set((s) => {
      const docsById = { ...s.docsById };
      delete docsById[docId];
      const docOrder = s.docOrder.filter((id) => id !== docId);
      let activeDocumentId: string | null = s.activeDocumentId;
      if (activeDocumentId === docId) {
        // Sprint 12.5h: prefer an editable doc (isDocFormat) as next active.
        const next = docOrder.find((id) => {
          const f = docsById[id]?.format;
          return f != null && isDocFormat(f);
        });
        activeDocumentId = next ?? docOrder[0] ?? null;
      }
      return {
        docsById,
        docOrder,
        activeDocumentId,
        ...mirrorActive({ ...s, docsById, activeDocumentId }),
      };
    });
  },

  restoreDocument: async (docId) => {
    try {
      await apiFetch(`/documents/${docId}/restore`, { method: "POST" });
    } catch (err) {
      console.error("[document-store] restoreDocument failed", err);
      throw err;
    }
    // The store is not touched here: the Bin panel lists the restored
    // document in the open workspace with `addCreatedDocument(id)`.
  },

  moveDocument: async (docId, targetWorkspaceId) => {
    const sourceWorkspaceId = get().workspaceId;
    const moved = await apiFetch<DocumentApiShape>(`/documents/${docId}/move`, {
      method: "PATCH",
      body: JSON.stringify({ targetWorkspaceId }),
    });

    set((s) => {
      const current = s.docsById[docId];
      if (!current) return s;

      if (sourceWorkspaceId === targetWorkspaceId) {
        const docsById = { ...s.docsById, [docId]: apiDocToState(moved) };
        return {
          docsById,
          ...mirrorActive({ ...s, docsById }),
        };
      }

      const docsById = { ...s.docsById };
      delete docsById[docId];
      const docOrder = s.docOrder.filter((id) => id !== docId);
      let activeDocumentId = s.activeDocumentId;
      if (activeDocumentId === docId) {
        const next = docOrder.find((id) => {
          const f = docsById[id]?.format;
          return f != null && isDocFormat(f);
        });
        activeDocumentId = next ?? docOrder[0] ?? null;
      }
      return {
        docsById,
        docOrder,
        activeDocumentId,
        ...mirrorActive({ ...s, docsById, activeDocumentId }),
      };
    });

    return moved;
  },

  reorderDocuments: async (nextOrder) => {
    // Sprint 38c — drag-reorder in the workspace sidebar.
    //
    // Guard: only accept an order that's a permutation of the
    // current docOrder. Anything else is a client-side bug (stale
    // closure / off-by-one in the drag handler) and writing it would
    // silently drop rows. Reject early so the caller's try/catch
    // surfaces a toast and we don't fire a 400 round-trip.
    const workspaceId = get().workspaceId;
    if (!workspaceId) return;
    const priorOrder = get().docOrder;
    if (nextOrder.length !== priorOrder.length) {
      throw new Error("reorder_length_mismatch");
    }
    const priorSet = new Set(priorOrder);
    for (const id of nextOrder) {
      if (!priorSet.has(id)) throw new Error("reorder_unknown_id");
    }

    // Optimistic update — write the new order to the store and
    // refresh each row's `position` so any sibling render that
    // reads `position` (e.g. the lazy-fetch path for sibling
    // workspaces) stays consistent.
    set((s) => {
      const docsById = { ...s.docsById };
      for (let i = 0; i < nextOrder.length; i++) {
        const id = nextOrder[i];
        const doc = docsById[id];
        if (doc) docsById[id] = { ...doc, position: i };
      }
      return { docsById, docOrder: nextOrder };
    });

    try {
      await apiFetch(`/workspaces/${workspaceId}/documents/reorder`, {
        method: "PATCH",
        body: JSON.stringify({ documentIds: nextOrder }),
      });
    } catch (err) {
      // Revert to the prior order on failure so the UI matches what
      // the server has actually persisted.
      set((s) => {
        const docsById = { ...s.docsById };
        for (let i = 0; i < priorOrder.length; i++) {
          const id = priorOrder[i];
          const doc = docsById[id];
          if (doc) docsById[id] = { ...doc, position: i };
        }
        return { docsById, docOrder: priorOrder };
      });
      console.error("[document-store] reorderDocuments failed", err);
      throw err;
    }
  },

  setTitle: (title) => {
    const docId = get().activeDocumentId;
    if (!docId) return;
    const doc = get().docsById[docId];
    if (!doc) return;
    set((s) => ({
      docsById: { ...s.docsById, [docId]: { ...doc, title, isDirty: true } },
      title,
    }));
    void get().renameDocument(docId, title);
  },

  markDirty: () => {
    const docId = get().activeDocumentId;
    if (!docId) return;
    const doc = get().docsById[docId];
    if (!doc) return;
    set((s) => ({
      docsById: {
        ...s.docsById,
        [docId]: { ...doc, isDirty: true, saveError: null },
      },
      isDirty: true,
      saveError: null,
    }));

    const existing = saveTimers.get(docId);
    if (existing) clearTimeout(existing);
    saveTimers.set(
      docId,
      setTimeout(() => {
        void get().saveDocument();
      }, SAVE_DEBOUNCE_MS)
    );
  },

  setPendingDocx: (docId, blob) => {
    if (blob) pendingDocxBlobs.set(docId, blob);
    else pendingDocxBlobs.delete(docId);
  },

  loadActiveDocxFile: async () => {
    const docId = get().activeDocumentId;
    if (!docId) return null;
    const doc = get().docsById[docId];
    if (!doc) return null;
    // Freshly-created docs have no storagePath until their first
    // save — caller (doc-panel) falls back to the blank DOCX
    // template.
    if (!doc.storagePath) return null;
    const workspaceId = doc.workspaceId;
    try {
      // Sprint 12.5h: download keyed by docId now (was fileId).
      const bytes = await apiDownloadDocument(workspaceId, doc.id);
      const fileName = `${doc.title || "document"}.docx`;
      return new File([bytes], fileName, {
        type: doc.mimeType,
      });
    } catch (err) {
      console.error("[document-store] loadActiveDocxFile failed", err);
      return null;
    }
  },

  saveDocument: async () => {
    const docId = get().activeDocumentId;
    if (!docId) return;
    const doc = get().docsById[docId];
    if (!doc) return;
    const blob = pendingDocxBlobs.get(docId);
    if (!blob) return; // Nothing to save yet.

    const workspaceId = get().workspaceId;
    if (!workspaceId) return;

    set((s) => ({
      docsById: { ...s.docsById, [docId]: { ...doc, isSaving: true, saveError: null } },
      isSaving: true,
      saveError: null,
    }));

    try {
      const fileName = `${doc.title || "document"}.docx`;
      const docxFile =
        blob instanceof File ? blob : new File([blob], fileName, { type: blob.type });

      // Sprint 12.5h: a single PUT /documents/:docId/content
      // covers both first-save (server allocates fileId +
      // storagePath) and in-place replace cases. Pre-12.5h the
      // store had to branch (apiUploadFile vs apiReplaceFileBody)
      // because the documents row's file_id was a separate
      // creation step. Now the documents row already exists; the
      // PUT handler just rebinds it to fresh GCS bytes.
      const result = await apiReplaceDocumentContent(workspaceId, docId, docxFile, fileName);

      // Server bumps version internally on a content replace; we
      // don't need to optimistically increment here. Re-fetch the
      // single doc to learn the new (fileId, storagePath, version)
      // from the server's authority.
      const refreshed = await apiFetch<DocumentApiShape>(`/documents/${docId}`);

      pendingDocxBlobs.delete(docId);
      set((s) => ({
        docsById: {
          ...s.docsById,
          [docId]: {
            ...s.docsById[docId]!,
            fileId: refreshed.fileId,
            storagePath: refreshed.storagePath,
            sizeBytes: refreshed.sizeBytes,
            version: refreshed.version,
            isDirty: false,
            isSaving: false,
            lastSavedAt: new Date(result.savedAt),
            saveError: null,
            // Sprint 13 (A5): pull through whatever the server now
            // says for last_save_error. Successful saves clear the
            // column, so this typically goes from "non-null" → null
            // and the warning chip disappears.
            lastSaveError: refreshed.lastSaveError ?? null,
          },
        },
        ...(s.activeDocumentId === docId
          ? {
              version: refreshed.version,
              isDirty: false,
              isSaving: false,
              lastSavedAt: new Date(result.savedAt),
              saveError: null,
            }
          : {}),
      }));
    } catch (err) {
      console.error("[document-store] saveDocument failed", err);
      const message = err instanceof Error ? err.message : "Save failed";
      set((s) => ({
        docsById: {
          ...s.docsById,
          [docId]: { ...s.docsById[docId]!, isSaving: false, saveError: message },
        },
        ...(s.activeDocumentId === docId ? { isSaving: false, saveError: message } : {}),
      }));
    }
  },

  reset: () => {
    saveTimers.forEach((t) => clearTimeout(t));
    saveTimers.clear();
    pendingDocxBlobs.clear();
    set({
      workspaceId: null,
      docsById: {},
      docOrder: [],
      activeDocumentId: null,
      isLoaded: false,
      title: "",
      version: 0,
      isDirty: false,
      isSaving: false,
      lastSavedAt: null,
      saveError: null,
    });
  },

  // Legacy no-ops — retained for source compat with callers that
  // haven't yet been refactored off Slate/BCM page settings.
  updateContent: () => {
    /* SuperDoc owns content; ignore */
  },
  setPageSettings: () => {
    /* SuperDoc owns page layout */
  },
  setHeader: () => {
    /* SuperDoc owns headers/footers */
  },
  setFooter: () => {
    /* SuperDoc owns headers/footers */
  },
  setDifferentFirstPage: () => {
    /* SuperDoc owns section settings */
  },
  setDifferentOddEvenPages: () => {
    /* SuperDoc owns section settings */
  },
  resetActiveDocumentToKnownGood: () => {
    /* No-op: SuperDoc re-parses DOCX on each mount */
  },

  loadDocument: async (workspaceId) => {
    await get().loadDocuments(workspaceId);
  },
}));
