import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, "..", "migrations");

function splitStatements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// SPRINTER-BRIEF-SIMPLE-DATA-MIGRATIONS.md §1.3 — `DATABASE_URL` means the
// *application* database everywhere else in this pipeline; reading it here
// would point simple.data's migrator at the wrong database the first time
// this runs somewhere DATABASE_URL happens to be set. Prefer the dedicated
// migrator secret, then the existing runtime connection var (sufficient for
// local dev, where a single Postgres role has full rights), then the
// hardcoded local default below.
export async function runMigrations(
  connectionString = process.env.SIMPLE_DATA_MIGRATIONS_DATABASE_URL ??
    process.env.SIMPLE_DATA_DATABASE_URL
) {
  const client = new pg.Client({
    connectionString: connectionString ?? "postgresql://postgres@localhost:5432/databank",
  });
  await client.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS __migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`
    );

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    const { rows: appliedRows } = await client.query<{ name: string }>(
      "SELECT name FROM __migrations"
    );
    const applied = new Set(appliedRows.map((r) => r.name));

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      const statements = splitStatements(sql);
      await client.query("BEGIN");
      try {
        for (const statement of statements) {
          await client.query(statement);
        }
        await client.query("INSERT INTO __migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`applied migration: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMigrations().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
