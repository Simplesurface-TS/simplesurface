import type { ToolExecutionContext } from "../src/types.js";

/**
 * Silent logger useful for tests that don't assert on log output.
 */
export const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Build a ToolExecutionContext for tests. Fills the required `logger`
 * slot with a silent implementation; callers override any field they
 * need (e.g. a workspaceId when testing DB-dependent tools).
 */
export function createMockContext(
  overrides: Partial<ToolExecutionContext> = {}
): ToolExecutionContext {
  return {
    logger: silentLogger,
    ...overrides,
  };
}
