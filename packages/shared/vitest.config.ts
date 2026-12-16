import { defineConfig } from "vitest/config";

/**
 * Vitest config for the shared package.
 *
 * This package has zero browser/Node runtime dependencies —
 * it's pure types and Zod schemas — so we use the default
 * Node environment and keep the config deliberately minimal.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
    },
  },
});
