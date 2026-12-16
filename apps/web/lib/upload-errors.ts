/**
 * What an upload failure says, in plain words. The upload calls in lib/api.ts throw an UploadError whose
 * `message` is already the line to show (never "Failed to fetch", never a server code), so any caller that
 * shows `err.message` is right, and `uploadErrorLine` covers everything else.
 */

import {
  FILE_EXCEEDS_UPLOAD_LIMIT,
  isOverUploadLimit,
  splitByUploadLimit,
  uploadNetworkLine,
  uploadTooBigLine,
} from "@simplesurface/shared";

export class UploadError extends Error {
  constructor(
    readonly kind: "too_big" | "network",
    message: string
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** Throws the too-big line before anything is sent. */
export function assertUploadSize(file: { name: string; size: number }): void {
  if (isOverUploadLimit(file))
    throw new UploadError("too_big", uploadTooBigLine(file.name, file.size));
}

/** `fetch`, with "no response at all" (offline, dropped, Cloud Run's 32 MiB refusal) turned into the plain line. */
export async function uploadFetch(
  input: string,
  init: RequestInit,
  name: string,
  verb: "upload" | "save" = "upload"
): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new UploadError("network", uploadNetworkLine(name, verb));
  }
}

/** A server refusal for size (the API's code, or a 413 from the platform) as the plain too-big line. */
export function isTooBigResponse(status: number, body: { error?: unknown } | null): boolean {
  const code = typeof body?.error === "string" ? body.error : "";
  return status === 413 || code === FILE_EXCEEDS_UPLOAD_LIMIT || /too large/i.test(code);
}

/** The plain line for any upload failure of `file`. */
export function uploadErrorLine(err: unknown, file: { name: string; size: number }): string {
  if (err instanceof UploadError) return err.message;
  const msg = err instanceof Error ? err.message : String(err);
  if (new RegExp(`${FILE_EXCEEDS_UPLOAD_LIMIT}|too large|413`, "i").test(msg))
    return uploadTooBigLine(file.name, file.size);
  if (err instanceof TypeError || /failed to fetch|network/i.test(msg))
    return uploadNetworkLine(file.name);
  return `Couldn't upload ${file.name}. Try again.`;
}

/**
 * The files of a batch that fit, with one line per file that doesn't (hand each to `say`, e.g. a toast).
 * The ones over the limit are never sent.
 */
export function keepUploadable<F extends { name: string; size: number }>(
  files: readonly F[],
  say: (line: string) => void
): F[] {
  const { fit, lines } = splitByUploadLimit(files);
  for (const line of lines) say(line);
  return fit;
}
