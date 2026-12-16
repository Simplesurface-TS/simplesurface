// STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5 "Real output only": the app must never import
// probe0/dry or probe0/replay, so staging can never accidentally serve dry/no-spend or replayed
// output as a real run. A static scan (not just review discipline) enforces the boundary — any
// new PRODUCTION file under src/engine-runs/ that reaches for installDryWire/installReplayWire
// (or anything else under those two folders) fails this test immediately.
//
// __tests__ directories are deliberately excluded from the scan: an end-to-end test proving the
// engine actually runs (execute.test.ts, engine-runs-db.test.ts) legitimately installs the dry
// wire itself, in the test process only, exactly as probe0/__tests__/run.test.ts does for the
// engine's own tests -- that is "review discipline" the test SHOULD allow, not the boundary this
// file exists to catch (a route or job path that would serve dry/replayed output on staging).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_RUNS_DIR = join(HERE, ".."); // apps/api/src/engine-runs

const FORBIDDEN_IMPORT_PATTERNS = [
  /from\s+["'][^"']*probe0\/dry[^"']*["']/,
  /from\s+["'][^"']*probe0\/replay[^"']*["']/,
  /import\(\s*["'][^"']*probe0\/dry[^"']*["']\s*\)/,
  /import\(\s*["'][^"']*probe0\/replay[^"']*["']\s*\)/,
];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (basename(full) === "__tests__") continue;
      out.push(...walk(full));
    } else if (stat.isFile() && (full.endsWith(".ts") || full.endsWith(".js"))) {
      out.push(full);
    }
  }
  return out;
}

describe("engine-runs production code never imports probe0/dry or probe0/replay", () => {
  it("scans every non-test .ts/.js file under src/engine-runs/ for a forbidden import", () => {
    const files = walk(ENGINE_RUNS_DIR);
    expect(files.length).toBeGreaterThan(0); // sanity: the scan itself must find something

    const offenders: { file: string; line: string }[] = [];
    for (const file of files) {
      const contents = readFileSync(file, "utf8");
      for (const line of contents.split("\n")) {
        if (FORBIDDEN_IMPORT_PATTERNS.some((re) => re.test(line))) {
          offenders.push({ file: relative(ENGINE_RUNS_DIR, file), line: line.trim() });
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
