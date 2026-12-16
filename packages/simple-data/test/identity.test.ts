import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db.js";
import { resolveIndicatorIdentity } from "../src/identity.js";
import { WORLD_BANK_PROVIDER_ID } from "../src/provider.js";
import { indicators } from "../src/schema.js";
import { RUN_DB_TESTS, TEST_DATABASE_URL } from "./db-test-guard.js";

const UNAMBIGUOUS_CODE = "TEST.IDENTITY.UNIQUE";
const AMBIGUOUS_CODE = "TEST.IDENTITY.SHARED";
const ARCHIVED_ONLY_CODE = "TEST.IDENTITY.ARCHIVED";
const NOT_FOUND_CODE = "TEST.IDENTITY.DOES.NOT.EXIST";

describe.runIf(RUN_DB_TESTS)("resolveIndicatorIdentity", () => {
  const { db, pool } = createDb(TEST_DATABASE_URL);

  beforeAll(async () => {
    const syncedAt = new Date();
    await db
      .insert(indicators)
      .values([
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: UNAMBIGUOUS_CODE,
          name: "Unique indicator",
          unit: "",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: UNAMBIGUOUS_CODE,
          syncedAt,
        },
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: AMBIGUOUS_CODE,
          name: "Shared indicator (WDI)",
          unit: "",
          datasetId: "2",
          datasetName: "World Development Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: AMBIGUOUS_CODE,
          syncedAt,
        },
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: AMBIGUOUS_CODE,
          name: "Shared indicator (WGI)",
          unit: "",
          datasetId: "3",
          datasetName: "Worldwide Governance Indicators",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: true,
          isArchived: false,
          familyStem: AMBIGUOUS_CODE,
          syncedAt,
        },
        {
          providerId: WORLD_BANK_PROVIDER_ID,
          code: ARCHIVED_ONLY_CODE,
          name: "Archived only",
          unit: "",
          datasetId: "57",
          datasetName: "WDI Database Archives",
          nativeFrequency: "A",
          topics: [],
          inDefaultCorpus: false,
          isArchived: true,
          familyStem: ARCHIVED_ONLY_CODE,
          syncedAt,
        },
      ])
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await pool.end();
  });

  it("resolves an unambiguous code to its single source", async () => {
    const result = await resolveIndicatorIdentity(db, UNAMBIGUOUS_CODE);
    expect(result.kind).toBe("resolved");
    if (result.kind === "resolved") {
      expect(result.identity.datasetId).toBe("2");
      expect(result.identity.code).toBe(UNAMBIGUOUS_CODE);
    }
  });

  it("resolves case-insensitively", async () => {
    const result = await resolveIndicatorIdentity(db, UNAMBIGUOUS_CODE.toLowerCase());
    expect(result.kind).toBe("resolved");
  });

  it("refuses to guess when the code exists in more than one source", async () => {
    const result = await resolveIndicatorIdentity(db, AMBIGUOUS_CODE);
    expect(result.kind).toBe("ambiguous");
    if (result.kind === "ambiguous") {
      expect(result.candidates.map((c) => c.datasetId).sort()).toEqual(["2", "3"]);
    }
  });

  it("reports not_found for a code that does not exist", async () => {
    const result = await resolveIndicatorIdentity(db, NOT_FOUND_CODE);
    expect(result.kind).toBe("not_found");
  });

  it("excludes archived-only matches, reporting not_found rather than surfacing dead data", async () => {
    const result = await resolveIndicatorIdentity(db, ARCHIVED_ONLY_CODE);
    expect(result.kind).toBe("not_found");
  });
});
