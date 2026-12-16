"use client";

/**
 * Files from the analyst's computer into the open workspace: the empty document panel's "Import from your
 * computer" (picked or dropped anywhere on the panel) and files dropped on the sidebar all come through here.
 *
 * Same path the panel always used (S4 D12): each file goes through the document store, so it appears in the
 * sidebar at once; the last one that landed opens in a tab (an upload that only adds a sidebar row looks like
 * nothing happened); a toast names it, and says how many didn't make it. The canvas keeps its own drop, which
 * also turns CSVs and images into canvas blocks.
 */

import { toast } from "@simplesurface/ui";
import { useDocumentStore } from "./document-store";
import { UploadError, keepUploadable } from "./upload-errors";
import { useWorkspaceStore } from "./workspace-store";

/** What the picker and the drop zones take. */
export const WORKSPACE_UPLOAD_ACCEPT =
  ".pdf,.docx,.xlsx,.pptx,.csv,.png,.jpg,.jpeg,.svg,.webp,.gif";

export const UPLOAD_COPY = {
  acceptedTypes: "PDF, DOCX, XLSX, PPTX, CSV or an image",
  wrongKind: (name: string) =>
    `${name} can't be added here. Use PDF, DOCX, XLSX, PPTX, CSV or an image.`,
  someFailed: (failed: number, total: number) => `${failed} of ${total} files didn't upload.`,
  uploadedOne: (name: string) => `${name} uploaded`,
  uploadedMany: (n: number) => `${n} files uploaded`,
  /** Review S-5 — dropped while another upload or a new document was still on its way. */
  queued: (names: readonly string[]) =>
    `${names.join(", ")} will upload when the current one finishes.`,
} as const;

const ACCEPTED = new Set(WORKSPACE_UPLOAD_ACCEPT.split(","));

/** A dropped file skips the picker's `accept`, so the same list is checked here. */
export function isAcceptedUpload(file: File): boolean {
  const dot = file.name.lastIndexOf(".");
  return dot >= 0 && ACCEPTED.has(file.name.slice(dot).toLowerCase());
}

/** Uploads in flight or waiting, across the panel and the sidebar. */
let pending = 0;
let chain: Promise<void> = Promise.resolve();

/**
 * Review S-5 — files dropped while an upload is still going wait their turn (the panel and the sidebar share
 * one queue), and a toast names them, instead of being dropped silently. Resolves when these files are done.
 */
export function uploadFilesToWorkspace(
  files: readonly File[],
  workspaceId?: string | null
): Promise<void> {
  // A file over the limit is never sent: each one is named, the rest go on.
  const accepted = keepUploadable(files.filter(isAcceptedUpload), toast);
  for (const file of files) if (!isAcceptedUpload(file)) toast(UPLOAD_COPY.wrongKind(file.name));
  if (accepted.length === 0) return Promise.resolve();
  if (pending > 0) toast(UPLOAD_COPY.queued(accepted.map((f) => f.name)));
  pending += 1;
  const run = chain
    .then(() => uploadNow(accepted, workspaceId ?? null))
    .finally(() => {
      pending -= 1;
    });
  chain = run.catch(() => {});
  return run;
}

/** How long a drop waits for the workspace's documents to load (a brand-new workspace's first moments). */
export const STORE_READY_WAIT_MS = 15_000;

/**
 * Review N-8 — a drop in the first moments of a workspace, before its documents have loaded, found the document
 * store still empty (or on the previous workspace) and reported "1 of 1 files didn't upload" without trying.
 * Wait for the store to be on this workspace first.
 */
function documentStoreReadyFor(workspaceId: string): Promise<boolean> {
  if (useDocumentStore.getState().workspaceId === workspaceId) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve(useDocumentStore.getState().workspaceId === workspaceId);
    }, STORE_READY_WAIT_MS);
    const stop = useDocumentStore.subscribe((s) => {
      if (s.workspaceId !== workspaceId) return;
      clearTimeout(timer);
      stop();
      resolve(true);
    });
  });
}

async function uploadNow(accepted: readonly File[], workspaceId: string | null): Promise<void> {
  if (workspaceId && !(await documentStoreReadyFor(workspaceId))) {
    toast(UPLOAD_COPY.someFailed(accepted.length, accepted.length));
    return;
  }
  let failed = 0;
  let landed: { id: string; name: string } | null = null;
  for (const file of accepted) {
    const id = await useDocumentStore
      .getState()
      .uploadFile(file)
      .catch((err) => {
        // The size and connection lines name the file; anything else is counted in the summary below.
        if (err instanceof UploadError) toast(err.message);
        return null;
      });
    if (id) landed = { id, name: file.name };
    else failed++;
  }
  if (failed) toast(UPLOAD_COPY.someFailed(failed, accepted.length));
  if (!landed) return;
  useWorkspaceStore.getState().setDocPanelOpen(true);
  // uploadFile only makes an editable format active, so a PDF would otherwise never reach a tab.
  await useDocumentStore.getState().openCreatedDocument(landed.id);
  const uploaded = accepted.length - failed;
  toast(uploaded === 1 ? UPLOAD_COPY.uploadedOne(landed.name) : UPLOAD_COPY.uploadedMany(uploaded));
}
