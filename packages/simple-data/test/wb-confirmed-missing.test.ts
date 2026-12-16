import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { indicators, sources } from "../src/schema.js";
import { syncCatalog } from "../src/sync/catalog.js";
import { warmCoverage } from "../src/sync/coverage.js";
import { WbClient } from "../src/wb/client.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const WB_NOT_FOUND = [
  { message: [{ id: "175", key: "Invalid format", value: "The indicator was not found." }] },
];

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

describe.runIf(RUN_DB_TESTS)("wb_confirmed_missing_at (closeout brief item 4)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, series_cache, user_favourites,
        search_history, indicators, countries, sources RESTART IDENTITY CASCADE
    `);
    await db.insert(sources).values({
      id: "6",
      name: "International Debt Statistics",
      includeByDefault: true,
      nativeFrequency: "A",
      syncedAt: new Date(),
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await db.execute(sql`
      TRUNCATE TABLE observations, indicator_coverage, indicators RESTART IDENTITY CASCADE
    `);
  });

  async function seedIndicator(inDefaultCorpus: boolean) {
    await db.insert(indicators).values({
      providerId: WORLD_BANK_PROVIDER_ID,
      code: "DT.DEAD.CODE",
      name: "A dead IDS indicator",
      datasetId: "6",
      datasetName: "International Debt Statistics",
      nativeFrequency: "A",
      topics: [],
      inDefaultCorpus,
      isArchived: false,
      familyStem: "DT.DEAD",
      syncedAt: new Date(),
    });
  }

  it("marks in_default_corpus false and stamps wb_confirmed_missing_at on a definitive not-found", async () => {
    await seedIndicator(true);
    const wb = new WbClient({
      fetchImpl: (async () => jsonResponse(WB_NOT_FOUND)) as typeof fetch,
      maxRetries: 0,
    });

    const result = await warmCoverage(db, wb, { resumeWithinDays: 0 });
    expect(result.indicatorsMarkedMissing).toBe(1);

    const [row] = await db
      .select({
        inDefaultCorpus: indicators.inDefaultCorpus,
        missingAt: indicators.wbConfirmedMissingAt,
      })
      .from(indicators)
      .where(eq(indicators.code, "DT.DEAD.CODE"));
    expect(row?.inDefaultCorpus).toBe(false);
    expect(row?.missingAt).not.toBeNull();
  });

  it("a previously confirmed-missing indicator is retried, and restored when WB serves it again", async () => {
    await seedIndicator(false);
    await db
      .update(indicators)
      .set({ wbConfirmedMissingAt: new Date("2026-07-01") })
      .where(eq(indicators.code, "DT.DEAD.CODE"));

    const wb = new WbClient({
      fetchImpl: (async () =>
        jsonResponse([
          { page: 1, pages: 1, per_page: "400", total: 1 },
          [
            {
              indicator: { id: "DT.DEAD.CODE", value: "x" },
              country: { id: "India", value: "India" },
              countryiso3code: "IND",
              date: "2023",
              value: 5,
            },
          ],
        ])) as typeof fetch,
      maxRetries: 0,
    });

    // Confirms the item's self-correction claim: an indicator excluded from
    // the default corpus is still selected for warming because it's marked
    // missing, not despite it.
    const result = await warmCoverage(db, wb, { resumeWithinDays: 0 });
    expect(result.indicatorsRestored).toBe(1);

    const [row] = await db
      .select({
        inDefaultCorpus: indicators.inDefaultCorpus,
        missingAt: indicators.wbConfirmedMissingAt,
      })
      .from(indicators)
      .where(eq(indicators.code, "DT.DEAD.CODE"));
    expect(row?.inDefaultCorpus).toBe(true);
    expect(row?.missingAt).toBeNull();
  });

  it("syncCatalog does not resurrect a confirmed-missing indicator's in_default_corpus", async () => {
    await seedIndicator(true);
    await db
      .update(indicators)
      .set({ inDefaultCorpus: false, wbConfirmedMissingAt: new Date("2026-07-01") })
      .where(eq(indicators.code, "DT.DEAD.CODE"));

    // A routine resync sees this exact indicator still catalogued under a
    // default-corpus source (source 6 is includeByDefault) — the sync alone,
    // with no coverage warm involved, must NOT flip in_default_corpus back
    // to true just because source membership says it belongs.
    const wb = new WbClient({
      fetchImpl: (async (input: string | URL) => {
        const url = new URL(input.toString());
        if (url.pathname.includes("/indicator")) {
          return jsonResponse([
            { page: 1, pages: 1, per_page: "500", total: 1 },
            [
              {
                id: "DT.DEAD.CODE",
                name: "A dead IDS indicator",
                source: { id: "6", value: "International Debt Statistics" },
                topics: [],
              },
            ],
          ]);
        }
        if (url.pathname.includes("/source")) {
          return jsonResponse([
            { page: 1, pages: 1, per_page: "100", total: 1 },
            [{ id: "6", name: "International Debt Statistics" }],
          ]);
        }
        return jsonResponse([{ page: 1, pages: 1, per_page: "400", total: 0 }, []]);
      }) as typeof fetch,
      maxRetries: 0,
    });

    await syncCatalog(db, wb);

    const [row] = await db
      .select({ inDefaultCorpus: indicators.inDefaultCorpus })
      .from(indicators)
      .where(eq(indicators.code, "DT.DEAD.CODE"));
    expect(row?.inDefaultCorpus).toBe(false);
  });
});
