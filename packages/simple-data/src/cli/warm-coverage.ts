import { createDb } from "../db.js";
import { warmCoverage } from "../sync/coverage.js";
import { WbClient } from "../wb/client.js";

async function main() {
  const { db, pool } = createDb();
  const wb = new WbClient({ maxRetries: 5 });
  console.log("warming coverage over default-corpus indicators...");
  const result = await warmCoverage(db, wb, {
    onProgress: (done, total, code) => {
      if (done % 50 === 0 || done === total) {
        console.log(`  ${done}/${total} (${code})`);
      }
    },
    onError: (code, err) => {
      console.warn(`  FAILED ${code}: ${(err as Error).message}`);
    },
  });
  console.log(result);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
