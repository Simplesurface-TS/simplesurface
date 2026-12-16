/**
 * F2 — the low-quality source filter (MOE_LOW_QUALITY_FILTER). A domain tiered
 * 'low_quality' in source_domain_tiers is DROPPED from search results before it
 * mints, so it never reaches the model, the citation list, or the search
 * budget (the stricter sibling of soft-deny, which keeps the body in context).
 *
 * Mocks the Exa test wire (search) and withRLS (capturing the persisted rows) so we
 * assert exactly which sources survived to mint + persist. The db mock's
 * source_domain_tiers query returns the low-quality domain list.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchMock = vi.fn();
globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchMock, extract: vi.fn() };

let insertedValues: Array<Record<string, unknown>> | null = null;
vi.mock("../../db/with-rls.js", () => ({
  withRLS: async <T>(_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const tx = {
      insert: () => ({
        values: (v: Array<Record<string, unknown>>) => {
          insertedValues = v;
          return { onConflictDoNothing: () => Promise.resolve(undefined) };
        },
      }),
    };
    return fn(tx as unknown as Parameters<typeof fn>[0]);
  },
}));

const { default: webSearchTool } = await import("../web_search.js");
const { __resetSoftDenyCache } = await import("../../lib/source-quality.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** A db whose source_domain_tiers query returns the given domain rows. */
function dbReturning(rows: Array<{ domain: string }>): ToolExecutionContext["db"] {
  return {
    select: () => ({ from: () => ({ where: () => Promise.resolve(rows) }) }),
  } as unknown as ToolExecutionContext["db"];
}

function buildContext(db: ToolExecutionContext["db"]): ToolExecutionContext {
  let n = 0;
  return {
    logger: silentLogger,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "sess-1",
    requestId: "req-1",
    db,
    state: {
      sources: {
        add: (raw: Record<string, unknown>) => {
          n += 1;
          return { source_id: `s${n}`, ...raw };
        },
      },
    },
  } as unknown as ToolExecutionContext;
}

const RESULTS = {
  results: [
    { title: "FB group post", url: "https://www.facebook.com/groups/x", content: "junk" },
    { title: "Primary report", url: "https://example.com/report", content: "real data" },
  ],
};

beforeEach(() => {
  process.env.EXA_API_KEY = "test-key";
  insertedValues = null;
  searchMock.mockReset();
  __resetSoftDenyCache();
});

afterEach(() => {
  delete process.env.MOE_LOW_QUALITY_FILTER;
  vi.clearAllMocks();
});

describe("web_search — low-quality filter (F2)", () => {
  it("drops a low-quality-domain result before it mints (flag on)", async () => {
    process.env.MOE_LOW_QUALITY_FILTER = "1";
    searchMock.mockResolvedValue(RESULTS);
    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext(dbReturning([{ domain: "facebook.com" }])));
    // Only the primary source survived to mint + persist — facebook never
    // reached the model, citations, or the persisted set.
    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.url).toBe("https://example.com/report");
  });

  it("keeps everything when the flag is off (byte-for-byte today)", async () => {
    searchMock.mockResolvedValue(RESULTS);
    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext(dbReturning([{ domain: "facebook.com" }])));
    expect(insertedValues).toHaveLength(2);
  });
});
