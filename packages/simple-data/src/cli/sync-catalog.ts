import { createDb } from "../db.js";
import { syncCatalog } from "../sync/catalog.js";
import { WbClient } from "../wb/client.js";

async function main() {
  const { db, pool } = createDb();
  // Lower concurrency + more retries than the WbClient default: live probing on
  // 2026-07-30 showed the WB edge WAF intermittently 502s bursts of concurrent
  // /indicator page requests. See wb/client.ts fetchIndicators() note.
  const wb = new WbClient({ concurrency: 4, maxRetries: 6 });
  console.log("syncing catalog (indicators, sources, countries)...");
  const result = await syncCatalog(db, wb);
  console.log(result);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
