/**
 * Phase 1b — web_search persists the fuller fetched body into
 * moe_sources.body_text (the grounding judge's input in Phase 1c).
 *
 * Mocks the Exa test wire (search + extract) and withRLS (pass-through, capturing
 * the insert values) so we can assert exactly what body_text each branch
 * writes — without a real Exa call or DB.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchMock = vi.fn();
const extractMock = vi.fn();
globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchMock, extract: extractMock };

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

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** Context with a DB (so persist runs) + a registry that mints s1, s2, … */
function buildContext(): ToolExecutionContext {
  let n = 0;
  return {
    logger: silentLogger,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "sess-1",
    requestId: "req-1",
    db: {} as unknown as ToolExecutionContext["db"],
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

beforeEach(() => {
  process.env.EXA_API_KEY = "test-key";
  insertedValues = null;
  searchMock.mockReset();
  extractMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("web_search — body_text persistence (Phase 1b)", () => {
  it("search mode persists the fuller result content as body_text", async () => {
    const longContent =
      "Tata Motors led India's electric passenger-vehicle market in 2024 with a commanding share, ahead of MG Motor and Mahindra. ".repeat(
        5
      );
    searchMock.mockResolvedValue({
      results: [{ title: "EV 2024", url: "https://example.com/ev", content: longContent }],
    });

    const input = webSearchTool.schema.parse({ query: "top EV makers India 2024", max_results: 5 });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues).toHaveLength(1);
    const row = insertedValues![0]!;
    expect(row.sourceId).toBe("s1");
    // body_text is the fuller content (richer than the 400-char excerpt).
    expect(row.bodyText).toBe(longContent);
    expect((row.excerpt as string).length).toBeLessThanOrEqual(400);
  });

  it("deep_read mode persists the extracted page as body_text", async () => {
    const page = "Full extracted page body about the Greater Tokyo Area population of ~37 million.";
    extractMock.mockResolvedValue({
      results: [{ title: "Tokyo", rawContent: page }],
      failedResults: [],
    });

    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/tokyo" });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.bodyText).toBe(page);
  });

  it("a result with empty content persists a null body_text (no false body)", async () => {
    searchMock.mockResolvedValue({
      results: [{ title: "Empty", url: "https://example.com/empty", content: "" }],
    });

    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.bodyText).toBeNull();
  });

  it("caps body_text at the 12k judge ceiling", async () => {
    const huge = "x".repeat(20_000);
    searchMock.mockResolvedValue({
      results: [{ title: "Huge", url: "https://example.com/huge", content: huge }],
    });

    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext());

    expect((insertedValues![0]!.bodyText as string).length).toBe(12_000);
  });
});

describe("web_search — read_status persistence (Phase 2, flag MOE_DEEP_READ_STATUS)", () => {
  const prev = process.env.MOE_DEEP_READ_STATUS;
  afterEach(() => {
    if (prev === undefined) delete process.env.MOE_DEEP_READ_STATUS;
    else process.env.MOE_DEEP_READ_STATUS = prev;
  });

  it("deep_read persists read_status when the flag is ON (degraded on a thin wall)", async () => {
    process.env.MOE_DEEP_READ_STATUS = "1";
    extractMock.mockResolvedValue({
      results: [{ title: "Wall", rawContent: "Please accept cookies to continue." }],
      failedResults: [],
    });

    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/wall" });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues).toHaveLength(1);
    expect(insertedValues![0]!.readStatus).toBe("degraded");
  });

  it("deep_read persists read_status 'ok' for a substantive page when the flag is ON", async () => {
    process.env.MOE_DEEP_READ_STATUS = "1";
    const page =
      "A substantive, fully-extracted article body well past the thin threshold. ".repeat(20);
    extractMock.mockResolvedValue({
      results: [{ title: "Real", rawContent: page }],
      failedResults: [],
    });

    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/real" });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues![0]!.readStatus).toBe("ok");
  });

  it("persists a null read_status when the flag is OFF (byte-for-byte today)", async () => {
    delete process.env.MOE_DEEP_READ_STATUS;
    extractMock.mockResolvedValue({
      results: [{ title: "Wall", rawContent: "Please accept cookies to continue." }],
      failedResults: [],
    });

    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/wall" });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues![0]!.readStatus).toBeNull();
  });

  it("search-result rows always persist a null read_status", async () => {
    process.env.MOE_DEEP_READ_STATUS = "1";
    searchMock.mockResolvedValue({
      results: [{ title: "S", url: "https://example.com/s", content: "some content" }],
    });

    const input = webSearchTool.schema.parse({ query: "x", max_results: 5 });
    await webSearchTool.execute(input, buildContext());

    expect(insertedValues![0]!.readStatus).toBeNull();
  });
});
