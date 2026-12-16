/**
 * pnpm api backfill:orphan-gcs            (dry-run, report only)
 * pnpm api backfill:orphan-gcs -- --apply (actually delete orphans)
 *
 * One-time reconciliation sweep for GCS objects orphaned by PAST
 * account-erasures / retention-sweeps that removed DB rows but not the
 * underlying files (the gap D1 fixes going forward). Also mops up any
 * object left behind by a best-effort post-commit GCS delete that
 * failed silently.
 *
 * WHAT IT DOES
 *   - Lists every object under the two USER-DATA prefixes:
 *       workspaces/{workspaceId}/...
 *       images/{workspaceId}/...
 *   - Extracts the {workspaceId} segment from each object path.
 *   - Groups objects by workspace id and checks whether a LIVE
 *     `workspaces` row still exists for that id.
 *   - Objects whose workspace id has NO live row are ORPHANS.
 *
 * SAFETY (this deletes user files — guard rails matter)
 *   - DRY-RUN BY DEFAULT: prints what it WOULD delete and exits. It
 *     only deletes when invoked with an explicit `--apply` flag.
 *   - Never touches the `marketing/...` prefix (public admin assets,
 *     not user data) — it isn't even listed.
 *   - Refuses to treat a non-UUID / unpar-seable prefix segment as an
 *     orphan (skips it and reports it under `skipped`), so a stray
 *     top-level object can't be mass-deleted by accident.
 *   - NOT run automatically. Human-invoked, guarded, and idempotent
 *     (re-running after an --apply finds nothing new).
 *
 * ENV
 *   - Needs GCS configured (GCS_BUCKET_NAME) and DB access
 *     (DATABASE_URL / MIGRATIONS_DATABASE_URL via adminDb). If GCS is
 *     not configured it prints a notice and exits 0 (nothing to sweep).
 *
 * Exit codes: 0 success (report or apply), 1 on a thrown error.
 */

import "dotenv/config";
import { sql } from "drizzle-orm";
import { adminDb } from "../src/db/index.js";
import { BUCKET_NAME, useGCS } from "../src/lib/image-storage.js";
import { deleteWorkspaceObjects } from "../src/lib/gcs-cleanup.js";

/** The two user-data prefixes. `marketing/` is intentionally excluded. */
const USER_DATA_PREFIXES = ["workspaces/", "images/"] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GcsFileLike {
  name: string;
}

/**
 * Pull the workspace-id segment out of an object path:
 *   workspaces/{id}/rest...  → {id}
 *   images/{id}/rest...      → {id}
 * Returns null when the path has no id segment (e.g. a bare prefix marker).
 */
function workspaceIdFromPath(path: string): string | null {
  const parts = path.split("/");
  if (parts.length < 2) return null;
  const id = parts[1];
  return id.length > 0 ? id : null;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");

  if (!useGCS) {
    console.log(
      JSON.stringify({
        msg: "backfill_orphan_gcs_skipped",
        reason: "GCS not configured (no GCS_BUCKET_NAME / K_SERVICE) — nothing to sweep",
      })
    );
    return;
  }

  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucket = storage.bucket(BUCKET_NAME);

  // Collect the distinct workspace ids that have objects under either
  // user-data prefix, plus any un-parseable paths we deliberately skip.
  const idsWithObjects = new Set<string>();
  const skipped: string[] = [];

  for (const prefix of USER_DATA_PREFIXES) {
    const [files] = (await bucket.getFiles({ prefix })) as unknown as [GcsFileLike[]];
    for (const f of files) {
      const id = workspaceIdFromPath(f.name);
      if (!id) {
        skipped.push(f.name);
        continue;
      }
      if (!UUID_RE.test(id)) {
        // Defensive: never treat a non-UUID segment as a deletable
        // workspace — it could be an unexpected top-level object.
        skipped.push(f.name);
        continue;
      }
      idsWithObjects.add(id);
    }
  }

  const allIds = [...idsWithObjects];

  // Which of these workspace ids still have a LIVE row?
  const liveIds = new Set<string>();
  if (allIds.length > 0) {
    const idList = sql.join(
      allIds.map((id) => sql`${id}`),
      sql`, `
    );
    const rows = (await adminDb.execute(
      sql`SELECT id::text AS id FROM workspaces WHERE id IN (${idList})`
    )) as unknown as Array<{ id: string }>;
    for (const r of rows) liveIds.add(r.id);
  }

  const orphanIds = allIds.filter((id) => !liveIds.has(id));

  console.log(
    JSON.stringify({
      msg: "backfill_orphan_gcs_report",
      bucket: BUCKET_NAME,
      apply,
      workspaceIdsWithObjects: allIds.length,
      liveWorkspaceIds: liveIds.size,
      orphanWorkspaceIds: orphanIds.length,
      orphanIds,
      skippedNonUuidPaths: skipped.length,
      skippedSample: skipped.slice(0, 20),
    })
  );

  if (orphanIds.length === 0) {
    console.log("backfill:orphan-gcs — no orphaned objects found. Nothing to do.");
    return;
  }

  if (!apply) {
    console.log(
      `backfill:orphan-gcs — DRY RUN. Would delete objects for ${orphanIds.length} orphaned workspace id(s) ` +
        `under prefixes workspaces/{id}/ and images/{id}/. Re-run with --apply to delete.`
    );
    return;
  }

  // --apply: delete the orphans' objects best-effort (reuses the same
  // helper erasure uses, so behaviour is identical).
  const result = await deleteWorkspaceObjects(orphanIds);
  console.log(
    JSON.stringify({
      msg: "backfill_orphan_gcs_applied",
      deletedWorkspaceIds: result.ok.length,
      failed: result.failed,
    })
  );
  if (result.failed.length > 0) {
    console.error(
      `backfill:orphan-gcs — ${result.failed.length} workspace id(s) failed to fully delete; see failed[] above. Re-run to retry.`
    );
  } else {
    console.log(
      `backfill:orphan-gcs — deleted objects for ${result.ok.length} orphaned workspace(s).`
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("backfill:orphan-gcs failed:", err);
    process.exit(1);
  });
