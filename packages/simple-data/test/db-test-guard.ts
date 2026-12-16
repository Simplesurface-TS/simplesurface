/**
 * Shared gate for this package's DB-backed integration tests. Skipped when
 * no Postgres is provisioned — Cloud Build's quality-gates step has none,
 * and an unguarded connect there fails the whole deploy with ECONNREFUSED.
 * Matches the apps/api RLS-test pattern (`describe.runIf` on an explicit env
 * var). To run these locally:
 *   TEST_DATABASE_URL=postgresql://postgres@localhost:5432/databank_test pnpm test
 *
 * Was copy-pasted across ~10 files before Gate 1 review (2026-08-21) flagged the
 * duplication and a real risk in it: `describe.runIf(RUN_DB_TESTS)` treats a
 * missing `TEST_DATABASE_URL` as "skip quietly", which is indistinguishable
 * from every test passing. CI's db-tests job (see .github/workflows/ci.yml)
 * always sets `TEST_DATABASE_URL`, so this suite runs there today — but that
 * protection was circumstantial, not structural, and this repo has already
 * lost DB-test coverage silently once before (Turbo's strict envMode
 * stripping an undeclared var). `SIMPLE_DATA_REQUIRE_DB=1` makes a missing
 * `TEST_DATABASE_URL` a hard failure instead of a silent skip; CI sets it,
 * local runs don't, so local behaviour (skip when no Postgres) is unchanged.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://postgres@localhost:5432/databank_test";

const hasTestDatabaseUrl =
  typeof process.env.TEST_DATABASE_URL === "string" && process.env.TEST_DATABASE_URL.length > 0;

if (process.env.SIMPLE_DATA_REQUIRE_DB === "1" && !hasTestDatabaseUrl) {
  throw new Error(
    "SIMPLE_DATA_REQUIRE_DB=1 but TEST_DATABASE_URL is unset — the DB-backed suite " +
      "would otherwise skip silently and this job would report green. Set " +
      "TEST_DATABASE_URL, or unset SIMPLE_DATA_REQUIRE_DB for a deliberate local skip."
  );
}

export const RUN_DB_TESTS = hasTestDatabaseUrl && process.env.SKIP_DB_TESTS !== "1";
