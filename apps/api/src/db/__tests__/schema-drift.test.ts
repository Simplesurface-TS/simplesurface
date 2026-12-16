/**
 * Schema-drift guard (repo-review E4, 2026-07-02; approach OK'd by
 * Joshua before build).
 *
 * DB truth is the hand-written SQL migration history; both Drizzle
 * "schemas" (apps/api/src/db/schema.ts + packages/knowledge/src/
 * schema.ts) are hand-maintained MIRRORS with nothing keeping them
 * honest. That already produced one near-miss: mirror comments claimed
 * skill_runs + workspace_model_overrides were dropped when both are
 * live and load-bearing for DPDP erasure (fixed in PR #547).
 *
 * This spec runs in CI's db-tests job, where the full migration
 * history has just been replayed into an ephemeral Postgres — the one
 * place the REAL schema is cheaply observable. It asserts, against
 * information_schema:
 *
 *   1. every mirrored table exists in the database;
 *   2. every mirrored column exists on its table, with a coarse type
 *      match and (when the mirror claims NOT NULL) real NOT NULL;
 *   3. every database table is either mirrored or on the explicit
 *      UNMIRRORED_TABLES allowlist below — an unmirrored table must be
 *      a documented decision, never an accident.
 *
 * Deliberately NOT checked (v1 keeps false positives at zero): DB
 * columns absent from the mirror (legacy columns may outlive their
 * mirror on purpose), indexes/constraints beyond NOT NULL, defaults.
 *
 * DB-backed (skips without DATABASE_URL; executes in CI's db-tests
 * job via MIGRATIONS_DATABASE_URL, same as the RLS suites).
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as apiSchema from "../schema.js";
import * as knowledgeSchema from "@simplesurface/knowledge";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Live database tables that intentionally have NO Drizzle mirror.
 * Every entry needs a reason — this list is what makes "unmirrored"
 * a decision instead of an accident.
 */
const UNMIRRORED_TABLES = new Map<string, string>([
  [
    "skill_runs",
    "PR-DEL removed the skills system's code + mirror but never dropped the table; " +
      "rows are per-user data deleted by the DPDP erasure engine (lib/erase-user.ts).",
  ],
  [
    "workspace_model_overrides",
    "Same PR-DEL history as skill_runs — live, unmirrored, erase-user deletes its rows.",
  ],
]);

/** Collect every PgTable exported by the two mirror modules, deduped by DB name. */
function mirroredTables(): Map<string, PgTable> {
  const tables = new Map<string, PgTable>();
  for (const mod of [apiSchema, knowledgeSchema]) {
    for (const value of Object.values(mod)) {
      if (is(value, PgTable)) {
        tables.set(getTableConfig(value).name, value);
      }
    }
  }
  return tables;
}

/**
 * Coarse normalization from a Drizzle column's getSQLType() to
 * information_schema.columns.data_type. Returns null for types we
 * don't confidently map — those columns still get existence +
 * nullability checks, just not the type comparison.
 */
function expectedDataType(sqlType: string): string | null {
  const base = sqlType
    .toLowerCase()
    .replace(/\(.*\)/, "")
    .trim();
  if (base.endsWith("[]")) return "ARRAY";
  const map: Record<string, string> = {
    uuid: "uuid",
    text: "text",
    varchar: "character varying",
    char: "character",
    boolean: "boolean",
    integer: "integer",
    serial: "integer",
    smallint: "smallint",
    bigint: "bigint",
    bigserial: "bigint",
    numeric: "numeric",
    real: "real",
    "double precision": "double precision",
    jsonb: "jsonb",
    json: "json",
    date: "date",
    timestamp: "timestamp without time zone",
    "timestamp with time zone": "timestamp with time zone",
    "timestamp without time zone": "timestamp without time zone",
  };
  return map[base] ?? null;
}

describe.runIf(RUN)("schema drift — migrations vs Drizzle mirrors (E4)", () => {
  const sql = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });

  afterAll(async () => {
    await sql.end();
  });

  it("every mirrored table and column exists in the migrated database", async () => {
    const dbColumns = await sql<
      { table_name: string; column_name: string; is_nullable: string; data_type: string }[]
    >`
      SELECT table_name, column_name, is_nullable, data_type
        FROM information_schema.columns
       WHERE table_schema = 'public'`;
    const byTable = new Map<string, Map<string, { isNullable: string; dataType: string }>>();
    for (const row of dbColumns) {
      let cols = byTable.get(row.table_name);
      if (!cols) {
        cols = new Map();
        byTable.set(row.table_name, cols);
      }
      cols.set(row.column_name, { isNullable: row.is_nullable, dataType: row.data_type });
    }

    const problems: string[] = [];
    for (const [tableName, table] of mirroredTables()) {
      const dbCols = byTable.get(tableName);
      if (!dbCols) {
        problems.push(
          `mirror table "${tableName}" does not exist in the migrated database — ` +
            `stale mirror or missing migration`
        );
        continue;
      }
      for (const column of getTableConfig(table).columns) {
        const dbCol = dbCols.get(column.name);
        if (!dbCol) {
          problems.push(
            `mirror column "${tableName}.${column.name}" does not exist in the database`
          );
          continue;
        }
        // One-directional on purpose: the DB may be stricter than the
        // mirror (e.g. primary keys), but a mirror claiming NOT NULL
        // that the DB doesn't enforce is drift.
        if (column.notNull && dbCol.isNullable !== "NO") {
          problems.push(
            `mirror says "${tableName}.${column.name}" is NOT NULL but the database allows NULL`
          );
        }
        const expected = expectedDataType(column.getSQLType());
        if (expected && dbCol.dataType !== expected) {
          problems.push(
            `type drift on "${tableName}.${column.name}": mirror ${column.getSQLType()} ` +
              `(→ ${expected}) vs database ${dbCol.dataType}`
          );
        }
      }
    }

    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("every database table is mirrored or explicitly allowlisted", async () => {
    const dbTables = await sql<{ table_name: string }[]>`
      SELECT table_name
        FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;

    const mirrored = mirroredTables();
    const unaccounted = dbTables
      .map((row) => row.table_name)
      .filter((name) => !mirrored.has(name) && !UNMIRRORED_TABLES.has(name))
      .sort();

    expect(
      unaccounted,
      `live tables with no Drizzle mirror and no UNMIRRORED_TABLES entry: ` +
        `${unaccounted.join(", ")}. Either add the mirror or add an allowlist ` +
        `entry with the reason it stays unmirrored.`
    ).toEqual([]);

    // The allowlist must not rot either: an entry that stops matching a
    // live table means the table was finally dropped (or mirrored) and
    // the entry should be removed.
    const stale = [...UNMIRRORED_TABLES.keys()].filter(
      (name) => !dbTables.some((row) => row.table_name === name)
    );
    expect(
      stale,
      `UNMIRRORED_TABLES entries that no longer match a live table: ${stale.join(", ")}`
    ).toEqual([]);
  });
});
