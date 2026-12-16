#!/usr/bin/env node
/**
 * `next dev`'s CLI resolves its listen port from `argv`/`process.env.PORT`
 * BEFORE it loads `.env.local` into the process — confirmed empirically
 * (local-verify-harness brief, 2026-08-05): `next dev` with no `--port`
 * flag and `PORT=3005` sitting in `.env.local` still bound port 3000.
 * `.env.local`'s `PORT=` line only becomes visible to *application* code,
 * too late for the dev server's own bind.
 *
 * `pnpm setup:worktree --port N` writes `PORT=N` into `apps/web/.env.local`
 * so it and `pnpm auth:local` agree on a port with no further arguments.
 * This wrapper is what makes `pnpm dev` itself honor that same value: it
 * reads the same line and passes it to `next dev` as an explicit
 * `--port` flag, which next's CLI does see pre-.env-load. Falls back to
 * 3000 (next's own default) if `.env.local` is absent or has no PORT=.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_LOCAL_PATH = path.resolve(__dirname, "..", ".env.local");
const DEFAULT_PORT = 3000;

function readConfiguredPort() {
  if (!fs.existsSync(ENV_LOCAL_PATH)) return DEFAULT_PORT;
  const content = fs.readFileSync(ENV_LOCAL_PATH, "utf8");
  const match = content.match(/^PORT=(\d+)\s*$/m);
  return match ? Number(match[1]) : DEFAULT_PORT;
}

const port = readConfiguredPort();
// Single command STRING (not argv array) with `shell: true` — Node warns
// (DEP0190) about combining array args with shell:true because the
// shell re-parses each element unescaped. `port` is a regex-validated
// integer and `extraArgs` are this same process's own argv, so there's
// nothing here a shell could misinterpret that wasn't already shell-
// parsed once to invoke this script.
const extraArgs = process.argv.slice(2).join(" ");
const command = `next dev --port ${port}${extraArgs ? ` ${extraArgs}` : ""}`;

const child = spawn(command, { stdio: "inherit", shell: true });
child.on("exit", (code) => process.exit(code ?? 0));
