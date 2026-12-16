/**
 * Image storage helpers — shared between the upload route and the
 * `generate_image` Moe tool (2026-05-21).
 *
 * Before: `apps/api/src/routes/images/index.ts` owned the GCS upload
 * + the MIME extension helper as private functions. The
 * `generate_image` Moe tool needs the same pieces — refactoring them
 * out keeps "where the bytes go" in one place.
 *
 * Public surface:
 *   - `BUCKET_NAME` + `useGCS` env-driven config (matches the route's
 *     prior local constants verbatim).
 *   - `extForMime(mime)` — return the file extension for the GCS
 *     object name (PNG → "png", JPEG → "jpg", WebP → "webp").
 *   - `uploadImageBytesToGCS(args)` — write a buffer to the workspace's
 *     images path with the right Content-Type. No-op in non-GCS
 *     environments (local dev without the bucket).
 *   - `imageGcsPath(workspaceId, imageId, mime)` — compose the
 *     canonical `images/{workspaceId}/{uuid}.{ext}` storage path.
 *
 * Notes:
 *   - Lazy `@google-cloud/storage` import preserved so dev paths
 *     without GCS configured don't pay the require cost on boot.
 *   - Body validation (size cap, MIME allowlist) stays in the route —
 *     those decisions are per-caller (the analyst upload allows
 *     PNG/JPEG/WebP up to 10MB; image generation produces PNG with
 *     known dimensions and bypasses the multipart layer entirely).
 */

import type { ImageMimeType } from "./image-probe.js";

export const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
export const useGCS = !!process.env.GCS_BUCKET_NAME || !!process.env.K_SERVICE;

export function extForMime(mime: ImageMimeType): string {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  return "webp";
}

export function imageGcsPath(workspaceId: string, imageId: string, mime: ImageMimeType): string {
  return `images/${workspaceId}/${imageId}.${extForMime(mime)}`;
}

export async function uploadImageBytesToGCS(args: {
  gcsPath: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<void> {
  if (!useGCS) {
    // Dev without GCS configured: skip the write. The image row is
    // still inserted in the DB so the FE can resolve the imageId,
    // but the proxy GET will 501 (matches the pre-refactor behavior).
    return;
  }
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(BUCKET_NAME);
  const blob = bucket.file(args.gcsPath);
  await blob.save(args.buffer, {
    metadata: { contentType: args.mimeType },
    resumable: false,
  });
}
