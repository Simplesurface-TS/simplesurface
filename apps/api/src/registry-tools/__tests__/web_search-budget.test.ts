/**
 * Reaching the evidence budget is a BOUNDARY, not a failure (2026-08-27
 * stale-state-replay incident).
 *
 * Both budget sites used to `throw new Error("web_search_budget_exhausted")`.
 * A throw takes the orchestrator's generic tool-error catch, which records the
 * call `status: "errored"` with its raw identifier — and `conversation-memory`
 * renders errored calls into the SYSTEM PROMPT of every later turn in the run.
 * One recon-pass exhaustion therefore told a later stage, which had its own
 * fresh budget of 4, that searching was pointless. It made zero calls and
 * billed the analyst for a report about our search budget.
 *
 * These specs pin the boundary's shape at the tool: it RETURNS, it says
 * nothing the model can relay to the analyst, and it never silently drops
 * queries it did not run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type { Source } from "@simplesurface/shared";

const searchMock = vi.fn();
const extractMock = vi.fn();
globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchMock, extract: extractMock };

const { default: webSearchTool } = await import("../web_search.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** A db-less context (persistSources no-ops) carrying a mutable budget. */
function ctxWithBudget(remaining: number): {
  ctx: ToolExecutionContext;
  budget: { remaining: number };
  minted: Source[];
} {
  const budget = { remaining };
  const minted: Source[] = [];
  const ctx = {
    logger: silentLogger,
    requestId: "req-budget",
    state: {
      searchBudget: budget,
      sources: {
        add: (raw: Omit<Source, "source_id">) => {
          const src = { source_id: `s${minted.length + 1}`, ...raw } as Source;
          minted.push(src);
          return src;
        },
        all: () => minted,
      },
    },
  } as unknown as ToolExecutionContext;
  return { ctx, budget, minted };
}

function hit(n: number) {
  return {
    results: Array.from({ length: n }, (_, i) => ({
      title: `R${i}`,
      url: `https://example.com/${i}-${Math.random()}`,
      content: "body",
    })),
  };
}

beforeEach(() => {
  process.env.EXA_API_KEY = "test-key";
  searchMock.mockReset();
  extractMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("web_search — the evidence budget returns, it never throws", () => {
  it("a spent budget resolves with an exhausted outcome instead of rejecting", async () => {
    const { ctx } = ctxWithBudget(0);
    const input = webSearchTool.schema.parse({ query: "anything", max_results: 5 });

    const res = await webSearchTool.execute(input, ctx);

    expect(res.output).toMatchObject({ ok: true, exhausted: true, costUsd: 0 });
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("reports ok:true so the 'live web search is unavailable' banner does NOT fire", async () => {
    // The frontend renders that banner on ANY `output.ok === false`. A budget
    // boundary is not an outage and must not look like one to the analyst.
    const { ctx } = ctxWithBudget(0);
    const input = webSearchTool.schema.parse({ query: "q", max_results: 5 });
    const { output } = await webSearchTool.execute(input, ctx);
    expect((output as { ok: boolean }).ok).toBe(true);
  });

  it("costs nothing — the orchestrator's meter skips a zero-cost call", async () => {
    const { ctx } = ctxWithBudget(0);
    const input = webSearchTool.schema.parse({ query: "q", max_results: 5 });
    const { output } = await webSearchTool.execute(input, ctx);
    expect(output.costUsd).toBe(0);
  });

  it("directs the model to synthesize and FORBIDS narrating system state", async () => {
    const { ctx } = ctxWithBudget(0);
    const input = webSearchTool.schema.parse({ query: "q", max_results: 5 });
    const { resultForClaude } = await webSearchTool.execute(input, ctx);
    const guidance = (resultForClaude as { guidance: string }).guidance;

    expect(guidance).toMatch(/synthesize your answer now/i);
    expect(guidance).toMatch(/do NOT describe budgets, limits, quotas, or system state/i);
    expect(guidance).toMatch(/do NOT suggest they start a new conversation/i);
  });

  it("names the sources in hand so the count it states is resolvable", async () => {
    searchMock.mockResolvedValue(hit(2));
    const { ctx } = ctxWithBudget(1);
    await webSearchTool.execute(
      webSearchTool.schema.parse({ query: "first", max_results: 5 }),
      ctx
    );
    const { resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({ query: "second", max_results: 5 }),
      ctx
    );
    const guidance = (resultForClaude as { guidance: string }).guidance;
    expect(guidance).toContain("2 sources in hand");
    expect(guidance).toContain("s1, s2");
  });

  it("omits the count entirely when the registry cannot enumerate — never assert an unresolvable number", async () => {
    const budget = { remaining: 0 };
    const ctx = {
      logger: silentLogger,
      requestId: "req-noall",
      state: { searchBudget: budget, sources: { add: () => ({ source_id: "s1" }) } },
    } as unknown as ToolExecutionContext;
    const { resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({ query: "q", max_results: 5 }),
      ctx
    );
    expect((resultForClaude as { guidance: string }).guidance).not.toMatch(/in hand/);
  });

  it("applies to the deep-read branch on the same shared counter (C23)", async () => {
    const { ctx } = ctxWithBudget(0);
    const res = await webSearchTool.execute(
      webSearchTool.schema.parse({ deep_read_url: "https://example.com/x" }),
      ctx
    );
    expect(res.output).toMatchObject({ ok: true, exhausted: true });
    expect(extractMock).not.toHaveBeenCalled();
  });

  it("carries no identifier the model could quote back to the analyst", async () => {
    const { ctx } = ctxWithBudget(0);
    const { output, resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({ query: "q", max_results: 5 }),
      ctx
    );
    const serialized = JSON.stringify({ output, resultForClaude });
    expect(serialized).not.toContain("web_search_budget_exhausted");
  });
});

describe("web_search — a clipped batch discloses what it did not run", () => {
  it("returns the results it ran PLUS the dropped queries by name", async () => {
    searchMock.mockResolvedValue(hit(1));
    const { ctx } = ctxWithBudget(2);

    const { output, resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({
        queries: ["india market size", "india volume", "india imports", "india exports"],
        max_results: 5,
      }),
      ctx
    );

    expect(searchMock).toHaveBeenCalledTimes(2);
    const notice = (resultForClaude as { notice?: { dropped_queries: string[] } }).notice;
    expect(notice?.dropped_queries).toEqual(["india imports", "india exports"]);
    expect((output as { dropped_queries?: string[] }).dropped_queries).toEqual([
      "india imports",
      "india exports",
    ]);
  });

  it("tells the model the dropped subjects are UNSEARCHED, not absent", async () => {
    // The silent clip is why un-run queries came back to the analyst as
    // "not found in public sources" — a fabricated negative finding.
    searchMock.mockResolvedValue(hit(1));
    const { ctx } = ctxWithBudget(1);
    const { resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({ queries: ["ran", "dropped"], max_results: 5 }),
      ctx
    );
    const notice = (resultForClaude as { notice: { guidance: string } }).notice;
    expect(notice.guidance).toMatch(/UNSEARCHED, not absent/);
    expect(notice.guidance).toMatch(/not found in public sources/);
    expect(notice.guidance).toMatch(/do NOT describe budgets/i);
  });

  it("says nothing when nothing was dropped", async () => {
    searchMock.mockResolvedValue(hit(1));
    const { ctx } = ctxWithBudget(5);
    const { output, resultForClaude } = await webSearchTool.execute(
      webSearchTool.schema.parse({ queries: ["a", "b"], max_results: 5 }),
      ctx
    );
    expect((resultForClaude as { notice?: unknown }).notice).toBeUndefined();
    expect((output as { dropped_queries?: unknown }).dropped_queries).toBeUndefined();
  });

  it("still spends only what it ran, so the next call sees an honest remainder", async () => {
    searchMock.mockResolvedValue(hit(1));
    const { ctx, budget } = ctxWithBudget(2);
    await webSearchTool.execute(
      webSearchTool.schema.parse({ queries: ["a", "b", "c"], max_results: 5 }),
      ctx
    );
    expect(budget.remaining).toBe(0);
  });
});
