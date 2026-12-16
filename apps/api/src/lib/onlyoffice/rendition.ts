/**
 * Doc-sharing PDF rendition pipeline.
 *
 * OnlyOffice Document Server is one `e2-standard-2` VM, Community
 * Edition, no failover, holding a WebSocket per in-flight document —
 * the same box serving paying customers' live editing. Anonymous
 * share-link viewers must never touch it: a shared link that gets
 * traffic would degrade or kill editing for paying users.
 *
 * So each shared document is converted ONCE, at publish time, to a
 * PDF rendition persisted in GCS. Public viewers are served static
 * bytes from GCS; DS leaves the public perimeter entirely.
 *
 * `docx` / `pptx` — converted via the DS `/converter` endpoint
 * (`convertToPdf`, preview.ts), then the bytes are fetched
 * server-side and written to GCS. The DS response's `fileUrl` points
 * AT the OnlyOffice VM — it is never returned, logged, or handed to
 * a route handler; this module fetches it once and discards it.
 *
 * `pdf` — no conversion. The rendition IS the original object; the
 * existing storage path is returned as-is, bytes are not duplicated.
 *
 * `xlsx` is not a valid input (download-only per product decision)
 * and is excluded at the type level — `RenditionSourceFormat` has no
 * `"xlsx"` member.
 *
 * Conversion failures are NOT retried and the DS timeout is NOT
 * raised (preview.ts's `CONVERT_TIMEOUT_MS`). Publishing is
 * user-initiated; a visible failure is the correct outcome.
 *
 * doc-reader-preview (PR C, C1): the object path is already
 * version-keyed (`v<version>.pdf`), so a share publish and an
 * in-app preview of the same version converge on the SAME GCS
 * object. `convertAndPersist` checks for that object before calling
 * DS — if it's already there, it returns immediately without a
 * second conversion. This is what makes `GET /documents/:id/rendition`
 * (the preview endpoint) cheap to call repeatedly: no new schema, no
 * `documents.rendition_path` column, just an existence check against
 * a path both call sites already compute the same way.
 */

import { convertToPdf, type ConvertibleSourceFormat } from "./preview.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";

export type RenditionSourceFormat = "docx" | "pptx" | "pdf";

export interface BuildPdfRenditionArgs {
  workspaceId: string;
  documentId: string;
  fileId: string;
  version: number;
  fileName: string;
  format: RenditionSourceFormat;
  /** GCS path of the original source object (`documents.storagePath`). */
  sourceStoragePath: string;
}

export interface BuildPdfRenditionResult {
  /** GCS object path. Never a DS-hosted URL. */
  renditionPath: string;
  sizeBytes: number;
}

async function getBucket() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(BUCKET_NAME);
}

function renditionObjectPath(workspaceId: string, documentId: string, version: number): string {
  return `renditions/${workspaceId}/${documentId}/v${version}.pdf`;
}

export async function buildPdfRendition(
  args: BuildPdfRenditionArgs
): Promise<BuildPdfRenditionResult> {
  if (args.format === "pdf") {
    return passthroughPdf(args);
  }
  return convertAndPersist(args);
}

async function passthroughPdf(args: BuildPdfRenditionArgs): Promise<BuildPdfRenditionResult> {
  const bucket = await getBucket();
  const [metadata] = await bucket.file(args.sourceStoragePath).getMetadata();
  return {
    renditionPath: args.sourceStoragePath,
    sizeBytes: Number(metadata.size ?? 0),
  };
}

async function convertAndPersist(args: BuildPdfRenditionArgs): Promise<BuildPdfRenditionResult> {
  const objectPath = renditionObjectPath(args.workspaceId, args.documentId, args.version);
  const bucket = await getBucket();
  const existing = bucket.file(objectPath);
  const [alreadyBuilt] = await existing.exists();
  if (alreadyBuilt) {
    const [metadata] = await existing.getMetadata();
    return { renditionPath: objectPath, sizeBytes: Number(metadata.size ?? 0) };
  }

  // `format` is narrowed to "docx" | "pptx" here — "pdf" returned above.
  const sourceFormat = args.format as ConvertibleSourceFormat;

  const converted = await convertToPdf({
    fileId: args.fileId,
    documentId: args.documentId,
    version: args.version,
    workspaceId: args.workspaceId,
    fileName: args.fileName,
    sourceFormat,
  });

  // `converted.url` is the DS-hosted cache URL — fetched once, here,
  // server-side, and never returned/logged/leaked past this point.
  let response: Response;
  try {
    response = await fetch(converted.url);
  } catch {
    throw new Error("onlyoffice_rendition_fetch_failed");
  }
  if (!response.ok) {
    throw new Error(`onlyoffice_rendition_fetch_http_${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());

  await existing.save(buffer, {
    metadata: { contentType: "application/pdf" },
    resumable: false,
  });

  return { renditionPath: objectPath, sizeBytes: buffer.byteLength };
}
