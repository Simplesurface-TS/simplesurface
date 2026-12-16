/**
 * A simpledoc's PDF download: its Word file (the same one its DOCX download hands out, moe-next/writers/docx.ts)
 * printed by the OnlyOffice Document Server, the converter that already makes a Word file's PDF for the file card
 * (GET /documents/:id/rendition). So the PDF is the Word file as Word lays it out: its citations and its Sources list.
 *
 * The slide renderer's /pdf is not used: it prints one 1280x720 page per slide and nothing past it, so a document of any
 * length would be cut at its first page.
 *
 * The Word file is not a workspace document, so DS fetches it as the deck review fetches a draft deck
 * (lib/deck-render.ts): saved under the workspace's drafts prefix, served by GET /doc-drafts/:workspaceId/:draftId with
 * a signed token scoped to that one draft for five minutes (routes/deck-drafts.ts), deleted afterwards.
 */
import crypto from "node:crypto";
import { generateDownloadToken } from "./onlyoffice-config.js";
import { convertDocxUrlToPdf } from "./onlyoffice/preview.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** A long simpledoc converts in seconds; past this the analyst is told to try again. */
const CONVERT_TIMEOUT_MS = 60_000;

export const docDraftObjectKey = (workspaceId: string, draftId: string) =>
  `workspaces/${workspaceId}/docs/drafts/${draftId}.docx`;
/** The token's file scope: a simpledoc's draft Word file, never a workspace document or a deck draft. */
export const docDraftTokenScope = (draftId: string) => `doc-draft:${draftId}`;

/** The PDF of a Word file. Throws when DS is not configured, the conversion fails or what comes back is not a PDF. */
export async function docxToPdf(workspaceId: string, docx: Buffer, title: string): Promise<Buffer> {
  const publicApiUrl = process.env.PUBLIC_API_URL;
  if (!publicApiUrl) throw new Error("public_api_url_not_configured");
  const { Storage } = await import("@google-cloud/storage");
  const draftId = crypto.randomUUID();
  const file = new Storage().bucket(BUCKET_NAME).file(docDraftObjectKey(workspaceId, draftId));
  await file.save(docx, { metadata: { contentType: DOCX_MIME }, resumable: false });
  try {
    const token = generateDownloadToken(workspaceId, docDraftTokenScope(draftId), 300);
    const { url } = await convertDocxUrlToPdf({
      sourceUrl: `${publicApiUrl}/doc-drafts/${workspaceId}/${draftId}?token=${encodeURIComponent(token)}`,
      key: `doc_${draftId}`,
      title,
      timeoutMs: CONVERT_TIMEOUT_MS,
    });
    const res = await fetch(url, { signal: AbortSignal.timeout(CONVERT_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`simpledoc pdf download returned ${res.status}`);
    const pdf = Buffer.from(await res.arrayBuffer());
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("not a pdf");
    return pdf;
  } finally {
    await file.delete({ ignoreNotFound: true }).catch(() => undefined);
  }
}
