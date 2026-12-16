import { defineConfig } from "vitest/config";

/**
 * Vitest config for the registry package.
 *
 * Tests live in `__tests__/` (not collocated) because the registry's
 * unit-under-test is the filesystem-scanning loader itself — keeping
 * tests in a sibling tree means the loader's own src/ directory isn't
 * polluted with fixture files during scans.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      // `types.ts` is pure TypeScript type declarations with no
      // runtime code — excluding it keeps the coverage summary honest.
      exclude: ["src/index.ts", "src/types.ts"],
    },
  },
});
