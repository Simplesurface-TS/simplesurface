/**
 * Home v3 — which files the Home box takes, and plain words when one can't
 * be used. Checked when a file is picked, dropped or pasted, and again before
 * Home creates anything, so a bad file never leaves an empty workspace behind.
 */

import { readableUploadMimeType } from "@simplesurface/shared";
import { MOE_MAX_UPLOAD_BYTES } from "@/components/workspace/moe-file-chips";
import { UploadError } from "@/lib/upload-errors";
import { HOME_FILE_COPY } from "./home-copy";

/** Images still upload into the new workspace (the old dashboard allowed them); Moe reads the rest. */
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "svg"];

const ext = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

export const isImageFile = (name: string) => IMAGE_EXTENSIONS.includes(ext(name));

/** Plain words for why Home can't take this file, or null when it can. */
export function homeFileProblem(file: Pick<File, "name" | "size">): string | null {
  if (readableUploadMimeType(file.name) === null && !isImageFile(file.name))
    return HOME_FILE_COPY.wrongKind(file.name);
  if (file.size > MOE_MAX_UPLOAD_BYTES) return HOME_FILE_COPY.tooBig(file.name, file.size);
  return null;
}

/** A failed upload that is worth one more try (not a size or type refusal). */
export function isRetryableUploadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof UploadError) return err.kind === "network";
  return !/upload_limit|too large|413|file_type_not_allowed|415/i.test(msg);
}

/** Plain words for a failed upload: never the server's code or the browser's "Failed to fetch". */
export function uploadProblem(name: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof UploadError) return err.message;
  if (/upload_limit|too large|413/i.test(msg)) return HOME_FILE_COPY.tooBig(name);
  if (/file_type_not_allowed|415/i.test(msg)) return HOME_FILE_COPY.wrongKind(name);
  if (err instanceof TypeError || /failed to fetch|network/i.test(msg))
    return HOME_FILE_COPY.offline(name);
  return HOME_FILE_COPY.failed(name);
}
