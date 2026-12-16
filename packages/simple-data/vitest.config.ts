import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 20_000,
    // Several test files share one physical Postgres test DB and some
    // (integration.test.ts) TRUNCATE CASCADE it. Running files in parallel
    // (vitest's default) lets one file's truncate wipe another's fixtures
    // mid-run — force sequential file execution to avoid that cross-file race.
    fileParallelism: false,
  },
});
