/**
 * LOCK cell — fail/no-results (cells.ts) / CONTRACT failure-5 + tenet-2
 * (never refuse).
 *
 * When a search returns zero hits, the contract wants an EXPLICIT no-results
 * signal handed to the model (so it can honestly say "I found nothing for X"
 * and still answer best-effort) — not a bare empty array the model has to
 * infer from. Today `web_search` (registry-tools/web_search.ts) just returns
 * `{ sources: [] }` in both the frontend `output` and the model-facing
 * `resultForClaude`, with no `no_results` / `searched` / `queries` marker.
 *
 * This PINS the current (gap) behavior (status: red): a no-hit search is
 * indistinguishable from any other empty payload — no explicit signal.
 *
 * TODO(invert): once a chunk adds an explicit no-results signal to the
 * tool result (e.g. `resultForClaude.no_results: true` + the queries that
 * came back empty), flip this to assert the signal is present.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchSpy = vi.fn();
const extractSpy = vi.fn();

globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchSpy, extract: extractSpy };

const { default: webSearchTool } = await import("../../registry-tools/web_search.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(): ToolExecutionContext {
  let n = 0;
  return {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: "run-test",
    requestId: "req-test",
    state: {
      sources: { add: (raw: Record<string, unknown>) => ({ source_id: `s${++n}`, ...raw }) },
    },
  } as unknown as ToolExecutionContext;
}

afterEach(() => {
  searchSpy.mockReset();
  extractSpy.mockReset();
});

describe("LOCK failure-5 — web_search returns no explicit no-results signal (gap)", () => {
  it("returns a bare empty sources array with no no_results marker on a zero-hit search", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockResolvedValueOnce({ results: [] });
    const input = webSearchTool.schema.parse({ query: "a query that finds nothing" });
    const res = await webSearchTool.execute(input, buildContext());

    // The search ran …
    expect(searchSpy).toHaveBeenCalledTimes(1);
    // … and both payloads are just an empty array.
    expect((res.output as { sources: unknown[] }).sources).toEqual([]);
    expect("sources" in res.resultForClaude).toBe(true);
    expect((res.resultForClaude as { sources: unknown[] }).sources).toEqual([]);

    // CURRENT (gap) behavior: nothing on the result distinguishes "searched,
    // found nothing" from any other empty payload. No explicit signal exists.
    const blob = JSON.stringify(res);
    expect(/"no_results"/.test(blob)).toBe(false);
    expect(/"noResults"/.test(blob)).toBe(false);
    expect(/"searched"/.test(blob)).toBe(false);
  });
});
