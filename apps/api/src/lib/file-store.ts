/**
 * Where an uploaded file's bytes live: the GCS bucket in every deployed environment, a local folder in local dev.
 *
 * Deployed (Cloud Run sets K_SERVICE) or GCS_BUCKET_NAME set → GCS, exactly as before. Otherwise (local dev, where
 * no bucket is configured) the bytes go to LOCAL_FILE_STORE_DIR, by default `.local-files/` at the repo root
 * (gitignored), so an uploaded file can be opened and read by Moe locally too. The local folder is never used on
 * Cloud Run: K_SERVICE always selects GCS.
 */
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BUCKET_NAME = () => process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";

/** True when files live in GCS (any deployed environment). Read per call so tests can switch it. */
export const fileStoreUsesGCS = () => !!process.env.GCS_BUCKET_NAME || !!process.env.K_SERVICE;

/** True when files live in the local folder (local dev only; never on Cloud Run). */
export const fileStoreIsLocal = () => !fileStoreUsesGCS();

// This file sits at apps/api/{src,dist}/lib/, four levels below the repo root.
const DEFAULT_LOCAL_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../.local-files"
);

function localRoot(): string {
  return path.resolve(process.env.LOCAL_FILE_STORE_DIR || DEFAULT_LOCAL_DIR);
}

/** The local file for a storage path, or null when the path would leave the store folder (a name like "../x"). */
export function localPathFor(storagePath: string): string | null {
  const root = localRoot();
  const full = path.resolve(root, storagePath);
  return full.startsWith(root + path.sep) ? full : null;
}

async function gcsFile(storagePath: string) {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(BUCKET_NAME()).file(storagePath);
}

/** Stores a whole file. */
export async function putFile(storagePath: string, bytes: Buffer, mimeType: string): Promise<void> {
  if (fileStoreUsesGCS()) {
    const blob = await gcsFile(storagePath);
    await blob.save(bytes, { metadata: { contentType: mimeType }, resumable: false });
    return;
  }
  const full = localPathFor(storagePath);
  if (!full) throw new Error("file_store_bad_path");
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, bytes);
}

/** Reads a whole file; null when it is not stored. */
export async function getFile(storagePath: string): Promise<Buffer | null> {
  if (fileStoreUsesGCS()) {
    const file = await gcsFile(storagePath);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [buffer] = await file.download();
    return buffer;
  }
  const full = localPathFor(storagePath);
  if (!full) return null;
  try {
    return await readFile(full);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Size in bytes of a locally stored file; null when it is not stored. Local store only. */
export async function localFileSize(storagePath: string): Promise<number | null> {
  const full = localPathFor(storagePath);
  if (!full) return null;
  try {
    return (await stat(full)).size;
  } catch {
    return null;
  }
}

/** Removes every file under a folder prefix (ending in "/"); nothing there is no error. */
export async function deleteFilesByPrefix(prefix: string): Promise<void> {
  if (!prefix.endsWith("/")) throw new Error("file_store_prefix_without_slash");
  if (fileStoreUsesGCS()) {
    const { Storage } = await import("@google-cloud/storage");
    await new Storage().bucket(BUCKET_NAME()).deleteFiles({ prefix, force: true });
    return;
  }
  const full = localPathFor(prefix);
  if (!full) throw new Error("file_store_bad_path");
  await rm(full, { recursive: true, force: true });
}

/** Deletes one stored file; a file that is not there is no error. */
export async function deleteFile(storagePath: string): Promise<void> {
  if (fileStoreUsesGCS()) {
    const file = await gcsFile(storagePath);
    await file.delete({ ignoreNotFound: true });
    return;
  }
  const full = localPathFor(storagePath);
  if (!full) throw new Error("file_store_bad_path");
  await rm(full, { force: true });
}
