/**
 * The local database, for the smart-update scripts. Never prints a URL or a password.
 *
 * Connects as the local superuser (MIGRATIONS_DATABASE_URL from apps/api/.env, written by
 * `pnpm local:db`) and refuses anything that is not 127.0.0.1 / localhost and blitz_local.
 * `--env <path>` or SU_API_ENV points at another checkout's env file (the checkout the local app
 * runs from), because a git worktree has no .env of its own.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { PACKAGES_ROOT, ROOT } from "./lib.mjs";

export function fail(message) {
  console.error(`smart-update: ${message}`);
  process.exit(1);
}

function localAdminUrl(envArg) {
  const envPath = path.resolve(
    envArg ?? process.env.SU_API_ENV ?? path.join(ROOT, "apps", "api", ".env")
  );
  if (!fs.existsSync(envPath)) {
    fail(`no env file at ${envPath}. Pass --env <path to the local apps/api/.env>.`);
  }
  const line = fs
    .readFileSync(envPath, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("MIGRATIONS_DATABASE_URL="));
  if (!line) fail("that env file has no MIGRATIONS_DATABASE_URL (run `pnpm local:db`).");
  const raw = line.slice("MIGRATIONS_DATABASE_URL=".length).trim().replace(/^"|"$/g, "");
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail("MIGRATIONS_DATABASE_URL is not a valid URL.");
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!local || url.pathname !== "/blitz_local") {
    fail("refusing to run: the database URL is not the local blitz_local database.");
  }
  return raw;
}

export function openLocalSql(envArg) {
  const require = createRequire(path.join(PACKAGES_ROOT, "apps", "api", "package.json"));
  let postgres;
  try {
    postgres = require("postgres");
  } catch {
    fail("the `postgres` package is not installed in apps/api (run pnpm install).");
  }
  return postgres(localAdminUrl(envArg), { max: 1, onnotice: () => {} });
}

/** The driver's errors can quote the statement; say what failed, not the details. */
export function describeError(err) {
  return `${err?.code ?? err?.name ?? "error"}: ${String(err?.message ?? err)
    .split("\n")[0]
    .slice(0, 200)}`;
}
