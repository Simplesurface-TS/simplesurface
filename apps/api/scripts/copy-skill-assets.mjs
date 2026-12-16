#!/usr/bin/env node
/**
 * Sprint 29.A.1 — copy skill assets (`.md` files) from `src/skills/` to
 * `dist/skills/` after the TypeScript build.
 *
 * # Why this exists
 *
 * The Anthropic Agent Skills standard is "a directory containing a
 * SKILL.md file with YAML frontmatter." Sprints 29.A.2-4 will migrate
 * each skill's prompt body from an inline TS const (`metadata.ts`'s
 * `system_prompt` string) into a sibling `SKILL.md` file. To make that
 * migration work in production, the `.md` files have to land in `dist/`
 * alongside the compiled `.js`.
 *
 * `tsc` doesn't copy non-`.ts` files. The repo's prior pattern for
 * "scripts dir is gone" (the package.json's stale `backfill:bcm`
 * reference being a clue) is to use a small Node script invoked from
 * the build chain.
 *
 * Cross-platform: `fs.cpSync({ recursive: true })` handles Windows +
 * Linux + macOS without depending on shell semantics. Cloud Build's
 * Linux container runs it the same way as a local Windows dev box.
 *
 * # Idempotency
 *
 * The script is a no-op when no `.md` files exist yet (Sprint 29.A.1
 * ships before any SKILL.md files do — the migration follows in the
 * 29.A.2/3/4 PRs). Adding a `.md` file later automatically gets it
 * copied on the next build with no further config changes.
 *
 * # File-name filter (allowlist)
 *
 * We use an explicit allowlist of runtime-asset filenames rather than
 * a broad `*.md` glob. Reason: each skill directory typically also
 * contains a `README.md` (dev docs), `eval-fixtures/*.json` (eval-only),
 * and other dev-time-only files. Copying those to `dist/` pollutes the
 * production image. The allowlist below is the Anthropic Skills
 * convention:
 *
 *   - SKILL.md       — the skill body + frontmatter (Sprint 29.A.2/3/4)
 *   - reference.md   — sub-file progressive disclosure (Sprint 29.A.X)
 *   - examples.md    — sub-file progressive disclosure (future)
 *
 * Anything else in `src/skills/**` stays dev-only. Add filenames here
 * when a future skill bundles a new runtime asset.
 *
 * # Error handling
 *
 * The script throws on any unexpected fs error so the build fails loud.
 * A missing `src/skills` directory IS expected to be a no-op (the
 * skills folder exists in this repo, but a future repo split might not
 * have one) — that case logs and exits 0.
 */

import { existsSync, mkdirSync, readdirSync, statSync, copyFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// `apps/api/scripts/copy-skill-assets.mjs` → `apps/api/`
const API_ROOT = resolve(__dirname, "..");
const SRC_SKILLS = join(API_ROOT, "src", "skills");
const DIST_SKILLS = join(API_ROOT, "dist", "skills");

// Sprint 42 — `personas/*.md` files were moved into the api workspace
// (`apps/api/src/personas/`) so `pnpm --filter @simplesurface/api deploy`
// picks them up. `tsc` only emits .ts → .js; the persona markdown has
// to be copied alongside the compiled output, the same way SKILL.md
// is copied for skills.
const SRC_PERSONAS = join(API_ROOT, "src", "personas");
const DIST_PERSONAS = join(API_ROOT, "dist", "personas");

// Allowlist of runtime-asset filenames (case-insensitive match).
// Extend when a future skill bundles a new runtime asset.
const RUNTIME_ASSETS = new Set(["skill.md", "reference.md", "examples.md"]);

let copiedCount = 0;
let skippedCount = 0;

function walk(srcDir, destDir) {
  if (!existsSync(srcDir)) return;

  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    const destPath = join(destDir, entry);
    const stat = statSync(srcPath);

    if (stat.isDirectory()) {
      walk(srcPath, destPath);
      continue;
    }

    if (!stat.isFile()) {
      // Symlinks / sockets / etc. — defensively skipped.
      skippedCount++;
      continue;
    }

    if (!RUNTIME_ASSETS.has(entry.toLowerCase())) {
      skippedCount++;
      continue;
    }

    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(srcPath, destPath);
    copiedCount++;
  }
}

if (!existsSync(SRC_SKILLS)) {
  console.log(`[copy-skill-assets] skipping — ${relative(API_ROOT, SRC_SKILLS)} does not exist`);
} else {
  walk(SRC_SKILLS, DIST_SKILLS);
}

console.log(
  `[copy-skill-assets] copied ${copiedCount} file${
    copiedCount === 1 ? "" : "s"
  } from ${relative(API_ROOT, SRC_SKILLS)} → ${relative(API_ROOT, DIST_SKILLS)}` +
    (skippedCount ? ` (${skippedCount} non-asset entries skipped)` : "")
);

// Sprint 42 — copy persona .md files (flat, not recursive). The
// registry plugin reads `<api-root>/personas/*.md` at boot to build
// each persona's systemPromptFragment + allowed_tools. Without this
// pass, the production image at /app/dist/personas would be empty
// and `loadRegistry` would throw at startup.
let personasCopied = 0;
if (!existsSync(SRC_PERSONAS)) {
  console.log(
    `[copy-skill-assets] skipping personas — ${relative(API_ROOT, SRC_PERSONAS)} does not exist`
  );
} else {
  mkdirSync(DIST_PERSONAS, { recursive: true });
  for (const entry of readdirSync(SRC_PERSONAS)) {
    if (!entry.toLowerCase().endsWith(".md")) continue;
    const srcPath = join(SRC_PERSONAS, entry);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(DIST_PERSONAS, entry));
    personasCopied++;
  }
  console.log(
    `[copy-skill-assets] copied ${personasCopied} persona file${
      personasCopied === 1 ? "" : "s"
    } from ${relative(API_ROOT, SRC_PERSONAS)} → ${relative(API_ROOT, DIST_PERSONAS)}`
  );

  // Build-time fail-closed (2026-06-18 prod-down RCA). The personas
  // directory exists but nothing was copied → the production image
  // would ship `dist/personas` empty, the registry would load 0
  // personas at boot, and EVERY Moe run would throw PersonaNotFoundError
  // after the SSE stream opened — hanging silently with no error the
  // user can see. Fail the build loudly here rather than ship a dead
  // image. (A genuinely persona-less repo split hits the `!existsSync`
  // branch above and no-ops; this only fires when the dir is present.)
  if (personasCopied === 0) {
    throw new Error(
      `[copy-skill-assets] FATAL: ${relative(API_ROOT, SRC_PERSONAS)} exists but 0 persona ` +
        `.md files were copied to dist/personas. The runtime registry scans ` +
        `dist/personas/*.md at boot; shipping zero personas breaks every Moe run.`
    );
  }
}

// Round 1 (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5 finding (f), §3/§4 item 8) — probe0's plan
// and registry data live in `src/probe0/data/*.json`. `tsc` only emits .ts → .js, so without this
// copy `dist/probe0/data/` would be empty and `loadPlanById()`/`loadRegistryById()` (plan.ts)
// would throw ENOENT the moment the engine-runs job tried to load a plan — exactly the 09-17
// dist-ENOENT incident this build is explicitly guarding against. Fails loudly, same posture as
// the personas/engine checks above, rather than shipping a job that can never start a run.
const SRC_PROBE0_DATA = join(API_ROOT, "src", "probe0", "data");
const DIST_PROBE0_DATA = join(API_ROOT, "dist", "probe0", "data");
let probe0DataCopied = 0;
if (existsSync(SRC_PROBE0_DATA)) {
  mkdirSync(DIST_PROBE0_DATA, { recursive: true });
  for (const entry of readdirSync(SRC_PROBE0_DATA)) {
    if (!entry.toLowerCase().endsWith(".json")) continue;
    const srcPath = join(SRC_PROBE0_DATA, entry);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(DIST_PROBE0_DATA, entry));
    probe0DataCopied++;
  }
}
if (probe0DataCopied === 0) {
  throw new Error(
    `[copy-skill-assets] FATAL: 0 probe0 data .json files copied from ${relative(API_ROOT, SRC_PROBE0_DATA)} to ` +
      `${relative(API_ROOT, DIST_PROBE0_DATA)}. plan.ts loads plans/registries from dist/probe0/data/*.json at ` +
      `runtime — shipping zero means the engine-runs job (and the CLI's built form) can never start a run.`
  );
}
console.log(
  `[copy-skill-assets] copied ${probe0DataCopied} probe0 data file${probe0DataCopied === 1 ? "" : "s"} ` +
    `from ${relative(API_ROOT, SRC_PROBE0_DATA)} → ${relative(API_ROOT, DIST_PROBE0_DATA)}`
);

// Slice 2 (whole reports) — report outlines live in `src/free-form/reports/*.report.json`; the
// engine-runs job and the admin plans list read them from dist/free-form/reports/ (free-form/
// outline.ts). Same fail-loud posture as the probe0 data above: zero copied means no whole report
// could ever start.
const SRC_REPORTS = join(API_ROOT, "src", "free-form", "reports");
const DIST_REPORTS = join(API_ROOT, "dist", "free-form", "reports");
let reportsCopied = 0;
if (existsSync(SRC_REPORTS)) {
  mkdirSync(DIST_REPORTS, { recursive: true });
  for (const entry of readdirSync(SRC_REPORTS)) {
    if (!entry.toLowerCase().endsWith(".report.json")) continue;
    const srcPath = join(SRC_REPORTS, entry);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(DIST_REPORTS, entry));
    reportsCopied++;
  }
}
if (reportsCopied === 0) {
  throw new Error(
    `[copy-skill-assets] FATAL: 0 report outlines copied from ${relative(API_ROOT, SRC_REPORTS)} to ` +
      `${relative(API_ROOT, DIST_REPORTS)}. free-form/outline.ts reads them from dist/free-form/reports/ ` +
      `at runtime — shipping zero means no whole report can ever start.`
  );
}
console.log(
  `[copy-skill-assets] copied ${reportsCopied} report outline${reportsCopied === 1 ? "" : "s"} ` +
    `from ${relative(API_ROOT, SRC_REPORTS)} → ${relative(API_ROOT, DIST_REPORTS)}`
);
