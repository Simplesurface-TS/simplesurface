/**
 * The most one uploaded file may be. The API sits on Cloud Run, which refuses any request over 32 MiB before it
 * reaches our server (the browser then sees only "Failed to fetch"), so the limit is 30 MB: a file plus its form
 * envelope always fits. One number for the API's multipart limits and every place the web checks or states it.
 */
export const MAX_UPLOAD_MB = 30;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

/** The API's error code for a file over the limit (the web turns it into a plain line; it is never shown). */
export const FILE_EXCEEDS_UPLOAD_LIMIT = "file_exceeds_upload_limit";

/** "30 MB" — the limit as the app says it. */
export const UPLOAD_LIMIT_TEXT = `${MAX_UPLOAD_MB} MB`;

/** A file size in whole MB, rounded up (a 30.4 MB file must not read as "30 MB" next to a 30 MB limit). */
export function uploadSizeText(bytes: number): string {
  return `${Math.max(1, Math.ceil(bytes / (1024 * 1024)))} MB`;
}

/** Plain words for one file over the limit: "big-report.pdf is 41 MB. Files can be up to 30 MB." */
export function uploadTooBigLine(name: string, bytes: number): string {
  return `${name} is ${uploadSizeText(bytes)}. Files can be up to ${UPLOAD_LIMIT_TEXT}.`;
}

/** Plain words for an upload (or a save) that got no answer from the server: offline, dropped, refused in transit. */
export function uploadNetworkLine(name: string, verb: "upload" | "save" = "upload"): string {
  return `Couldn't ${verb} ${name}. Check your connection and try again.`;
}

/** Whether a file is over the limit. */
export function isOverUploadLimit(file: { size: number }): boolean {
  return file.size > MAX_UPLOAD_BYTES;
}

/** A batch split by the limit: `fit` goes on, `tooBig` is named to the user (one line each, in order). */
export function splitByUploadLimit<F extends { name: string; size: number }>(
  files: readonly F[]
): { fit: F[]; tooBig: F[]; lines: string[] } {
  const fit: F[] = [];
  const tooBig: F[] = [];
  for (const f of files) (isOverUploadLimit(f) ? tooBig : fit).push(f);
  return { fit, tooBig, lines: tooBig.map((f) => uploadTooBigLine(f.name, f.size)) };
}
