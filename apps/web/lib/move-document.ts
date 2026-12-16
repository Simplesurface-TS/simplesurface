"use client";

/**
 * Move a document to another workspace: the sidebar document menu's "Move to…" (Home v3 round 2). It replaces
 * dragging a document onto another workspace in the old sidebar list, and makes the same calls that drop did.
 */

import { apiFetch, type DocumentApiShape } from "./api";
import { useDocumentStore } from "./document-store";
import { useWorkspaceStore } from "./workspace-store";

export const DOCUMENT_MOVED_EVENT = "simplesurface:document-moved";

export interface MovedDocument {
  documentId: string;
  sourceWorkspaceId: string;
  title: string;
}

export interface DocumentMovedEventDetail extends MovedDocument {
  targetWorkspaceId: string;
  document: DocumentApiShape;
}

export async function moveDocumentToWorkspace(
  doc: MovedDocument,
  targetWorkspaceId: string
): Promise<DocumentApiShape | null> {
  if (doc.sourceWorkspaceId === targetWorkspaceId) return null;
  const documentStore = useDocumentStore.getState();
  let moved: DocumentApiShape;
  if (
    documentStore.workspaceId === doc.sourceWorkspaceId &&
    documentStore.docsById[doc.documentId]
  ) {
    // The open workspace: the store drops it from the list, and its tab closes.
    moved = await documentStore.moveDocument(doc.documentId, targetWorkspaceId);
    useWorkspaceStore.getState().closeTab(doc.documentId);
  } else {
    moved = await apiFetch<DocumentApiShape>(`/documents/${doc.documentId}/move`, {
      method: "PATCH",
      body: JSON.stringify({ targetWorkspaceId }),
    });
  }
  const current = useDocumentStore.getState();
  if (current.workspaceId === targetWorkspaceId) await current.loadDocuments(targetWorkspaceId);
  const detail: DocumentMovedEventDetail = { ...doc, targetWorkspaceId, document: moved };
  window.dispatchEvent(new CustomEvent(DOCUMENT_MOVED_EVENT, { detail }));
  return moved;
}
