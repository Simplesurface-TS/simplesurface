import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { createFavourite, deleteFavourite, listFavourites } from "../src/favourites.js";
import { FRED_PROVIDER_ID, WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { indicators, userFavourites } from "../src/schema.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const USER_A = "test-favourites-user-a";
const USER_B = "test-favourites-user-b";

function newFavourite(label: string) {
  return {
    label,
    indicatorCode: "NY.GDP.MKTP.CD",
    providerId: WORLD_BANK_PROVIDER_ID,
    datasetId: "2",
    iso3List: ["IND"],
    periodStart: "2014",
    periodEnd: "2023",
  };
}

describe.runIf(RUN_DB_TESTS)("favourites (closeout brief item 2 — Saved, built for real)", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    await db.delete(userFavourites).where(eq(userFavourites.userId, USER_A));
    await db.delete(userFavourites).where(eq(userFavourites.userId, USER_B));
    // user_favourites.(provider_id, dataset_id, indicator_code) FK-references
    // indicators (migration 0007, generalizing migration 0004's original
    // (source_id, indicator_code) FK) — the row referenced by `newFavourite`
    // must exist.
    await db
      .insert(indicators)
      .values([
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: "NY.GDP.MKTP.CD",
          name: "GDP (current US$)",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: "NY.GDP.MKTP",
          syncedAt: new Date(),
        },
        {
          providerId: FRED_PROVIDER_ID,
          code: "DEXINUS",
          name: "India / U.S. Foreign Exchange Rate",
          datasetId: "17",
          datasetName: "H.10 Foreign Exchange Rates",
          nativeFrequency: "D",
          dimensions: { iso3: "IND" },
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: "DEXINUS",
          syncedAt: new Date(),
        },
      ])
      .onConflictDoNothing();
  });

  afterEach(async () => {
    await db.delete(userFavourites).where(eq(userFavourites.userId, USER_A));
    await db.delete(userFavourites).where(eq(userFavourites.userId, USER_B));
  });

  afterAll(async () => {
    await pool.end();
  });

  it("persists a favourite and lists it back for that user", async () => {
    const created = await createFavourite(db, USER_A, newFavourite("GDP (India)"));
    expect(created.id).toBeGreaterThan(0);

    const listed = await listFavourites(db, USER_A);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.label).toBe("GDP (India)");
    expect(listed[0]!.iso3List).toEqual(["IND"]);
  });

  it("one user's saves are not visible to another (per-user isolation)", async () => {
    await createFavourite(db, USER_A, newFavourite("A's GDP"));
    await createFavourite(db, USER_B, newFavourite("B's GDP"));

    const aList = await listFavourites(db, USER_A);
    const bList = await listFavourites(db, USER_B);
    expect(aList.map((f) => f.label)).toEqual(["A's GDP"]);
    expect(bList.map((f) => f.label)).toEqual(["B's GDP"]);
  });

  it("removing it works, and it's gone from the list afterward", async () => {
    const created = await createFavourite(db, USER_A, newFavourite("to remove"));
    const deleted = await deleteFavourite(db, USER_A, created.id);
    expect(deleted).toBe(true);

    const listed = await listFavourites(db, USER_A);
    expect(listed).toHaveLength(0);
  });

  it("cannot delete another user's favourite — the row survives and false is returned", async () => {
    const created = await createFavourite(db, USER_A, newFavourite("A's only"));
    const deletedByOther = await deleteFavourite(db, USER_B, created.id);
    expect(deletedByOther).toBe(false);

    const stillThere = await listFavourites(db, USER_A);
    expect(stillThere.map((f) => f.id)).toContain(created.id);
  });

  // Gate 4: `providerId` used to be hardcoded to world-bank on every insert
  // regardless of what the caller passed — a FRED favourite would silently
  // save and list back mislabelled as a WB one.
  it("round-trips the real providerId for a FRED favourite, not a hardcoded default", async () => {
    const created = await createFavourite(db, USER_A, {
      label: "USD/INR",
      indicatorCode: "DEXINUS",
      providerId: FRED_PROVIDER_ID,
      datasetId: "17",
      iso3List: ["IND"],
      periodStart: "2020",
      periodEnd: "2024",
    });
    expect(created.providerId).toBe(FRED_PROVIDER_ID);

    const listed = await listFavourites(db, USER_A);
    expect(listed[0]!.providerId).toBe(FRED_PROVIDER_ID);
  });
});
