import "dotenv/config";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface JournalFile {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

async function main() {
  // Sprint 7.1: prefer MIGRATIONS_DATABASE_URL (elevated migrator
  // role) so DDL + seed writes aren't gated by the runtime role's
  // RLS policies. Fall back to DATABASE_URL for CI or
  // pre-Sprint-7.1 envs that haven't split the roles yet.
  const connectionString = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("MIGRATIONS_DATABASE_URL or DATABASE_URL must be set");
  }

  // Sprint 16 D3 #11 (post-debug session, post-D3-#10-false-positive):
  // The post-migrate count assertion below is the load-bearing check.
  // Empirically: 0024 + 0025 had `when` earlier than 0023 (June 30 future-
  // dated by drizzle-kit), Drizzle silently skipped them, "Migrations
  // complete" reported with no count. Bumping 0024/0025 `when` past 0023's
  // made them apply. The exact Drizzle skip logic is fuzzy — historical
  // entries (e.g. idx=9 vs idx=10) ALSO have non-monotonic `when` values
  // and DID apply at some earlier point. So a strict-monotonic pre-flight
  // check produces false positives against the existing journal. We rely
  // on the post-flight count assertion to catch silent skips.
  const journalPath = resolve("./drizzle/meta/_journal.json");
  const journal: JournalFile = JSON.parse(readFileSync(journalPath, "utf8"));
  const fileJournalCount = journal.entries.length;

  // Bound how long any migration statement will WAIT to acquire a lock.
  // Without this, an `ALTER TABLE` (or similar DDL) that arrives while a
  // long-running query holds a conflicting lock blocks indefinitely — and,
  // worse, every subsequent query needing that table queues *behind* the
  // waiting DDL, so a deploy-time migration can stall the whole table and
  // read as an outage. We have a global user base and no downtime windows,
  // so failing fast is strictly safer: on timeout the migration throws,
  // the migrate step exits non-zero, and Cloud Build aborts the deploy
  // before any half-applied state ships. `lock_timeout` bounds only the
  // lock-WAIT, never statement execution, so legitimately long migrations
  // (large backfills) are unaffected. Env-overridable; default 15s.
  const lockTimeoutMs = Number.parseInt(process.env.MIGRATION_LOCK_TIMEOUT_MS ?? "15000", 10);
  const lockTimeout = Number.isFinite(lockTimeoutMs) && lockTimeoutMs > 0 ? lockTimeoutMs : 15000;

  const client = postgres(connectionString, {
    max: 1,
    // Applied as a startup parameter on every connection the migrator opens.
    connection: { lock_timeout: lockTimeout },
  });
  const db = drizzle(client);
  console.log(`Migration lock_timeout set to ${lockTimeout}ms.`);

  console.log(`Running migrations... (${fileJournalCount} entries in journal file)`);
  await migrate(db, { migrationsFolder: "./drizzle" });

  // Post-migrate: read DB journal count + assert match.
  const dbCountRow = await client<{ count: string }[]>`
    SELECT COUNT(*)::text AS count FROM drizzle.__drizzle_migrations
  `;
  const dbJournalCount = parseInt(dbCountRow[0]?.count ?? "0", 10);

  console.log(
    `Migrations complete. db_journal_count=${dbJournalCount} file_journal_count=${fileJournalCount}`
  );

  if (dbJournalCount !== fileJournalCount) {
    throw new Error(
      `Journal count mismatch: DB has ${dbJournalCount} migrations applied, ` +
        `file journal has ${fileJournalCount} entries. ` +
        `Either a migration silently failed to apply OR the DB has phantom entries. ` +
        `Inspect drizzle.__drizzle_migrations vs apps/api/drizzle/meta/_journal.json.`
    );
  }

  await client.end();
  process.exit(0);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
