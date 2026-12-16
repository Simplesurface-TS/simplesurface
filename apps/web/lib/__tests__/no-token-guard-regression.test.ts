/**
 * Sprint 9.1 — regression-prevention sweep.
 *
 * Walks every .ts/.tsx source file in the web app and fails the
 * build if the two Sprint 7 auth-shim antipatterns come back:
 *
 *   1. `if (!token) return` guards — the shim's `token` is always
 *      null, so guarded code paths silently no-op. This bug sat in
 *      main for multiple sprints before Sprint 9 surfaced it.
 *
 *   2. `.token` reads off useAuthStore (hook selector, destructure,
 *      or module-level getState) — since the hardened shim throws
 *      in dev on `.token` reads, these would crash the page, but a
 *      test that catches them at build time is still useful because
 *      CI blocks the deploy before any real user hits the throw.
 *
 * Comments are stripped before matching so the `// Sprint 9.1:
 * dropped useAuthStore((s) => s.token)` audit markers don't count.
 * Tests and build artifacts are skipped — we only police live source.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Web-app root (apps/web). Resolves from this test file's location. */
const WEB_ROOT = join(__dirname, "..", "..");

/** Directories we don't inspect (builds, deps, this own test's peers). */
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "dist", "coverage", "__tests__"]);

function collectSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      out.push(...collectSources(p));
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

/** Strip // and /* *\/ comments so audit-marker comments don't match. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/** Forbidden: `if (!token) return` — the Sprint 7 silent-no-op guard. */
const GUARD_RE = /\bif\s*\(\s*!\s*token\s*\)\s*return\b/;

/** Forbidden: any `.token` read that chains off useAuthStore. */
// Matches: `useAuthStore((s) => s.token)`, `useAuthStore.getState().token`,
// destructures like `const { token } = useAuthStore()` (regardless of what
// else is in the destructure), and `useAuthStore(x => x.token)`.
const HOOK_SELECTOR_RE = /useAuthStore\s*\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\s*\.\s*token\s*\)/;
const GETSTATE_RE = /useAuthStore\.getState\s*\(\s*\)\s*\.\s*token/;
const DESTRUCTURE_RE = /\{[^{}]*\btoken\b[^{}]*\}\s*=\s*useAuthStore\s*\(/;

describe("Sprint 9.1 — token-guard regression sweep", () => {
  const sources = collectSources(WEB_ROOT);

  it("finds a non-trivial number of source files (sanity)", () => {
    // If the walk is broken we'd get zero, which would let every
    // assertion below vacuously pass. Guard against that.
    expect(sources.length).toBeGreaterThan(50);
  });

  it("no source file contains `if (!token) return` (outside comments)", () => {
    const hits: string[] = [];
    for (const file of sources) {
      // Skip the shim itself — its throw message literally names the
      // forbidden pattern so consumers see a helpful error.
      if (file.endsWith(join("lib", "auth-store.ts"))) continue;
      const cleaned = stripComments(readFileSync(file, "utf8"));
      if (GUARD_RE.test(cleaned)) {
        hits.push(relative(WEB_ROOT, file).split(sep).join("/"));
      }
    }
    expect(hits, `Sprint 7 token-guard pattern re-introduced in:\n${hits.join("\n")}`).toEqual([]);
  });

  it("no source file reads `.token` off useAuthStore (outside comments)", () => {
    const hits: string[] = [];
    for (const file of sources) {
      // Skip the shim itself — it's the one file that legitimately
      // names `token` as a property of its own shape.
      if (file.endsWith(join("lib", "auth-store.ts"))) continue;
      const cleaned = stripComments(readFileSync(file, "utf8"));
      if (
        HOOK_SELECTOR_RE.test(cleaned) ||
        GETSTATE_RE.test(cleaned) ||
        DESTRUCTURE_RE.test(cleaned)
      ) {
        hits.push(relative(WEB_ROOT, file).split(sep).join("/"));
      }
    }
    expect(hits, `auth-shim .token read re-introduced in:\n${hits.join("\n")}`).toEqual([]);
  });
});
