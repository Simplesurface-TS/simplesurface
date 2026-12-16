/**
 * One-off script to record real WB API responses as test fixtures, so the test
 * suite can replay them without hitting the network (see brief §7: "Tests must
 * not hit the network"). Run manually:
 *   npx tsx test/fixtures/record-fixtures.ts
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Fixtures above this size are stored gzipped. The indicator catalog is ~15 MB
 * of real WB JSON; uncompressed it dominated repo size and made every clone,
 * CI checkout and push carry it. Keep this in sync with `loadPages` in
 * integration.test.ts, which accepts either form.
 */
const GZIP_ABOVE_BYTES = 2_000_000;

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE = "https://api.worldbank.org/v2";

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(path: string, retries = 5): Promise<[unknown, unknown]> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const bust =
      attempt > 0 ? (path.includes("?") ? `&_bust=${Date.now()}` : `?_bust=${Date.now()}`) : "";
    try {
      const res = await fetch(`${BASE}${path}${bust}`);
      if (!res.ok) throw new Error(`${res.status} on ${path}`);
      return (await res.json()) as [unknown, unknown];
    } catch (err) {
      if (attempt === retries) throw err;
      console.warn(`  retry ${attempt + 1} for ${path}: ${(err as Error).message}`);
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw new Error("unreachable");
}

function save(name: string, data: unknown) {
  const path = join(__dirname, name);
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > GZIP_ABOVE_BYTES) {
    writeFileSync(`${path}.gz`, gzipSync(json, { level: 9 }));
    rmSync(path, { force: true });
    console.log(`saved ${name}.gz`);
    return;
  }
  writeFileSync(path, json);
  console.log(`saved ${name}`);
}

/** Reads a previously-recorded fixture in either form, for resumable runs. */
function loadExisting(name: string): [unknown, unknown][] {
  const path = join(__dirname, name);
  if (existsSync(path)) {
    return JSON.parse(readFileSync(path, "utf8")) as [unknown, unknown][];
  }
  if (existsSync(`${path}.gz`)) {
    return JSON.parse(gunzipSync(readFileSync(`${path}.gz`)).toString("utf8")) as [
      unknown,
      unknown,
    ][];
  }
  return [];
}

/**
 * Records every page of a paginated catalog endpoint as one array of [meta, rows]
 * tuples. Resumable: writes progress after every page, so a mid-run network
 * failure doesn't lose already-recorded pages — rerun the script to continue.
 */
async function recordAllPages(basePath: string, name: string) {
  const pages: [unknown, unknown][] = loadExisting(name);

  if (pages.length === 0) {
    pages.push(await fetchJson(`${basePath}&page=1`));
    save(name, pages);
  }

  const meta = pages[0]![0] as { pages: number };
  for (let page = pages.length + 1; page <= meta.pages; page++) {
    await sleep(150);
    pages.push(await fetchJson(`${basePath}&page=${page}`));
    save(name, pages);
  }
  return pages;
}

async function main() {
  await recordAllPages("/indicator?format=json&per_page=500", "wb-indicators-pages.json");
  await sleep(200);
  await recordAllPages("/source?format=json&per_page=100", "wb-sources-pages.json");
  await sleep(200);
  await recordAllPages("/country?format=json&per_page=400", "wb-countries-pages.json");

  await sleep(200);
  const gdpIndiaSeries = await fetchJson(
    "/country/IND/indicator/NY.GDP.MKTP.CD?format=json&date=2020:2023&per_page=200&page=1"
  );
  save("wb-gdp-india-series.json", gdpIndiaSeries);

  await sleep(200);
  const emptySeries = await fetchJson(
    "/country/IND/indicator/EG.GDP.PUSE.KO.87?format=json&date=2099:2100&per_page=200&page=1"
  );
  save("wb-empty-series.json", emptySeries);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
