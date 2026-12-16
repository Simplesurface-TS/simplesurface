/**
 * Sprint 12.6 (D3.1) — staging-specific Playwright config.
 *
 * Separate from the existing `playwright.config.ts` (Sprint 9.2's
 * critical-path smoke) so:
 *   - Local contributors don't accidentally hit staging when they
 *     run `pnpm test:e2e`. The 12.6 brief is explicit about
 *     keeping `pnpm e2e:staging` distinct.
 *   - The 12.6 matrix can use storageState (signed-in once via
 *     globalSetup) without forcing the existing critical-path
 *     test to refactor its own sign-in.
 *
 * The two configs live in the same testDir so existing helpers
 * are reachable; spec selection is via `testMatch`.
 */

import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { webHostIfSet } from "./lib/hosts";

// No default (lib/hosts.ts): the old default was the LIVE web service. A run without the web or API address refuses in
// global-setup.ts before it signs in anywhere.
const STAGING_WEB = webHostIfSet();

const STORAGE_STATE = path.resolve(__dirname, ".auth/storage.json");

export default defineConfig({
  testDir: ".",
  testMatch: [
    "staging-12-6.spec.ts",
    "sprint-16-research.spec.ts",
    // Sprint 16.10-A — chat→skill bridge gate. Catches D-001
    // (Moe falling back to web_search instead of dispatching run_skill).
    // See docs/QA_FINDINGS_2026_05_04.md + docs/SPRINT_16_10_A_PLAN.md.
    "sprint-16-10-a-chat-to-skill-bridge.spec.ts",
    // 2026-09-09 — canvas Tiptap editor interaction guard (PR-C). Added
    // after the @tiptap/* 3.22→3.30.5 bump (#818) had no interaction
    // coverage. Validates deployed-main; see the spec docstring.
    "canvas-editor.spec.ts",
    // 2026-09-10 — simple.docs end-to-end guard. Added after #821 (the
    // collab WebSocket was broken through Cloud Run) + #823 (review
    // batch). create → type → persist → reload; agent-edit-while-open;
    // reload opens the simple.doc not a sibling Word doc; Ctrl+N.
    "simpledoc.spec.ts",
  ],
  globalSetup: require.resolve("./global-setup.ts"),
  timeout: 8 * 60_000,
  // Sprint 15.5 follow-up — bumped default expect.timeout from 15s
  // to 30s to absorb Cloud Run cold-start variance + accumulated-
  // workspace-state render. Tight overrides (5s/10s) live only on
  // assertions with explicit semantic meaning ("must complete fast
  // or something's hung"). See spec docstring for the helper
  // `waitForDocsList` that handles deterministic network signals.
  expect: { timeout: 30_000 },
  // Sprint 16 D3 #17 (post-debug session): single retry on the
  // staging matrix. Sprint 15.5 ran with retries:0 and held green
  // across 3 same-SHA cycles, but Phase 1's boot path adds
  // seed-predicates + new plugin chain → marginal cold-start
  // variance. D2.1 (panel-reopen) flaked at D3 #16 with clean
  // workspace state, post-cleanup-fix; the test path itself wasn't
  // touched in Phase 1. One retry is the lower-risk defensive
  // posture vs trying to chase the specific cold-start race
  // without a Playwright trace (artifacts-on-failure upload comes
  // as a separate small PR after D3 closes).
  //
  // Sprint 16.5 merge-train (2026-05-01): bumped 1 → 2 after the
  // warm-services step + Cloud Run min-instances=1 landed in PR #26.
  // Those structural fixes brought D2.1/pptx fail-both rate from
  // ~50% → ~15%, but Build #7 still hit a fail-both on D2.1. With
  // 3 attempts total (1 + 2 retries), residual fail-both drops to
  // ~3% — practical CI reliability without masking real regressions
  // (Playwright still surfaces flakes in the report; Sprint 17 eval
  // harness will add proper telemetry to surgically fix the worst
  // offenders).
  //
  // Discipline guardrail: retries are NOT a substitute for fixing
  // genuine bugs. If a test consistently fails on first attempt
  // and passes on retry, that's signal of a real race that needs
  // a structural fix (waitForDocsList helper pattern, etc.).
  // Sprint 16 outcome log §6 carries this rule forward.
  retries: 2,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL: STAGING_WEB,
    storageState: STORAGE_STATE,
    headless: true,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
