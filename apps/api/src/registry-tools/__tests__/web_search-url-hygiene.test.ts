/**
 * FIXES 2026-08-09 (2a) — a search provider can hand back a redirect string
 * instead of the real page (observed live: Bing's `/goto?url=CAESkQEB…`
 * wrapper — no scheme, no host). Nothing downstream catches it: `hostnameOf`
 * returns null on an unparseable URL and the soft-deny/low-quality filters
 * fail OPEN on that (by design — "don't over-block"). Unlike the low-quality
 * filter (F2, see the sibling test this is modelled on), this check is
 * unconditional — no flag gate — since a non-absolute URL can never resolve
 * to a real page regardless of quality tier.
 *
 * Mocks the Exa test wire (search) and withRLS (capturing the persisted rows) so
 * we assert exactly which sources survived to mint + persist.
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
    {
      title: "Bing redirect wrapper",
      url: "/goto?url=CAESkQEB7keqABC123redirectstring",
      content: "junk",
    },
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
  vi.clearAllMocks();
});

describe("web_search — URL hygiene (2a)", () => {
  it("drops a non-absolute redirect-string result before it mints", async () => {
    searchMock.mockResolvedValue(RESULTS);
    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext(dbReturning([])));
    // Only the real, absolute-URL result survived to mint + persist — the
    // redirect string never reached the model, citations, or the persisted
    // set. Before the fix it would mint, get cited, and 400 on click.
    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.url).toBe("https://example.com/report");
  });

  it("drops a completely empty URL the same way", async () => {
    searchMock.mockResolvedValue({
      results: [
        { title: "No URL", url: "", content: "junk" },
        { title: "Primary report", url: "https://example.com/report", content: "real data" },
      ],
    });
    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext(dbReturning([])));
    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.url).toBe("https://example.com/report");
  });
});
