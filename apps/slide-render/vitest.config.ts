import { defineConfig } from "vitest/config";

/**
 * The renderer's tests. The request checks always run; the drawing tests need a Chromium (see findChromium in
 * src/render.ts) and are skipped, with a note, where none is found.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
