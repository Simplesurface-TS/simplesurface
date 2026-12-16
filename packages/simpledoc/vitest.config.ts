import { defineConfig } from "vitest/config";

/**
 * Vitest config for the simpledoc package.
 *
 * Tests live under `src/__tests__/`. The suite is pure-Node: it
 * exercises the markdown<->doc serializer, plaintext/word-count
 * extraction, and the Yjs state helpers, none of which touch a DOM.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts", "src/client.ts"],
    },
  },
});
