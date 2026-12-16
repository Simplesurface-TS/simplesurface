/**
 * web_search on the registry path: a clean query reaches Exa, and a batch of queries fans out concurrently.
 * The Exa test wire is mocked so the search/extract calls are spies.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchSpy = vi.fn();
const extractSpy = vi.fn();

globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchSpy, extract: extractSpy };

const { default: webSearchTool } = await import("../web_search.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** Minimal context: a SourceRegistry stub + identity. No DB (persist no-ops). */
function buildContext(): ToolExecutionContext {
  return {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: "run-test",
    requestId: "req-test",
    state: { sources: { add: (raw: Record<string, unknown>) => ({ source_id: "s1", ...raw }) } },
  } as unknown as ToolExecutionContext;
}

afterEach(() => {
  searchSpy.mockReset();
  extractSpy.mockReset();
});

describe("web_search — a plain query", () => {
  it("lets a clean query reach Exa.search", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockResolvedValueOnce({ results: [] });
    const ctx = buildContext();
    const input = webSearchTool.schema.parse({
      query: "EV charging market size India 2026",
      max_results: 5,
    });
    await webSearchTool.execute(input, ctx);
    expect(searchSpy).toHaveBeenCalledTimes(1);
  });
});

/**
 * PR-FAST — batch-parallel search. The latency fix: the model hands us
 * every query for a step in one `queries` array and we fan them out
 * concurrently, returning a single merged + de-duplicated source list.
 */
describe("web_search — batch-parallel queries (PR-FAST)", () => {
  // A registry stub that mints a NEW sequential sN id per add() call so
  // we can prove de-dup happens BEFORE add() (one id per unique URL).
  function batchContext(): ToolExecutionContext {
    let n = 0;
    return {
      logger: silentLogger,
      userId: "user-test",
      workspaceId: "ws-test",
      sessionId: "run-test",
      requestId: "req-test",
      state: {
        sources: {
          add: (raw: Record<string, unknown>) => ({ source_id: `s${++n}`, ...raw }),
        },
      },
    } as unknown as ToolExecutionContext;
  }

  it("runs every query in the batch concurrently (one search call each)", async () => {
    process.env.EXA_API_KEY = "test-key";
    let inFlight = 0;
    let maxInFlight = 0;
    searchSpy.mockImplementation(async (q: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight -= 1;
      return { results: [{ title: `T ${q}`, url: `https://x.test/${encodeURIComponent(q)}` }] };
    });
    const ctx = batchContext();
    const input = webSearchTool.schema.parse({ queries: ["alpha", "beta", "gamma"] });
    const res = await webSearchTool.execute(input, ctx);

    expect(searchSpy).toHaveBeenCalledTimes(3);
    // The load-bearing assertion: they overlapped in flight (sequential
    // dispatch would hold this at 1).
    expect(maxInFlight).toBeGreaterThan(1);
    expect("sources" in res.output && res.output.sources?.length).toBe(3);
  });

  it("de-duplicates the same URL surfaced by two queries into one source", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockImplementation(async () => ({
      results: [{ title: "Shared", url: "https://shared.test/page" }],
    }));
    const ctx = batchContext();
    const input = webSearchTool.schema.parse({ queries: ["one", "two"] });
    const res = await webSearchTool.execute(input, ctx);
    // Both queries returned the same URL → exactly one merged source.
    expect("sources" in res.output && res.output.sources?.length).toBe(1);
  });
});
