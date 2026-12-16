import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createDb } from "../db.js";
import { FredClient } from "../fred/client.js";
import { syncFredCatalog } from "../sync/fred-catalog.js";

/**
 * Resume checkpoint (review, 2026-08-21: "before any long run: make it
 * resumable"). A JSON array of completed release ids, appended to after each
 * release finishes so a crash or a deliberate stop only re-does the
 * in-flight release, not the whole multi-hour walk. Override the path via
 * FRED_SYNC_CHECKPOINT_FILE if running more than one walk concurrently.
 */
const CHECKPOINT_FILE = process.env.FRED_SYNC_CHECKPOINT_FILE ?? ".fred-sync-checkpoint.json";

function loadCheckpoint(): Set<number> {
  if (!existsSync(CHECKPOINT_FILE)) return new Set();
  const ids: number[] = JSON.parse(readFileSync(CHECKPOINT_FILE, "utf8"));
  return new Set(ids);
}

function saveCheckpoint(ids: Set<number>): void {
  writeFileSync(CHECKPOINT_FILE, JSON.stringify([...ids]));
}

async function main() {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) {
    throw new Error("FRED_API_KEY is not set (Secret Manager, or your local .env for a dry run)");
  }
  const { db, pool } = createDb();
  // concurrency: 10 — the RateLimiter (110/min), not this, is what actually
  // protects FRED's ceiling; this only controls how many requests are ever
  // queued waiting for a rate-limiter slot. Measured live: sequential
  // fetching (the default before this fix) ran at ~14 req/min against the
  // 110/min budget — round-trip latency, not the rate limit, was the wall.
  const fred = new FredClient({ apiKey, concurrency: 10 });

  const skipReleaseIds = loadCheckpoint();
  if (skipReleaseIds.size > 0) {
    console.log(`resuming: ${skipReleaseIds.size} releases already completed, skipping them`);
  }
  console.log(
    "syncing FRED catalog (~331 releases, resumable via checkpoint file on interrupt)..."
  );

  const startedAt = Date.now();
  let releasesDone = 0;
  const result = await syncFredCatalog(db, fred, {
    skipReleaseIds,
    onReleaseComplete: (r) => {
      releasesDone++;
      skipReleaseIds.add(r.releaseId);
      saveCheckpoint(skipReleaseIds);
      if (r.admittedCount > 0 || r.archivedCount > 0) {
        const elapsedMin = ((Date.now() - startedAt) / 60_000).toFixed(1);
        const archivedSuffix = r.archivedCount > 0 ? `, ${r.archivedCount} archived` : "";
        console.log(
          `[${releasesDone} done, ${elapsedMin}min] release ${r.releaseId} "${r.releaseName}": ` +
            `${r.candidateCount} candidates -> ${r.admittedCount} admitted${archivedSuffix}`
        );
      }
    },
  });

  console.log({
    releaseCount: result.releaseCount,
    candidateCount: result.candidateCount,
    admittedCount: result.admittedCount,
    archivedCount: result.archivedCount,
  });
  if (result.droppedGeoTableEntries.length > 0) {
    console.warn(
      "geography table entries not found in live FRED tags:",
      result.droppedGeoTableEntries
    );
  }
  if (result.unmappedGeoTags.length > 0) {
    console.log("unmapped geography tags on admitted series (tag: count):");
    for (const { tag, count } of result.unmappedGeoTags) console.log(`  ${tag}: ${count}`);
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
