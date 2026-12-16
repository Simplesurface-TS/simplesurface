/**
 * Tests for the failover client. We stub both providers directly
 * (so no SDK involvement) and assert:
 *  - happy path: primary answers, fallback never invoked;
 *  - outage: primary throws ProviderOutageError → fallback
 *    invoked, warning logged, span attribute set;
 *  - not-outage: primary throws a passthrough error → fallback
 *    NOT invoked (e.g. rate limits stay on the primary);
 *  - double failure: primary outage + fallback error → the
 *    fallback's error propagates (no retry loop).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFailoverClient } from "../failover-client.js";
import { ProviderOutageError } from "../errors.js";
import { staticKeyResolver } from "../byok-resolver.js";
import type {
  GenerateParams,
  GenerateResponse,
  LlmProvider,
  ProviderContext,
  ProviderMessage,
} from "../types.js";

// Mock the telemetry helpers module so we can observe the
// span-attribute call without needing an active OTel span.
const addSpanAttributesSpy = vi.fn();
vi.mock("../../lib/telemetry-helpers.js", () => ({
  addSpanAttributes: (...args: unknown[]) => addSpanAttributesSpy(...args),
  withSpan: <T>(_n: string, _a: unknown, fn: () => Promise<T>) => fn(),
  tracer: {},
}));

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ProviderContext> = {}): ProviderContext {
  return {
    orgId: "org-test",
    logger: silentLogger,
    resolveApiKey: staticKeyResolver({ anthropic: "sk-a", openai: "sk-o" }),
    ...overrides,
  };
}

function buildParams(): GenerateParams {
  return {
    model: "claude-sonnet-4-5-20250929",
    system: "sys",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] } satisfies ProviderMessage],
    tools: [],
    maxTokens: 1024,
    cacheSystemAndTools: true,
  };
}

function stubProvider(
  name: "anthropic" | "openai",
  impl: (params: GenerateParams, context: ProviderContext) => Promise<GenerateResponse>
): LlmProvider {
  return { name, generate: impl };
}

function canned(provider: "anthropic" | "openai", text: string): GenerateResponse {
  return {
    provider,
    model: provider === "anthropic" ? "claude-sonnet-4-5-20250929" : "gpt-4o-2024-11-20",
    content: [{ type: "text", text }],
    stopReason: "end_turn",
    usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
  };
}

beforeEach(() => {
  addSpanAttributesSpy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createFailoverClient — happy path", () => {
  it("returns the primary's response and never calls the fallback", async () => {
    let fallbackCalls = 0;
    const primary = stubProvider("anthropic", async () => canned("anthropic", "primary ok"));
    const fallback = stubProvider("openai", async () => {
      fallbackCalls += 1;
      return canned("openai", "fallback");
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    const response = await client.generate(buildParams(), buildContext());
    expect(response.provider).toBe("anthropic");
    expect(response.content).toEqual([{ type: "text", text: "primary ok" }]);
    expect(fallbackCalls).toBe(0);
    expect(addSpanAttributesSpy).not.toHaveBeenCalled();
  });

  it("reports the primary's name via the client's .name field", () => {
    const primary = stubProvider("anthropic", async () => canned("anthropic", "x"));
    const fallback = stubProvider("openai", async () => canned("openai", "x"));
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    expect(client.name).toBe("anthropic");
  });
});

describe("createFailoverClient — outage flip", () => {
  it("calls the fallback when the primary throws ProviderOutageError", async () => {
    let fallbackCalls = 0;
    const primary = stubProvider("anthropic", async () => {
      throw new ProviderOutageError("anthropic", "HTTP 529 overloaded", { httpStatus: 529 });
    });
    const fallback = stubProvider("openai", async () => {
      fallbackCalls += 1;
      return canned("openai", "fallback ok");
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });

    const response = await client.generate(buildParams(), buildContext());
    expect(fallbackCalls).toBe(1);
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([{ type: "text", text: "fallback ok" }]);
  });

  it("clears provider-native model ids before cross-provider buffered fallback", async () => {
    let fallbackModel: string | undefined;
    const primary = stubProvider("openai", async () => {
      throw new ProviderOutageError("openai", "stream closed early", { httpStatus: 503 });
    });
    const fallback = stubProvider("anthropic", async (params) => {
      fallbackModel = params.model;
      return canned("anthropic", "fallback ok");
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    const params = { ...buildParams(), model: "gpt-4o-2024-11-20" };

    await client.generate(params, buildContext());

    expect(fallbackModel).toBe("");
  });

  it("clears provider-native model ids before cross-provider streaming fallback", async () => {
    let fallbackModel: string | undefined;
    const primary: LlmProvider = {
      name: "openai",
      generate: async () => canned("openai", "unused"),
      generateStream: async () => {
        throw new ProviderOutageError("openai", "stream closed early", {
          httpStatus: 503,
        });
      },
    };
    const fallback: LlmProvider = {
      name: "anthropic",
      generate: async () => canned("anthropic", "unused"),
      generateStream: async (params, _context, onDelta) => {
        fallbackModel = params.model;
        await onDelta("fallback ok");
        return canned("anthropic", "fallback ok");
      },
    };
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    const params = { ...buildParams(), model: "gpt-4o-2024-11-20" };

    await client.generateStream?.(params, buildContext(), () => {});

    expect(fallbackModel).toBe("");
  });

  it("emits a structured warn log with orgId + primary + reason", async () => {
    const warns: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    const logger = {
      info: () => {},
      warn: (msg: string, meta?: Record<string, unknown>) => warns.push({ msg, meta }),
      error: () => {},
    };
    const primary = stubProvider("anthropic", async () => {
      throw new ProviderOutageError("anthropic", "HTTP 529 overloaded", { httpStatus: 529 });
    });
    const fallback = stubProvider("openai", async () => canned("openai", "ok"));
    const client = createFailoverClient({ primary, fallback, logger });
    await client.generate(buildParams(), buildContext({ orgId: "org-beta" }));
    expect(warns).toHaveLength(1);
    expect(warns[0].msg).toMatch(/primary outage/i);
    expect(warns[0].meta?.orgId).toBe("org-beta");
    expect(warns[0].meta?.primary).toBe("anthropic");
    expect(warns[0].meta?.reason).toContain("529");
    expect(warns[0].meta?.httpStatus).toBe(529);
  });

  it("tags the active span with moe.llm_failover=true on the flip", async () => {
    const primary = stubProvider("anthropic", async () => {
      throw new ProviderOutageError("anthropic", "outage", { httpStatus: 503 });
    });
    const fallback = stubProvider("openai", async () => canned("openai", "ok"));
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    await client.generate(buildParams(), buildContext());
    expect(addSpanAttributesSpy).toHaveBeenCalledTimes(1);
    const attrs = addSpanAttributesSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(attrs["moe.llm_failover"]).toBe(true);
    expect(attrs["moe.llm_failover_from"]).toBe("anthropic");
    expect(attrs["moe.llm_failover_reason"]).toBe("http_503");
  });
});

describe("createFailoverClient — not-outage passthrough", () => {
  it("does NOT flip on a rate-limit error (propagates primary error)", async () => {
    let fallbackCalls = 0;
    const primary = stubProvider("anthropic", async () => {
      // Rate-limit errors pass through anthropic.ts' retry loop
      // and bubble up as plain Errors (not ProviderOutageError).
      const err = Object.assign(new Error("rate_limit 429"), { status: 429 });
      throw err;
    });
    const fallback = stubProvider("openai", async () => {
      fallbackCalls += 1;
      return canned("openai", "should-not-run");
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    await expect(client.generate(buildParams(), buildContext())).rejects.toThrow(/rate_limit/);
    expect(fallbackCalls).toBe(0);
    expect(addSpanAttributesSpy).not.toHaveBeenCalled();
  });

  it("does NOT flip on an HTTP 400 bad-request error", async () => {
    let fallbackCalls = 0;
    const primary = stubProvider("anthropic", async () => {
      throw Object.assign(new Error("bad request"), { status: 400 });
    });
    const fallback = stubProvider("openai", async () => {
      fallbackCalls += 1;
      return canned("openai", "should-not-run");
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    await expect(client.generate(buildParams(), buildContext())).rejects.toThrow(/bad request/);
    expect(fallbackCalls).toBe(0);
  });

  it("propagates the FALLBACK error when both providers fail (no retry to primary)", async () => {
    let primaryCalls = 0;
    const primary = stubProvider("anthropic", async () => {
      primaryCalls += 1;
      throw new ProviderOutageError("anthropic", "down", { httpStatus: 529 });
    });
    const fallback = stubProvider("openai", async () => {
      throw Object.assign(new Error("openai also down"), { status: 503 });
    });
    const client = createFailoverClient({ primary, fallback, logger: silentLogger });
    await expect(client.generate(buildParams(), buildContext())).rejects.toThrow();
    // Primary called exactly once — failover doesn't retry it.
    expect(primaryCalls).toBe(1);
  });
});
