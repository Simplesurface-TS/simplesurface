import { defineConfig, devices } from "@playwright/test";
import { webHostIfSet } from "./lib/hosts";

/**
 * Sprint 9.2 — staging smoke config.
 *
 * One project, Chromium-only, headless, no retries. Flakiness gets
 * fixed at the test level, not the retry level (see sprint brief:
 * "no retries. If the test is flaky, we fix the test, not the retry
 * policy"). Hard 8-minute timeout per test; the smoke is expected to
 * complete in under 5.
 *
 * baseURL is env-driven so `pnpm test:e2e` works locally when the
 * engineer points it at staging AND so CI can swap targets without a
 * code change if we ever add a preview environment.
 */
// No default (lib/hosts.ts): the old default was the LIVE web service. A run without it refuses in global setup.
const STAGING_WEB = webHostIfSet();

export default defineConfig({
  testDir: ".",
  globalSetup: require.resolve("./lib/hosts.ts"),
  timeout: 8 * 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL: STAGING_WEB,
    headless: true,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // Sprint 12: clipboard assertion needs both read + write granted.
    // Chromium prompts for clipboard access in headed mode (off by
    // default in headless), so the grant is required either way for
    // navigator.clipboard.write/read calls in page.evaluate.
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
