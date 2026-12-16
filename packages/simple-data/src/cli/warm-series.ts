import { listCountries } from "../countries.js";
import { createDb } from "../db.js";
import { search } from "../search/index.js";
import { defaultPeriodRange, getSeries } from "../series.js";
import { TOP_CONCEPT_SEEDS, warmSeriesCache } from "../sync/warm-series.js";
import { WbClient } from "../wb/client.js";

/**
 * Resumable series-cache pre-warm (closeout brief item 1).
 *
 *   pnpm --filter @simplesurface/simple-data warm:series                 # everything
 *   pnpm --filter @simplesurface/simple-data warm:series -- --source=2   # scope to one source
 *   pnpm --filter @simplesurface/simple-data warm:series -- --skip-top-concepts
 *
 * Two passes: (1) the top-concept seeds across every real country, one
 * batched request per concept — cheap; (2) the default country (IND) across
 * the whole default corpus, one request per indicator, resumable — this is
 * the slow pass, bounded by WB's own ~50-80s/request latency, not by this
 * script.
 */
async function main() {
  const { db, pool } = createDb();
  const wb = new WbClient({ concurrency: 4, maxRetries: 5 });
  const args = process.argv.slice(2);
  const sourceArg = args.find((a) => a.startsWith("--source="));
  const datasetId = sourceArg ? sourceArg.split("=")[1] : undefined;
  const skipTopConcepts = args.includes("--skip-top-concepts");

  if (!skipTopConcepts) {
    console.log(`warming ${TOP_CONCEPT_SEEDS.length} top concepts across every country...`);
    const countries = (await listCountries(db)).map((c) => c.iso3);
    for (const seed of TOP_CONCEPT_SEEDS) {
      const families = await search(db, seed, { countries: ["IND"] });
      const family = families[0];
      const variant = family?.variants[0];
      if (!family || !variant) {
        console.warn(`  no match for seed "${seed}"`);
        continue;
      }
      const { from, to } = defaultPeriodRange(variant.nativeFrequency);
      try {
        await getSeries(
          db,
          wb,
          variant.datasetId,
          variant.code,
          countries,
          from,
          to,
          variant.nativeFrequency
        );
        console.log(`  warmed ${variant.code} ("${seed}") across ${countries.length} countries`);
      } catch (err) {
        console.warn(`  FAILED ${variant.code} ("${seed}"): ${(err as Error).message}`);
      }
    }
  }

  console.log(
    `warming IND across the default corpus${datasetId ? ` (dataset ${datasetId})` : ""}...`
  );
  const result = await warmSeriesCache(db, wb, {
    datasetId,
    onProgress: (done, total, code) => {
      if (done % 25 === 0 || done === total) console.log(`  ${done}/${total} (${code})`);
    },
    onError: (code, err) => console.warn(`  FAILED ${code}: ${(err as Error).message}`),
  });
  console.log(result);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
