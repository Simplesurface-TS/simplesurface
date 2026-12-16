/**
 * Unit tests for the `mint_source_for_url` registry tool — Citation-
 * Parity M1 (2026-05-21).
 *
 * What's pinned:
 *   - happy path: tool returns { ok: true, source_id, url, title } for
 *     a fresh URL
 *   - idempotency: a second call with the same URL returns the same
 *     source_id (the knowledge layer dedupes; we just verify the
 *     tool threads the dedup through faithfully)
 *   - context-not-wired: missing db / userId / workspaceId surfaces a
 *     structured ok:false instead of a thrown exception
 *   - mint failure: a thrown error inside the knowledge call surfaces
 *     a structured ok:false with the error message, not a crash
 *   - schema rejects non-URL inputs (relative paths, empty strings)
 *
 * Behavior against a real Postgres (RLS isolation, transaction
 * semantics) is covered by the knowledge-layer integration tests +
 * the moe-runs e2e against staging Cloud SQL. Here we mock
 * createWorkspaceKnowledge so the test stays in-process.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const findOrCreateSourceByUrlMock = vi.fn();

vi.mock("@simplesurface/knowledge", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@simplesurface/knowledge");
  return {
    ...actual,
    createWorkspaceKnowledge: () => ({
      findOrCreateSourceByUrl: findOrCreateSourceByUrlMock,
    }),
  };
});

vi.mock("../../db/with-rls.js", () => ({
  // Pass-through wrapper — the unit test doesn't exercise RLS
  // (covered by db/with-rls.test.ts + skill RLS tests against a real
  // Postgres). We just need the callback to run.
  withRLS: async <T>(_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> =>
    fn({}),
}));

// Import AFTER the mocks so the module-load resolution picks them up.
const { default: mintSourceForUrlTool } = await import("../mint_source_for_url.js");

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    logger: silentLogger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: "run-test",
    requestId: "req-test",
    db: {} as unknown as ToolExecutionContext["db"],
    ...overrides,
  };
}

afterEach(() => {
  findOrCreateSourceByUrlMock.mockReset();
});

describe("mint_source_for_url — happy path", () => {
  it("returns { ok: true, source_id, url, title } for a fresh URL", async () => {
    findOrCreateSourceByUrlMock.mockResolvedValueOnce({
      id: "11111111-1111-1111-1111-111111111111",
      workspaceId: "ws-test",
      type: "web_url",
      reference: { url: "https://example.com/q1" },
      title: "Q1 release",
      contentHash: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      retrievedAt: new Date(),
      createdAt: new Date(),
    });
    const input = mintSourceForUrlTool.schema.parse({
      url: "https://example.com/q1",
      title: "Q1 release",
    });
    const result = (await mintSourceForUrlTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; source_id: string; url: string; title: string };
    };
    expect(result.output.ok).toBe(true);
    expect(result.output.source_id).toBe("11111111-1111-1111-1111-111111111111");
    expect(result.output.url).toBe("https://example.com/q1");
    expect(result.output.title).toBe("Q1 release");
    // C21 — mint now classifies the domain tier (example.com is not in the
    // soft-deny list, and the lookup fail-softs to empty here → 'standard')
    // and threads it to the knowledge layer so the canvas soft-deny gate reads
    // a live workspace_sources.quality_tier.
    expect(findOrCreateSourceByUrlMock).toHaveBeenCalledWith({
      url: "https://example.com/q1",
      title: "Q1 release",
      qualityTier: "standard",
    });
  });

  it("is idempotent — a second call returns the same source_id (knowledge layer dedupes)", async () => {
    const existingRow = {
      id: "22222222-2222-2222-2222-222222222222",
      workspaceId: "ws-test",
      type: "web_url" as const,
      reference: { url: "https://example.com/dup" },
      title: "Dup target",
      contentHash: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      retrievedAt: new Date(),
      createdAt: new Date(),
    };
    findOrCreateSourceByUrlMock.mockResolvedValue(existingRow);
    const input = mintSourceForUrlTool.schema.parse({
      url: "https://example.com/dup",
    });
    const first = (await mintSourceForUrlTool.execute(input, buildContext())) as unknown as {
      output: { source_id: string };
    };
    const second = (await mintSourceForUrlTool.execute(input, buildContext())) as unknown as {
      output: { source_id: string };
    };
    expect(first.output.source_id).toBe(second.output.source_id);
    expect(findOrCreateSourceByUrlMock).toHaveBeenCalledTimes(2);
  });

  it("omits title when the underlying source row has no title", async () => {
    findOrCreateSourceByUrlMock.mockResolvedValueOnce({
      id: "33333333-3333-3333-3333-333333333333",
      workspaceId: "ws-test",
      type: "web_url",
      reference: { url: "https://example.com/no-title" },
      title: null,
      contentHash: null,
      bodyText: null,
      bodyTextFetchedAt: null,
      retrievedAt: new Date(),
      createdAt: new Date(),
    });
    const input = mintSourceForUrlTool.schema.parse({
      url: "https://example.com/no-title",
    });
    const result = (await mintSourceForUrlTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; title: string | null };
    };
    expect(result.output.ok).toBe(true);
    expect(result.output.title).toBeNull();
  });
});

describe("mint_source_for_url — error paths", () => {
  it("returns ok:false with code='context_not_wired' when db is missing", async () => {
    const ctx = buildContext({ db: undefined });
    const input = mintSourceForUrlTool.schema.parse({ url: "https://example.com/x" });
    const result = (await mintSourceForUrlTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
    expect(findOrCreateSourceByUrlMock).not.toHaveBeenCalled();
  });

  it("returns ok:false with code='context_not_wired' when workspaceId is missing", async () => {
    const ctx = buildContext({ workspaceId: undefined });
    const input = mintSourceForUrlTool.schema.parse({ url: "https://example.com/x" });
    const result = (await mintSourceForUrlTool.execute(input, ctx)) as unknown as {
      output: { ok: boolean; code?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("context_not_wired");
  });

  it("returns ok:false with code='mint_failed' when the knowledge call throws", async () => {
    findOrCreateSourceByUrlMock.mockRejectedValueOnce(new Error("simulated db blip"));
    const input = mintSourceForUrlTool.schema.parse({ url: "https://example.com/boom" });
    const result = (await mintSourceForUrlTool.execute(input, buildContext())) as unknown as {
      output: { ok: boolean; code?: string; message?: string };
    };
    expect(result.output.ok).toBe(false);
    expect(result.output.code).toBe("mint_failed");
    expect(result.output.message).toMatch(/simulated db blip/);
  });

  it("schema rejects relative URLs", () => {
    expect(() => mintSourceForUrlTool.schema.parse({ url: "/foo/bar" })).toThrow();
  });

  it("schema rejects empty title (when provided)", () => {
    expect(() =>
      mintSourceForUrlTool.schema.parse({ url: "https://example.com/x", title: "" })
    ).toThrow();
  });
});
