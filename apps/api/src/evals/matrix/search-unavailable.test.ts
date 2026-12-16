/**
 * LOCK cell — fail/search-unavailable (cells.ts) / CONTRACT failure-11.
 *
 * Tenet: a tool auth/rate-limit/outage/not-configured failure must reach the
 * model and the analyst as a DISTINCT, honest signal — never a raw throw the
 * orchestrator's generic tool-error catch hands to Claude as free text to
 * paraphrase into invented prose (issue #1: a Exa 401 became "service
 * limitation"). `web_search` (registry-tools/web_search.ts) classifies the
 * failure and returns it as a normal (non-throwing) `{ok:false, code,
 * reason}` result — the same shape `generate_image.ts` already uses — so it
 * arrives as a `tool_call:completed` event the client can render an honest
 * banner from, not a `tool_call:errored` whose only client-side effect
 * today is clearing a loading label.
 *
 * This asserts the TARGET behavior (status: covered): every failure class
 * CPO named (not_configured / auth / rate_limited / unavailable) classifies
 * correctly, AND — the conservative floor CPO set as a hard condition — an
 * error whose text the classifier does NOT recognize still returns
 * `ok:false` with the generic `search_unavailable` code rather than
 * propagating as a throw. The banner-worthy signal is `ok:false` itself,
 * not successful classification, so a future change to a provider's error
 * copy degrades to a slightly-less-specific honest banner, never silently
 * back to model-narrated fiction.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const searchSpy = vi.fn();
const extractSpy = vi.fn();

globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = { search: searchSpy, extract: extractSpy };

const { default: webSearchTool } = await import("../../registry-tools/web_search.js");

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

describe("LOCK failure-11 — web_search returns a classified, non-throwing failure (never a raw throw)", () => {
  it("never throws on a provider failure — execute() always resolves", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("401 Error: Unauthorized"));
    const input = webSearchTool.schema.parse({ query: "anything" });

    await expect(webSearchTool.execute(input, buildContext())).resolves.toBeDefined();
  });

  it("every failure class CPO named classifies to its own code", async () => {
    process.env.EXA_API_KEY = "test-key";
    const cases: Array<[string, string]> = [
      ["401 Error: Unauthorized: missing or invalid API key.", "auth"],
      ["429 Error: rate limit exceeded", "rate_limited"],
      ["An unexpected error occurred while making the request. Error: 503", "unavailable"],
    ];
    for (const [message, expectedCode] of cases) {
      searchSpy.mockReset();
      searchSpy.mockRejectedValueOnce(new Error(message));
      const input = webSearchTool.schema.parse({ query: "anything" });
      const res = await webSearchTool.execute(input, buildContext());
      expect(res.output, `message: ${message}`).toMatchObject({ ok: false, code: expectedCode });
    }
  });

  it("not_configured (missing EXA_API_KEY) classifies without ever calling Exa", async () => {
    delete process.env.EXA_API_KEY;
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "not_configured" });
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it("conservative floor — unrecognized provider error text still returns ok:false, never propagates as a throw", async () => {
    process.env.EXA_API_KEY = "test-key";
    // Deliberately NOT matching any known pattern (no digits, no
    // auth/rate-limit/5xx keywords) — simulates Exa changing their error
    // copy to something the classifier has never seen.
    searchSpy.mockRejectedValue(new Error("teapot is on fire, please send help"));
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    expect(res.output).toMatchObject({ ok: false, code: "search_unavailable" });
    expect(res.resultForClaude).toMatchObject({ ok: false, code: "search_unavailable" });
  });

  it("the resultForClaude message never contains the retired 'service limitation' non-answer", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("401 Error: Unauthorized"));
    const input = webSearchTool.schema.parse({ query: "anything" });
    const res = await webSearchTool.execute(input, buildContext());

    const message = (res.resultForClaude as { message: string }).message;
    // The message explicitly tells the model not to invent a vague excuse —
    // it names the retired phrase as an instruction, not a standalone claim.
    expect(message).toMatch(/do NOT say "service limitation"/);
  });

  it("emits one distinct, greppable structured log line per failure (the Cloud Logging counter's filter target)", async () => {
    process.env.EXA_API_KEY = "test-key";
    searchSpy.mockRejectedValue(new Error("401 Error: Unauthorized"));
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const input = webSearchTool.schema.parse({ query: "anything" });
    await webSearchTool.execute(input, buildContext(logger));

    expect(logger.warn).toHaveBeenCalledWith(
      "moe.web_search.unavailable",
      expect.objectContaining({ code: "auth" })
    );
  });
});
