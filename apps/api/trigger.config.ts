/**
 * Trigger.dev v4 project config — Sprint 16 Phase 1.5 §3.7.
 *
 * Read by `@trigger.dev/cli` at deploy + dev time. Defines:
 *   - Which tasks the project owns (`dirs`)
 *   - The project ref (looked up against the self-hosted webapp at
 *     TRIGGER_API_URL using the user's TRIGGER_ACCESS_TOKEN)
 *   - Build / runtime defaults
 *
 * Project ref:
 *   The placeholder string below MUST be replaced with the project ref
 *   captured from the self-hosted dashboard (https://trigger.example.com/orgs/<org>/projects/<this>/env/dev).
 *   The dashboard's project page URL ends in the ref; alternatively the
 *   webapp's `Project settings → General` panel shows it. The ref is NOT
 *   a secret — it's a public identifier for the project — so we commit
 *   it after capture rather than reading from env.
 *
 *   §3.7 part 2 (CTPO-hand): swap `__BLITZ_TRIGGER_PROJECT_REF__` for
 *   the captured ref before running `trigger deploy` for the first time.
 *
 * Endpoint resolution:
 *   The CLI reads TRIGGER_API_URL from env to point at our self-hosted
 *   webapp. Default (cloud.trigger.dev) is wrong for us — we'd attempt
 *   to deploy against the public service. CI / Joshua's shell sets
 *   TRIGGER_API_URL=https://trigger.example.com
 *   before invoking the CLI.
 *
 * Image versions are pinned at the supervisor / webapp layer (R6 in
 * the Phase 1.5 plan); this config doesn't pin SDK image because v4
 * derives it from the @trigger.dev/sdk version installed in the app.
 */

import { defineConfig } from "@trigger.dev/sdk/v3";

export default defineConfig({
  // Self-hosted dashboard project ref. Captured 2026-04-29 from
  // Project Settings → General → "Project ref" (NOT the URL slug
  // `<slug>` — the dashboard URL uses a human slug, but the
  // canonical ref starts with `proj_` and is what trigger.config
  // requires per the settings page note: "This goes in your
  // trigger.config file"). Env override kept for future per-env
  // deploys but the literal is the canonical staging-deploy ref.
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_REPLACE_ME",

  // Tasks live under apps/api/src/triggers (this file is at apps/api).
  // The Trigger CLI scans these directories at build + dev time and
  // packages every `task()` it finds into the deployable image.
  dirs: ["./src/triggers"],

  runtime: "node",
  logLevel: "info",

  // Generous task-level cap. Phase 5+ Forecast Monte-Carlo runs may
  // take minutes for fan-out aggregation; the 600s default is fine for
  // smokes too (3s child sleep × parallel = comfortably under).
  maxDuration: 600,

  retries: {
    enabledInDev: false,
    default: {
      maxAttempts: 3,
      minTimeoutInMs: 1000,
      maxTimeoutInMs: 30000,
      factor: 2,
      randomize: true,
    },
  },

  build: {
    // External the @simplesurface/* workspace packages so the CLI doesn't try
    // to bundle workspace symlinks into the task image. Tasks that
    // need knowledge layer or shared types will pull from the same
    // path that the API uses; Trigger v4 supports workspace imports
    // via tsconfig path-mapping (handled below).
    external: [],
    extensions: [],
  },
});
