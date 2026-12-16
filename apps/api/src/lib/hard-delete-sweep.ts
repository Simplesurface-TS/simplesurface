/**
 * Shared hard-delete-sweep logic.
 *
 * Permanently removes `documents` rows whose `deleted_at` is older
 * than the cutoff. Two callers share this one implementation:
 *
 *   - POST /admin/hard-delete-sweep        (human admin, Clerk auth + audited)
 *   - POST /internal/hard-delete-sweep     (daily cron, OIDC auth)
 *
 * Keeping the query in one place means the cron and the manual admin
 * path can never drift on cutoff semantics or which rows they touch.
 *
 * Always call with `adminDb` (BYPASSRLS): the cron and the admin act
 * system-wide, with no per-request workspace/org scope to bind RLS
 * to. The documents RLS policy would otherwise block the
 * cross-workspace DELETE.
 *
 * GCS (2026-07-03, D1): each expired document's stored FILE
 * (`storage_path` under `workspaces/{workspaceId}/...`) is deleted from
 * the bucket BEFORE its row is removed. The row acts as the worklist:
 * we only delete a row once its object is gone (or was null / already
 * 404). If an object delete FAILS hard, we KEEP the row so the next
 * sweep retries it — otherwise the bytes would be orphaned forever with
 * no row left to find them. No-op GCS path in dev (behaves as before).
 *
 * Saved copies (LEG1, 30 Oct 2026; the Privacy Policy says they go with the file): since K7 every save of an Office
 * file is its own object under `workspaces/{workspaceId}/file-versions/{docId}/`, and the first save points a
 * file_versions row at the copy as uploaded, which sits outside that folder. Both go with the file: the version paths
 * are read BEFORE the row delete cascades file_versions away, each path outside the folder is deleted (with its
 * thumbnails), then the folder. A path already gone is not an error (the current storage_path is often a version's
 * path too).
 */

import { and, count, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { documents, fileVersions } from "../db/schema.js";
import type { Database } from "../db/index.js";
import {
  deleteObjectByPath as deleteObjectByPathImpl,
  deleteObjectsByPrefix as deleteObjectsByPrefixImpl,
} from "./gcs-cleanup.js";

export interface SweepOptions {
  dryRun: boolean;
  olderThanDays: number;
}

/**
 * Injection seam for the GCS object delete (tests). Defaults to the
 * real helper. Signature mirrors `deleteObjectByPath`.
 */
export interface SweepDeps {
  deleteObjectByPath?: typeof deleteObjectByPathImpl;
  /** The folder beside a file that the Moe bench's slide thumbnails cache in (`<storagePath>.thumbs/`, `<storagePath>.renders/`). */
  deleteObjectsByPrefix?: typeof deleteObjectsByPrefixImpl;
  logger?: { error: (...args: unknown[]) => void };
}

export type SweepResult =
  | { dryRun: true; olderThanDays: number; wouldDelete: number }
  | {
      dryRun: false;
      olderThanDays: number;
      /** Rows deleted (object removed OR object was null/not-found). */
      deleted: number;
      /** Rows RETAINED because their GCS object delete failed hard. */
      retained: number;
    };

export async function runHardDeleteSweep(
  db: Database,
  { dryRun, olderThanDays }: SweepOptions,
  deps?: SweepDeps
): Promise<SweepResult> {
  // Compute the cutoff in SQL (NOW() - make_interval) to avoid
  // clock-drift between the API container and the DB.
  const cutoff = sql`NOW() - make_interval(days => ${olderThanDays})`;
  const expired = and(isNotNull(documents.deletedAt), lt(documents.deletedAt, cutoff));

  if (dryRun) {
    const [{ value }] = (await db
      .select({ value: count() })
      .from(documents)
      .where(expired)) as Array<{ value: number }>;
    return { dryRun: true, olderThanDays, wouldDelete: value };
  }

  // Row-as-worklist: select the expired set (id + storage_path) so we
  // can delete the bytes BEFORE the row, and only remove rows whose
  // object is gone. Index `documents_deleted_at_global_idx`
  // (migration 0022) keeps the WHERE clause cheap.
  const expiredRows = (await db
    .select({
      id: documents.id,
      workspaceId: documents.workspaceId,
      storagePath: documents.storagePath,
    })
    .from(documents)
    .where(expired)) as Array<{ id: string; workspaceId: string; storagePath: string | null }>;

  if (expiredRows.length === 0) {
    // Idempotent: nothing to do on a caught-up DB.
    return { dryRun: false, olderThanDays, deleted: 0, retained: 0 };
  }

  // Every saved copy's path, read now: the row delete below cascades file_versions away.
  const versionRows = (await db
    .select({ documentId: fileVersions.documentId, storagePath: fileVersions.storagePath })
    .from(fileVersions)
    .where(
      inArray(
        fileVersions.documentId,
        expiredRows.map((r) => r.id)
      )
    )) as Array<{ documentId: string; storagePath: string }>;
  const versionPaths = new Map<string, string[]>();
  for (const v of versionRows)
    versionPaths.set(v.documentId, [...(versionPaths.get(v.documentId) ?? []), v.storagePath]);

  const deleteObject = deps?.deleteObjectByPath ?? deleteObjectByPathImpl;
  const deleteByPrefix = deps?.deleteObjectsByPrefix ?? deleteObjectsByPrefixImpl;
  const logger = deps?.logger ?? console;

  const deletableRowIds: string[] = [];
  let retained = 0;

  for (const row of expiredRows) {
    const versions = versionPaths.get(row.id) ?? [];
    if (!row.storagePath && versions.length === 0) {
      // Blank doc that never got an object — nothing to delete in GCS;
      // the row is safe to remove.
      deletableRowIds.push(row.id);
      continue;
    }
    try {
      // "deleted" | "not_found" | "skipped_no_gcs" all mean the bytes
      // are not (or no longer) in the bucket → the row can go. Only a
      // thrown (hard) error keeps the row for a later retry.
      const folder = `workspaces/${row.workspaceId}/file-versions/${row.id}/`;
      const outside = [
        ...new Set([row.storagePath, ...versions].filter((p): p is string => !!p)),
      ].filter((p) => !p.startsWith(folder));
      for (const p of outside) {
        await deleteObject(p);
        // The bench's thumbnails and score renders of the file (evals/bench/thumbnails.ts) go with it.
        await deleteByPrefix(`${p}.thumbs/`);
        await deleteByPrefix(`${p}.renders/`);
      }
      // Every saved copy, and their thumbnails and renders.
      await deleteByPrefix(folder);
      deletableRowIds.push(row.id);
    } catch (err) {
      retained += 1;
      logger.error({
        msg: "hard_delete_sweep_gcs_delete_failed",
        docId: row.id,
        storagePath: row.storagePath,
        error: err instanceof Error ? err.message : String(err),
        hint: "row retained for retry on the next sweep",
      });
    }
  }

  if (deletableRowIds.length === 0) {
    return { dryRun: false, olderThanDays, deleted: 0, retained };
  }

  const removed = await db
    .delete(documents)
    .where(inArray(documents.id, deletableRowIds))
    .returning({ id: documents.id });

  return { dryRun: false, olderThanDays, deleted: removed.length, retained };
}
