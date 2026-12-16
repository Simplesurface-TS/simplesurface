import { defineConfig } from "vitest/config";

/** The sheets engine's tests: pure Node, under src/__tests__ (fixtures built the way Moe's xlsx skill builds a model). */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.ts"],
  },
});
