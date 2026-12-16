import { defineConfig } from "vitest/config";

/**
 * Vitest config for the API. Runs in Node. We exclude the
 * HTTP server entry point and route handlers from coverage
 * expectations until we have dedicated integration tests —
 * for now we're covering pure helpers and domain logic.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Sprint 17.x — vitest.setup.ts sets ENABLE_TEST_AUTH=1 so the
    // clerk-auth dev-only bypass is reachable in test contexts.
    // Per-test `beforeEach` overrides this for tests that verify
    // the gate-off behaviour. See apps/api/vitest.setup.ts header.
    setupFiles: ["./vitest.setup.ts"],
    // Registry-loading `beforeAll` hooks (used by the 11-tool
    // dispatch test + several route-level tests) occasionally spike
    // past 10s under turbo's parallel scheduling. Sprint 8 added
    // ~6 DB-backed suites that each open their own Postgres pools;
    // under `pnpm -r test` the api + web runs execute concurrently
    // and the DB connection contention pushes some hooks past 20s.
    // 40s keeps us comfortably above observed worst-case without
    // masking genuinely slow setup.
    hookTimeout: 40_000,
    // testTimeout — calibrated to the apps/api + apps/web concurrent
    // turbo-test environment. Vitest defaults to 5s, which is fine in
    // isolation: a test like `landing-copy.test.ts > GET 401` runs in
    // ~450ms when only the api pool is active. When turbo executes
    // `apps/api test` and `apps/web test` in parallel, however, the
    // combined fork count (3 api + N web) starves the CPU on small
    // machines and a single `fastify.inject()` call can take 5-8s —
    // a 10-15× slowdown without the test itself doing more work.
    //
    // Bumping to 10s right-sizes the budget for the actual runtime
    // environment (CI + local pre-push) rather than papering over a
    // bug. The structural levers (maxForks: 3, Fastify pluginTimeout
    // matching hookTimeout, shared `beforeAll` registry loads in
    // skill tests) handle the boot-time contention; this handles the
    // residual per-test CPU-starvation tail. A 10s test that does
    // 450ms of work in isolation is unambiguously a contention
    // casualty, not a test-correctness issue. If individual tests
    // genuinely take >10s of work (e.g. `multimodal-gating.test.ts`
    // calling `createHarness()` per `it()`), give them an explicit
    // per-test budget with a comment — global default stays at 10s.
    testTimeout: 10_000,
    // 2026-05-20 — vitest worker cap. Replaces the per-test +
    // global `testTimeout` bumps PRs #292 / #293 / #294 added.
    //
    // Pre-cap, vitest's default `poolOptions.forks.maxForks =
    // os.cpus().length / 2`. On a 14-CPU machine that's 7 workers
    // inside this package; turbo runs `apps/api` + `apps/web` in
    // parallel so the workspace got ~14 fork processes total, each
    // loading TypeScript transformers + Fastify + the AI SDK + zod
    // + skill prompt files. The contention pushed individual tests
    // from ~2s (isolated) to 7-15s (under load), failing the 5s
    // default test timeout. Each of #292/#293/#294 added another
    // per-test bump to absorb the slowdown — a band-aid pattern
    // (see `feedback_no_band_aid_fixes` memory).
    //
    // This cap addresses the root cause: less parallelism → less
    // I/O + module-eval contention → tests run at their natural
    // speed and the vitest defaults (testTimeout 5s, hookTimeout
    // 10s) become honest again. `maxForks: 3` is empirically the
    // stable knob — measurably faster than serial (~55s vs 120s),
    // measurably more stable than 7-default (no parallel-load
    // flakes across runs). Don't drop to 1; don't raise above 4
    // without rerunning the gate on Windows + Linux to confirm
    // the contention doesn't return.
    poolOptions: {
      forks: {
        maxForks: 3,
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/server.ts", "src/db/migrate.ts"],
    },
  },
});
