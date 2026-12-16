/**
 * GCS object-cleanup helpers — the "delete the bytes" side of data
 * deletion (2026-07-03, D1).
 *
 * WHY THIS EXISTS
 * ---------------
 * Erasure (`lib/erase-user.ts`) and the retention sweep
 * (`lib/hard-delete-sweep.ts`) both removed only Postgres ROWS. The
 * underlying files in Google Cloud Storage — uploaded/edited documents
 * and generated/uploaded images — were left orphaned in the bucket
 * forever. DPDP "erase everything" and the retention policy both mean
 * the bytes must go too. This module is the single place that knows how
 * to turn a workspace id / storage path into deleted GCS objects.
 *
 * GCS LAYOUT (mirrors lib/image-storage.ts + routes/documents/index.ts)
 *   - Documents (+ their duplicated-/template-/extracted-region copies):
 *       workspaces/{workspaceId}/...          (documents.storage_path)
 *   - Images (generated + uploaded):
 *       images/{workspaceId}/{imageId}.{ext}
 * Both are keyed by workspace id, so deleting the two prefixes
 * `workspaces/{id}/` and `images/{id}/` removes every user file for a
 * workspace. `marketing/...` (marketing_images) is a PUBLIC admin asset
 * prefix and is deliberately NOT touched here.
 *
 * DESIGN
 *   - Reuses `BUCKET_NAME` + `useGCS` from image-storage.ts so the
 *     env-gating matches every other GCS caller exactly. When GCS is
 *     not configured (local dev), every operation is a no-op — the
 *     callers behave as they did before.
 *   - Lazy `@google-cloud/storage` import: dev paths without GCS never
 *     pay the require cost, matching image-storage.ts.
 *   - BEST-EFFORT by contract. GCS is a non-transactional side effect
 *     that runs AFTER the DB commit; a bucket hiccup must never fail the
 *     compliance-critical DB deletion or block a webhook/cron. Callers
 *     log failures loudly (with the ids/prefixes) so a reconciliation
 *     sweep (`scripts/backfill-orphan-gcs.ts`) can mop up later.
 *   - The storage client is injectable via `deps.bucket` so unit tests
 *     can exercise the branching without a real bucket / network.
 */

import { BUCKET_NAME, useGCS } from "./image-storage.js";

/**
 * The subset of the `@google-cloud/storage` Bucket surface this module
 * uses. Declared structurally so tests can pass a stub and we don't
 * take a type dependency on the (lazily-imported) SDK.
 */
export interface BucketLike {
  deleteFiles(opts: { prefix: string; force?: boolean }): Promise<unknown>;
  file(path: string): {
    delete(opts?: { ignoreNotFound?: boolean }): Promise<unknown>;
  };
}

export interface GcsCleanupDeps {
  /** Injected bucket (tests). When omitted, the real GCS bucket is used. */
  bucket?: BucketLike;
}

/**
 * Resolve the bucket to operate on: the injected stub if provided,
 * otherwise a real GCS Bucket via the lazily-imported SDK. Returns null
 * only when GCS is not configured AND no stub was injected — callers
 * treat null as "skip, no GCS".
 */
async function resolveBucket(deps?: GcsCleanupDeps): Promise<BucketLike | null> {
  if (deps?.bucket) return deps.bucket;
  if (!useGCS) return null;
  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  return storage.bucket(BUCKET_NAME) as unknown as BucketLike;
}

export type DeleteObjectOutcome = "deleted" | "not_found" | "skipped_no_gcs";

/**
 * Delete a single object by its storage path (e.g. a document's
 * `storage_path`). Tolerates a missing object (404 → "not_found") so it
 * is safe to call on rows whose bytes were already removed. No-op
 * ("skipped_no_gcs") when GCS is not configured.
 *
 * Throws only on a genuine, non-404 GCS error — the retention sweep
 * relies on that to keep a row as a retry worklist item.
 */
export async function deleteObjectByPath(
  storagePath: string,
  deps?: GcsCleanupDeps
): Promise<DeleteObjectOutcome> {
  const bucket = await resolveBucket(deps);
  if (!bucket) return "skipped_no_gcs";
  try {
    await bucket.file(storagePath).delete({ ignoreNotFound: false });
    return "deleted";
  } catch (err) {
    if (isNotFound(err)) return "not_found";
    throw err;
  }
}

export interface DeleteWorkspaceObjectsResult {
  ok: string[];
  failed: Array<{ id: string; error: string }>;
}

/**
 * Delete ALL objects belonging to each workspace id, by prefix:
 * `workspaces/{id}/` and `images/{id}/`. Best-effort and per-id
 * isolated — one workspace's failure is collected and does not abort
 * the others, and the function never throws for a single failure.
 * No-op (every id reported ok) when GCS is not configured.
 */
export async function deleteWorkspaceObjects(
  workspaceIds: string[],
  deps?: GcsCleanupDeps
): Promise<DeleteWorkspaceObjectsResult> {
  const result: DeleteWorkspaceObjectsResult = { ok: [], failed: [] };
  if (workspaceIds.length === 0) return result;

  const bucket = await resolveBucket(deps);
  if (!bucket) {
    // No GCS configured (dev): nothing to delete. Report every id ok so
    // callers don't log spurious failures.
    result.ok.push(...workspaceIds);
    return result;
  }

  for (const id of workspaceIds) {
    try {
      // `force: true` keeps deleteFiles from throwing on the first
      // per-object error, deleting as much as possible; it still
      // rejects with an aggregate error if any object failed, which we
      // surface as a per-id failure below.
      await bucket.deleteFiles({ prefix: `workspaces/${id}/`, force: true });
      await bucket.deleteFiles({ prefix: `images/${id}/`, force: true });
      result.ok.push(id);
    } catch (err) {
      result.failed.push({ id, error: errorMessage(err) });
    }
  }
  return result;
}

/**
 * Delete every object under one prefix (a file job's `workspaces/{ws}/file-jobs/{id}/`). Throws on a real GCS error so
 * a caller that keeps its row as the worklist can try again; a no-op when GCS is not configured.
 */
export async function deleteObjectsByPrefix(prefix: string, deps?: GcsCleanupDeps): Promise<void> {
  const bucket = await resolveBucket(deps);
  if (!bucket) return;
  await bucket.deleteFiles({ prefix, force: true });
}

/** True for a GCS "object does not exist" error (HTTP 404). */
function isNotFound(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 404;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return String(err);
  } catch {
    return "unknown error";
  }
}
