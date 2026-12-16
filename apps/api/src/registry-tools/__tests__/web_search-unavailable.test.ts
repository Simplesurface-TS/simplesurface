/**
 * Issue #1-follow-up — a Exa auth/rate-limit/outage/not-configured
 * failure must return the classified, non-throwing `{ok:false, code,
 * reason}` shape (mirrors generate_image.ts) instead of an uncaught throw
 * the orchestrator's generic catch hands to Claude as free text to
 * paraphrase (issue #1's "service limitation" bug). See also this same
 * contract locked at the eval-matrix layer: ../../evals/matrix/search-unavailable.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchSpy = vi.fn();
const extractSpy = vi.fn();

globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchSpy, extract: extractSpy };

const { default: webSearchTool } = await import("../web_search.js");

function buildContext(
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
): ToolExecutionContext {
  let n = 0;
  return {
    logger,
    userId: "user-test",
    workspaceId: "ws-test",
    sessionId: "run-test",
    requestId: "req-test",
    state: {
      sources: { add: (raw: Record<string, unknown>) => ({ source_id: `s${++n}`, ...raw }) },
    },
  } as unknown as ToolExecutionContext;
}

const ORIGINAL_EXA_KEY = process.env.EXA_API_KEY;

afterEach(() => {
  searchSpy.mockReset();
  extractSpy.mockReset();
  process.env.EXA_API_KEY = ORIGINAL_EXA_KEY;
});

describe("web_search — classified, non-throwing failure shape", () => {
  it("not_configured: missing EXA_API_KEY returns ok:false instead of throwing", async () => {
    delete process.env.EXA_API_KEY;
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext(logger));

    expect(res.output).toMatchObject({ ok: false, code: "not_configured", costUsd: 0 });
    expect(res.resultForClaude).toMatchObject({ ok: false, code: "not_configured" });
    // The message explicitly instructs the model not to invent a vague
    // "service limitation" excuse (issue #1) — it necessarily contains that
    // phrase as part of the instruction, so assert the honest framing
    // instead of the phrase's absence.
    expect((res.resultForClaude as { message: string }).message).toMatch(/unavailable right now/i);
    expect(logger.warn).toHaveBeenCalledWith(
      "moe.web_search.unavailable",
      expect.objectContaining({ code: "not_configured", classified: true })
    );
  });

  it("auth: a Exa 401 classifies as ok:false code:auth", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("401 Error: Unauthorized: missing or invalid API key."));
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "auth" });
  });

  it("rate_limited: a 429 message classifies as ok:false code:rate_limited", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("429 Error: rate limit exceeded"));
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "rate_limited" });
  });

  it("unavailable: a 5xx/timeout message classifies as ok:false code:unavailable", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(
      new Error("An unexpected error occurred while making the request. Error: 503")
    );
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "unavailable" });
  });

  it("conservative floor: unrecognized error text still returns ok:false (generic code), and logs the raw string unclassified", async () => {
    process.env.EXA_API_KEY = "test-key";
    const weirdMessage = "Exa changed their error copy: teapot on fire";
    searchSpy.mockRejectedValue(new Error(weirdMessage));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext(logger));

    // The failure mode CPO named explicitly: an error we don't recognize
    // must NOT fall through to model-narrated prose — it still gets the
    // honest banner, just with the generic code.
    expect(res.output).toMatchObject({ ok: false, code: "search_unavailable" });
    expect(logger.warn).toHaveBeenCalledWith(
      "moe.web_search.unavailable",
      expect.objectContaining({
        code: "search_unavailable",
        classified: false,
        reason: weirdMessage,
      })
    );
  });

  it("deep_read: an extract failure classifies the same way as a search failure", async () => {
    process.env.EXA_API_KEY = "test-key";
    extractSpy.mockRejectedValue(new Error("401 Error: Unauthorized"));
    const input = webSearchTool.schema.parse({ deep_read_url: "https://example.com/page" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "auth" });
    expect(res.resultForClaude).toMatchObject({ ok: false, code: "auth" });
  });

  it("partial batch: one query fails, another succeeds — returns the successful results, not ok:false", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValueOnce(new Error("401 Error: Unauthorized")).mockResolvedValueOnce({
      results: [{ title: "T", url: "https://ok.example.com", content: "body" }],
    });
    const input = webSearchTool.schema.parse({ queries: ["q1", "q2"] });
    const res = await webSearchTool.execute(input, buildContext());

    // A mixed batch is never-fail-the-run: whatever succeeded still returns.
    expect((res.output as { ok?: boolean }).ok).not.toBe(false);
    expect((res.output as { sources: unknown[] }).sources).toHaveLength(1);
  });

  it("total batch failure: every query fails — returns ok:false with the real summed spend from any billed queries", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("503 Error: service unavailable"));
    const input = webSearchTool.schema.parse({ queries: ["q1", "q2"] });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "unavailable", costUsd: 0 });
  });
});
