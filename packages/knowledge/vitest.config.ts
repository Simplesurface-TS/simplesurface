import { defineConfig } from "vitest/config";

/**
 * Vitest config for the knowledge package.
 *
 * Tests live next to source under `src/__tests__/` per the predicate
 * spec's worked-example fixtures pattern (each predicate's claim shape
 * is validated against 2-3 fixtures from spec §8).
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      // Pure type-declaration files have no runtime code — excluding them
      // keeps the coverage summary honest. Predicates/_index.ts is a
      // re-export aggregator with no logic of its own.
      exclude: ["src/index.ts", "src/types.ts", "src/predicates/_index.ts"],
    },
  },
});
