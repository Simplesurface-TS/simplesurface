/**
 * pnpm api backfill:pptx-themes            (dry-run, report only)
 * pnpm api backfill:pptx-themes -- --apply (rewrite the broken objects)
 *
 * One-time repair for .pptx objects already in GCS that OnlyOffice
 * Document Server wrote before the save-callback normaliser landed.
 *
 * WHY IT EXISTS
 *   DS never gives the notes master its own theme part, so PowerPoint
 *   refuses every .pptx it produced — see
 *   src/lib/onlyoffice/normalize-pptx.ts for the two failure shapes and
 *   why the fix lives in the save callback. That fix is FORWARD ONLY:
 *   it repairs bytes on their way into storage, so decks saved before
 *   the deploy stay broken until this sweep rewrites them.
 *
 * WHAT IT DOES
 *   - Selects every `documents` row whose title ends `.pptx` and which
 *     has a storagePath.
 *   - Downloads each object, runs the SAME normaliser the save callback
 *     uses, and reports which ones are defective.
 *   - With `--apply`, writes the repaired bytes back to the same object
 *     path and bumps `documents.version` so the DS editor cache key
 *     moves and clients re-fetch rather than serving a stale copy.
 *
 * SAFETY
 *   - DRY-RUN BY DEFAULT: prints what it WOULD rewrite and exits.
 *   - Only rewrites objects the normaliser reports as DEFECTIVE. A
 *     healthy file is returned byte-identical by the normaliser and is
 *     skipped without a write.
 *   - Never deletes. The rewrite is same-path, and the content is the
 *     original package plus one added theme part.
 *   - Idempotent: re-running after an --apply finds nothing.
 *   - Per-document failures are collected and reported, never fatal —
 *     one unreadable object must not strand the rest of the sweep.
 *
 * ENV
 *   Needs GCS configured (GCS_BUCKET_NAME) and DB access
 *   (DATABASE_URL / MIGRATIONS_DATABASE_URL via adminDb). Exits 0 with
 *   a notice when GCS is not configured.
 *
 * Exit codes: 0 success (report or apply), 1 on a thrown error.
 */

import "dotenv/config";
import { and, eq, isNotNull, like, sql } from "drizzle-orm";

import { adminDb } from "../src/db/index.js";
import { documents } from "../src/db/schema.js";
import { BUCKET_NAME, useGCS } from "../src/lib/image-storage.js";
import {
  normalizePptxMasterThemes,
  type MasterThemeDefect,
} from "../src/lib/onlyoffice/normalize-pptx.js";

const APPLY = process.argv.includes("--apply");

interface Repaired {
  id: string;
  title: string;
  storagePath: string;
  defects: MasterThemeDefect[];
  addedParts: string[];
  bytesBefore: number;
  bytesAfter: number;
}

async function main(): Promise<void> {
  if (!useGCS) {
    console.log("GCS is not configured — nothing to sweep.");
    return;
  }

  const { Storage } = await import("@google-cloud/storage");
  const bucket = new Storage().bucket(BUCKET_NAME);

  const rows = await adminDb
    .select({
      id: documents.id,
      title: documents.title,
      storagePath: documents.storagePath,
    })
    .from(documents)
    .where(and(isNotNull(documents.storagePath), like(documents.title, "%.pptx")));

  console.log(`Scanning ${rows.length} .pptx document(s) in ${BUCKET_NAME}…`);

  const repaired: Repaired[] = [];
  const healthy: string[] = [];
  const failed: { id: string; storagePath: string; error: string }[] = [];

  for (const row of rows) {
    const storagePath = row.storagePath!;
    try {
      const [buffer] = await bucket.file(storagePath).download();
      const result = normalizePptxMasterThemes(buffer);

      if (result.defects.length === 0) {
        healthy.push(row.id);
        continue;
      }

      repaired.push({
        id: row.id,
        title: row.title,
        storagePath,
        defects: result.defects,
        addedParts: result.addedParts,
        bytesBefore: buffer.length,
        bytesAfter: result.bytes.length,
      });

      if (APPLY) {
        await bucket.file(storagePath).save(result.bytes, {
          contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          resumable: false,
        });
        // Bump the version so the DS editor cache key moves and any
        // client holding the broken copy re-fetches.
        await adminDb
          .update(documents)
          .set({
            sizeBytes: result.bytes.length,
            version: sql`${documents.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(documents.id, row.id));
      }
    } catch (err) {
      failed.push({
        id: row.id,
        storagePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  console.log("");
  console.log(`  already correct : ${healthy.length}`);
  console.log(`  ${APPLY ? "repaired      " : "would repair  "} : ${repaired.length}`);
  console.log(`  failed          : ${failed.length}`);

  for (const item of repaired) {
    const kinds = item.defects.map((d) => d.kind).join(", ");
    console.log(
      `    ${item.storagePath}  [${kinds}]  +${item.addedParts.join(", ")}  ` +
        `${item.bytesBefore} -> ${item.bytesAfter} bytes`
    );
  }
  for (const item of failed) {
    console.log(`    FAILED ${item.storagePath}: ${item.error}`);
  }

  if (!APPLY && repaired.length > 0) {
    console.log("");
    console.log("Dry run. Re-run with `-- --apply` to rewrite these objects.");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
