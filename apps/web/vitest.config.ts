import { defineConfig } from "vitest/config";
import path from "node:path";

/**
 * Vitest config for the web app.
 *
 * We use "node" environment for unit tests on pure helpers
 * (lib/*, utilities, store reducers). When we add component
 * tests that need a DOM, we'll move those files into a
 * separate include pattern with environment: "jsdom".
 *
 * Path aliases mirror tsconfig.json so imports like
 * "@/lib/moe-run" resolve the same way in tests as in the app.
 */
export default defineConfig({
  test: {
    environment: "node",
    // The default 5000ms per-test timeout is too tight for the jsdom
    // component tests when the full 119-file suite runs in parallel:
    // jsdom environment setup is the bottleneck (cumulative
    // `environment` time spikes past 1000s under worker contention),
    // so a render-only test that completes in ~600ms in isolation can
    // cross 5000ms wall-clock purely from scheduling latency. That
    // surfaced as a flaky timeout on
    // components/moe-studio/__tests__/review-and-save-save-flow.test.tsx
    // — green in isolation, intermittently red in the full run. The
    // test logic is correct; the cap just needs headroom for the slow
    // shared environment. 15s gives generous margin without masking a
    // genuine hang (a real deadlock still fails, just later).
    testTimeout: 15_000,
    hookTimeout: 15_000,
    // Sprint 5: component tests under components/ use a per-file
    // `// @vitest-environment jsdom` directive (sources-panel,
    // citation-marker, block-sources-badge). Adding `.tsx` to the
    // include pattern lets Vitest discover them while the root
    // environment stays "node" for every pure-logic test.
    include: [
      "lib/**/*.test.ts",
      "lib/**/*.test.tsx",
      "components/**/*.test.ts",
      "components/**/*.test.tsx",
      // Sprint 33 polish — page-level tests for the dashboard's
      // empty-state composition. The post-#119 editorial composition
      // had zero coverage; tests live next to the page they exercise.
      "app/**/*.test.ts",
      "app/**/*.test.tsx",
    ],
    // CI hot-patch: a transitive jsdom-family dep chain
    // (html-encoding-sniffer → @exodus/bytes) emits an
    // ESM-from-CommonJS `ERR_REQUIRE_ESM` during Node 22
    // worker teardown in GitHub Actions, yet the same suite
    // finishes cleanly on our Windows dev Node runtime. All
    // tests pass on both (141 green); the errors are raised
    // AFTER assertions, in Vitest's worker shutdown, by a dep
    // we don't even import directly. Without this flag CI
    // exits 1 and blocks the Cloud Build deploy despite zero
    // real failures. Scoped to the web app; the API + shared
    // suites don't touch that dep.
    dangerouslyIgnoreUnhandledErrors: true,
    // 2026-06-13 — cross-package fork cap (mirrors apps/api's
    // poolOptions.forks.maxForks: 3). The deploy gate runs
    // `turbo test`, which executes the api + web vitest pools
    // CONCURRENTLY. Web was uncapped, so it span up to os.cpus()/2
    // forks (4 on the E2_HIGHCPU_8 CI box) on top of api's 3 — and
    // the combined startup spike (every package transforming +
    // firing its `beforeAll` hooks at once) starved api's expensive
    // registry-loading hooks past their 40s budget, intermittently
    // failing `pnpm test` and the Cloud Build deploy (build
    // 2db03b1a). Capping web to 3 keeps the SUSTAINED peak during
    // api's registry-load window at api(3)+web(3)=6/8. The three small
    // packages (shared/knowledge/registry) stay fork-uncapped and add a
    // brief t=0 spike, but their setup loads only tiny synthetic
    // fixtures and drains within a few seconds — long before any api
    // registry hook approaches its 40s budget. If a flake ever recurs,
    // capping those three packages is the next structural lever (not
    // raising timeouts).
    // This is the structural fix (less oversubscription), NOT another
    // timeout bump — see `feedback_no_band_aid_fixes`. api + web
    // still run in parallel, so wall-clock stays within the 600s
    // quality-gates budget. Don't raise above 4 without re-running
    // the full `turbo test` on an 8-core box to confirm the
    // contention doesn't return.
    poolOptions: {
      forks: {
        maxForks: 3,
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["lib/**/*.ts", "components/**/*.{ts,tsx}", "app/**/*.{ts,tsx}"],
      exclude: ["**/*.test.ts", "**/*.test.tsx"],
    },
  },
  resolve: {
    alias: [
      // Order matters — longer prefixes first, so "@/components/*"
      // resolves before the shorter "@/*" fallback.
      { find: /^@\/components\/(.*)$/, replacement: path.resolve(__dirname, "./components/$1") },
      { find: /^@\/lib\/(.*)$/, replacement: path.resolve(__dirname, "./lib/$1") },
      { find: /^@\/(.*)$/, replacement: path.resolve(__dirname, "./app/$1") },
    ],
  },
  // Sprint 5: force the automatic JSX runtime for component tests so
  // `.tsx` files don't need an `import React from "react"` shim.
  // tsconfig says `jsx: "preserve"` because Next.js owns the runtime
  // in production; vitest runs through esbuild, which needs its own
  // pragma.
  esbuild: {
    jsx: "automatic",
  },
});
