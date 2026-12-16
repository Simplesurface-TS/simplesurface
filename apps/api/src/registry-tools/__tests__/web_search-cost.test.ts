/**
 * Exa cost reporting (repo-review C1, 2026-07-02).
 *
 * web_search is the single most-called paid tool in a research run, but
 * it never reported `costUsd`, so the orchestrator's tool-metering site
 * (extractToolCostUsd > 0 → recordMetered) treated every Exa call as
 * free. These specs pin the per-call cost on both branches so a future
 * refactor can't silently drop the field and reopen the leak.
 *
 * Rates (docs.exa.com/documentation/api-credits, checked 2026-07-02):
 * basic search = 1 credit/query; advanced extract = 0.4 credits/URL;
 * $0.008/credit pay-as-you-go list price.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchMock = vi.fn();
const extractMock = vi.fn();
globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchMock, extract: extractMock };

const { default: webSearchTool } = await import("../web_search.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** Minimal context: a source registry, no DB (persistSources no-ops). */
function buildContext(): ToolExecutionContext {
  let n = 0;
  return {
    logger: silentLogger,
    requestId: "req-1",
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
  searchMock.mockReset();
  extractMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("web_search — Exa cost reporting (C1)", () => {
  it("a single search reports one basic-search credit ($0.008)", async () => {
    searchMock.mockResolvedValue({
      results: [{ title: "R", url: "https://example.com/r", content: "body" }],
    });

    const input = webSearchTool.schema.parse({ query: "ev market share india", max_results: 5 });
    const result = await webSearchTool.execute(input, buildContext());

    expect(result.output.costUsd).toBeCloseTo(0.008, 9);
    expect(result.output).toMatchObject({ operation: "exa.search" });
  });

  it("a batch of N queries reports N credits", async () => {
    searchMock.mockResolvedValue({
      results: [{ title: "R", url: "https://example.com/r", content: "body" }],
    });

    const input = webSearchTool.schema.parse({
      queries: ["tata motors ev sales", "mg motor ev sales", "mahindra ev sales"],
      max_results: 5,
    });
    const result = await webSearchTool.execute(input, buildContext());

    expect(searchMock).toHaveBeenCalledTimes(3);
    expect(result.output.costUsd).toBeCloseTo(0.024, 9);
  });

  it("a zero-result search still reports its cost (Exa bills the request)", async () => {
    searchMock.mockResolvedValue({ results: [] });

    const input = webSearchTool.schema.parse({ query: "no hits", max_results: 5 });
    const result = await webSearchTool.execute(input, buildContext());

    expect((result.output as { sources: unknown[] }).sources).toEqual([]);
    expect(result.output.costUsd).toBeCloseTo(0.008, 9);
    expect(result.output).toMatchObject({ operation: "exa.search" });
  });

  it("deep_read reports one advanced extract (0.4 credits = $0.0032)", async () => {
    extractMock.mockResolvedValue({
      results: [{ title: "Page", rawContent: "Full page body." }],
      failedResults: [],
    });

    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/page" });
    const result = await webSearchTool.execute(input, buildContext());

    expect(result.output.costUsd).toBeCloseTo(0.0032, 9);
    expect(result.output).toMatchObject({ operation: "exa.contents" });
  });

  it("cost is a positive finite number the orchestrator meter accepts", async () => {
    // Mirrors extractToolCostUsd's acceptance predicate — the field must
    // survive it or the event is silently skipped.
    searchMock.mockResolvedValue({ results: [] });
    const input = webSearchTool.schema.parse({ query: "q", max_results: 5 });
    const { output } = await webSearchTool.execute(input, buildContext());

    expect(typeof output.costUsd).toBe("number");
    expect(Number.isFinite(output.costUsd)).toBe(true);
    expect(output.costUsd).toBeGreaterThan(0);
  });
});

describe("web_search — deep-read draws on the shared search budget (C23)", () => {
  /** A db-less context (persist no-ops) carrying a mutable search budget. */
  function ctxWithBudget(remaining: number): {
    ctx: ToolExecutionContext;
    budget: { remaining: number };
  } {
    let n = 0;
    const budget = { remaining };
    const ctx = {
      logger: silentLogger,
      requestId: "req-budget",
      state: {
        searchBudget: budget,
        sources: {
          add: (raw: Record<string, unknown>) => {
            n += 1;
            return { source_id: `s${n}`, ...raw };
          },
        },
      },
    } as unknown as ToolExecutionContext;
    return { ctx, budget };
  }

  it("a deep read decrements the shared budget by one (same anchor as a search)", async () => {
    extractMock.mockResolvedValue({
      results: [{ title: "T", rawContent: "a substantive page body" }],
      failedResults: [],
    });
    const { ctx, budget } = ctxWithBudget(3);
    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/x" });
    await webSearchTool.execute(input, ctx);
    expect(budget.remaining).toBe(2);
  });

  it("refuses a deep read once the budget is exhausted — no uncapped reads", async () => {
    const { ctx } = ctxWithBudget(0);
    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/x" });
    // Inverted 2026-08-27: this used to assert `rejects.toThrow(...)`. The
    // refusal is unchanged — what changed is HOW it is reported. A throw was
    // recorded as `status: "errored"` with its raw identifier, which
    // conversation-memory replayed into the system prompt of every later turn
    // in the run. A normal return never reaches that branch.
    const res = await webSearchTool.execute(input, ctx);
    expect(res.output).toMatchObject({ ok: true, exhausted: true, costUsd: 0 });
    // The costly extract call never fired — the budget gate is BEFORE it.
    expect(extractMock).not.toHaveBeenCalled();
  });

  it("no budget in context (chat / shallow) → a deep read stays unlimited", async () => {
    extractMock.mockResolvedValue({
      results: [{ title: "T", rawContent: "body" }],
      failedResults: [],
    });
    let n = 0;
    const ctx = {
      logger: silentLogger,
      requestId: "req-nobudget",
      state: {
        sources: {
          add: (raw: Record<string, unknown>) => {
            n += 1;
            return { source_id: `s${n}`, ...raw };
          },
        },
      },
    } as unknown as ToolExecutionContext;
    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/x" });
    await expect(webSearchTool.execute(input, ctx)).resolves.toBeDefined();
  });
});
