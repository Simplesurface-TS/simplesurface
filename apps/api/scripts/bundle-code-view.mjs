#!/usr/bin/env node
/**
 * The Moe bench's read-only code view (NEEDS API 4): bundle the source of every file a registry code slot names into
 * `dist/moe-code-view.json` at build time, keyed by its path from the repo root.
 *
 * - Only the paths `kind: "code"` slots of MOE_NODES name: the route serves nothing else, so there is no arbitrary file
 *   read, and the image carries ~1.5 MB of source, not the repo.
 * - The deployed build is the source of truth: the image runs what it was built from, and this file is that source.
 *   The commit comes from COMMIT_SHA at run time (Cloud Build injects it; the Docker context has no .git), else from
 *   `git rev-parse` here when the build runs in a checkout.
 * - A missing file fails the build: the registry test already checks every slot path exists, so a gap here means the
 *   build tree is not the repo.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MOE_NODES } from "@simplesurface/shared";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(apiDir, "..", "..");
const out = path.join(apiDir, "dist", "moe-code-view.json");

const paths = [
  ...new Set(MOE_NODES.flatMap((n) => n.slots.filter((s) => s.kind === "code").map((s) => s.path))),
].sort();

const files = {};
for (const p of paths) {
  const abs = path.join(repoRoot, p);
  if (!fs.existsSync(abs)) {
    console.error(
      `bundle-code-view: ${p} is named by a registry code slot but is not in the build tree`
    );
    process.exit(1);
  }
  files[p] = fs.readFileSync(abs, "utf8");
}

let commit = process.env.COMMIT_SHA || null;
if (!commit) {
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    commit = null;
  }
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ commit, builtAt: new Date().toISOString(), files }));
console.log(
  `bundle-code-view: ${paths.length} files → dist/moe-code-view.json${commit ? ` @ ${commit}` : ""}`
);
