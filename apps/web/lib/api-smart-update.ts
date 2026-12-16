/**
 * The chat's /word client call (the DOCX file made from a simpledoc). Kept out of `api.ts` on purpose.
 */
import { apiFetch } from "@/lib/api";

/** The Word file made from a simple.doc. */
export function apiExportDocx(
  documentId: string
): Promise<{ documentId: string; fileName: string }> {
  return apiFetch<{ documentId: string; fileName: string }>(
    `/documents/${encodeURIComponent(documentId)}/export/docx`,
    { method: "POST" }
  );
}
