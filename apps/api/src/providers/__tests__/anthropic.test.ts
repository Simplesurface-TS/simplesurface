/**
 * Tests for the Anthropic provider. Runs the full generate()
 * code path against a stubbed SDK client so we can assert on:
 *  - the exact payload shape sent to Anthropic (cache_control
 *    placement, message translation, tool-spec translation);
 *  - the canonical `GenerateResponse` normalisation;
 *  - the outage-taxonomy mapping for the five outage classes +
 *    four non-outage passthrough classes;
 *  - rate-limit retry behaviour + cap.
 */

import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import {
  AnthropicProvider,
  anthropicResponseToCanonical,
  type AnthropicLikeClient,
  type AnthropicStreamHandle,
} from "../anthropic.js";
import { ApiKeyNotConfigured, ProviderOutageError, isOutageError } from "../errors.js";
import { staticKeyResolver } from "../byok-resolver.js";
import { computeCostUsd } from "../../lib/cost-calculator.js";
import type { GenerateParams, ProviderContext, ProviderMessage } from "../types.js";

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ProviderContext> = {}): ProviderContext {
  return {
    orgId: "org-test",
    logger: silentLogger,
    resolveApiKey: staticKeyResolver({ anthropic: "sk-test", openai: "sk-o" }),
    ...overrides,
  };
}

function buildParams(overrides: Partial<GenerateParams> = {}): GenerateParams {
  return {
    model: "claude-sonnet-4-5-20250929",
    system: "you are a test agent",
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "hi" }],
      } satisfies ProviderMessage,
    ],
    tools: [],
    maxTokens: 1024,
    cacheSystemAndTools: false,
    ...overrides,
  };
}

/**
 * Build a stub SDK response with a single text + tool_use block.
 */
function fakeAnthropicResponse(
  opts: {
    textBlocks?: string[];
    toolUses?: Array<{ id: string; name: string; input: unknown }>;
    stopReason?: Anthropic.Message["stop_reason"];
    usage?: Partial<Anthropic.Message["usage"]>;
  } = {}
): Anthropic.Message {
  const content: Anthropic.Message["content"] = [];
  for (const t of opts.textBlocks ?? []) {
    content.push({ type: "text", text: t, citations: null } as unknown as Anthropic.TextBlock);
  }
  for (const t of opts.toolUses ?? []) {
    content.push({
      type: "tool_use",
      id: t.id,
      name: t.name,
      input: t.input,
    } as unknown as Anthropic.ToolUseBlock);
  }
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    content,
    model: "claude-sonnet-4-5-20250929",
    stop_reason: opts.stopReason ?? "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: opts.usage?.input_tokens ?? 100,
      output_tokens: opts.usage?.output_tokens ?? 50,
      cache_read_input_tokens: opts.usage?.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: opts.usage?.cache_creation_input_tokens ?? 0,
      service_tier: "standard",
      server_tool_use: null,
    } as unknown as Anthropic.Message["usage"],
  } as unknown as Anthropic.Message;
}

function stubClient(
  impl: (
    params: Anthropic.MessageCreateParamsNonStreaming,
    options?: { signal?: AbortSignal }
  ) => Promise<Anthropic.Message>,
  streamImpl?: (
    params: Anthropic.MessageStreamParams,
    options?: { signal?: AbortSignal }
  ) => AnthropicStreamHandle
): AnthropicLikeClient {
  return {
    messages: {
      create: impl,
      // Default throwing stub keeps the non-streaming tests honest:
      // they exercise generate(), never stream(). Tests that exercise
      // generateStream() pass an explicit streamImpl.
      stream:
        streamImpl ??
        (() => {
          throw new Error("stream() not stubbed in this test");
        }),
    },
  };
}

/**
 * Build a fake `MessageStream` handle: an async-iterable of SSE events
 * plus a `finalMessage()` resolver — exactly the two capabilities
 * `AnthropicProvider.generateStream` consumes.
 */
function fakeStream(
  events: Anthropic.MessageStreamEvent[],
  finalMessage: Anthropic.Message
): AnthropicStreamHandle {
  return {
    async *[Symbol.asyncIterator]() {
      for (const e of events) yield e;
    },
    finalMessage: async () => finalMessage,
  };
}

/** A `content_block_delta` text-delta event for the fake stream. */
function textDeltaEvent(text: string): Anthropic.MessageStreamEvent {
  return {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  } as unknown as Anthropic.MessageStreamEvent;
}

describe("AnthropicProvider happy path", () => {
  it("resolves the API key via the context resolver and returns a canonical response", async () => {
    let seenApiKey = "";
    const factory = (apiKey: string) => {
      seenApiKey = apiKey;
      return stubClient(async () => fakeAnthropicResponse({ textBlocks: ["hello"] }));
    };
    const provider = new AnthropicProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());
    expect(seenApiKey).toBe("sk-test");
    expect(response.provider).toBe("anthropic");
    expect(response.model).toBe("claude-sonnet-4-5-20250929");
    expect(response.stopReason).toBe("end_turn");
    expect(response.content).toEqual([{ type: "text", text: "hello" }]);
    expect(response.usage).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      cachedInputTokens: 0,
      cacheCreationInputTokens: 0,
    });
  });

  it("normalises a tool_use block into the canonical shape", async () => {
    const factory = () =>
      stubClient(async () =>
        fakeAnthropicResponse({
          toolUses: [{ id: "tu1", name: "web_search", input: { query: "q" } }],
          stopReason: "tool_use",
        })
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());
    expect(response.stopReason).toBe("tool_use");
    expect(response.content).toEqual([
      { type: "tool_use", id: "tu1", name: "web_search", input: { query: "q" } },
    ]);
  });

  it("filters empty text blocks from Anthropic responses before persisting canonical content", () => {
    const response = anthropicResponseToCanonical(
      fakeAnthropicResponse({ textBlocks: ["", "  ", "actual answer"] }),
      "claude-sonnet-5"
    );
    expect(response.content).toEqual([{ type: "text", text: "actual answer" }]);
  });

  it("drops unknown provider response blocks instead of returning empty text", () => {
    const raw = fakeAnthropicResponse({ textBlocks: ["visible"] });
    raw.content.push({
      type: "thinking",
      thinking: "provider-private trace",
    } as unknown as Anthropic.ContentBlock);
    const response = anthropicResponseToCanonical(raw, "claude-sonnet-5");
    expect(response.content).toEqual([{ type: "text", text: "visible" }]);
  });

  it("generateStream forwards text deltas to onDelta and returns the canonical response", async () => {
    const factory = () =>
      stubClient(
        async () => {
          throw new Error("create() should not be called on the streaming path");
        },
        () =>
          fakeStream(
            [textDeltaEvent("Hel"), textDeltaEvent("lo")],
            fakeAnthropicResponse({ textBlocks: ["Hello"] })
          )
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const deltas: string[] = [];
    const response = await provider.generateStream!(buildParams(), buildContext(), (chunk) => {
      deltas.push(chunk);
    });
    // Tokens arrived incrementally, in order.
    expect(deltas).toEqual(["Hel", "lo"]);
    // The aggregated response is the SAME canonical shape generate()
    // returns, so the orchestrator's post-call logic is unchanged.
    expect(response.content).toEqual([{ type: "text", text: "Hello" }]);
    expect(response.usage.inputTokens).toBe(100);
    expect(response.usage.outputTokens).toBe(50);
  });

  it("surfaces cached-input tokens from Anthropic's usage block", async () => {
    const factory = () =>
      stubClient(async () =>
        fakeAnthropicResponse({
          usage: { cache_read_input_tokens: 4200 } as Anthropic.Message["usage"],
        })
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());
    expect(response.usage.cachedInputTokens).toBe(4200);
  });

  /**
   * Sprint 4.1: the cache-WRITE field. Anthropic charges this at
   * 1.25× input rate on turn 1 of a run when the ephemeral prefix
   * is first materialised; Sprint 4 dropped it from the canonical
   * shape which under-credited the user's daily cap. The
   * orchestrator reads `cacheCreationInputTokens` into its billable
   * sum, so this mapping has to survive.
   */
  it("surfaces cache-creation tokens from Anthropic's usage block (Sprint 4.1)", async () => {
    const factory = () =>
      stubClient(async () =>
        fakeAnthropicResponse({
          usage: { cache_creation_input_tokens: 4321 } as Anthropic.Message["usage"],
        })
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());
    expect(response.usage.cacheCreationInputTokens).toBe(4321);
  });

  /**
   * 2026-09-02 cost-accounting fix. Anthropic reports `input_tokens`,
   * `cache_read_input_tokens` and `cache_creation_input_tokens` as three
   * DISJOINT counts. `computeCostUsd` is written against the OpenAI
   * convention, where `cachedInputTokens` is a SUBSET of `inputTokens`
   * that it subtracts back out. Passing Anthropic's raw `input_tokens`
   * through therefore erased one full-rate input token for every cache
   * read, systematically under-recording our own provider cost on every
   * cached turn. The adapter now canonicalises; the calculator keeps one
   * convention.
   */
  it("folds cache reads into inputTokens so cached turns are not under-billed", async () => {
    const factory = () =>
      stubClient(async () =>
        fakeAnthropicResponse({
          usage: {
            input_tokens: 8000,
            cache_read_input_tokens: 2000,
            cache_creation_input_tokens: 1000,
          } as Anthropic.Message["usage"],
        })
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());

    // Canonical = OpenAI shape: cached is a subset of the total.
    expect(response.usage.inputTokens).toBe(10_000);
    expect(response.usage.cachedInputTokens).toBe(2_000);
    // Cache WRITES stay out of inputTokens — they are billed off their
    // own field and the calculator does not subtract them, so folding
    // them in too would double-count.
    expect(response.usage.cacheCreationInputTokens).toBe(1_000);

    // The regression itself: the canonical usage must cost MORE than the
    // old pass-through shape, because 8000 (not 6000) tokens are billed
    // at the full input rate. Price-independent on purpose — this pins
    // the convention, not the rate card.
    const model = "claude-sonnet-5";
    const preFixShape = {
      inputTokens: 8000,
      outputTokens: response.usage.outputTokens,
      cachedInputTokens: 2000,
      cacheCreationInputTokens: 1000,
    };
    expect(computeCostUsd(model, response.usage)).toBeGreaterThan(
      computeCostUsd(model, preFixShape)
    );
  });
});

describe("AnthropicProvider — abort propagation (Inc 4)", () => {
  it("generate() forwards the abort signal to the SDK call", async () => {
    const ac = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const factory = () =>
      stubClient(async (_params, options) => {
        seenSignal = options?.signal;
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(buildParams(), buildContext({ abortSignal: ac.signal }));
    expect(seenSignal).toBe(ac.signal);
  });

  it("normalizes the SDK abort error (name='Error') to AbortError when the signal is aborted", async () => {
    // The Anthropic SDK throws `APIUserAbortError` on a forwarded-signal
    // abort, whose `.name` is "Error" (not "AbortError"). When the signal is
    // aborted, the provider must surface a consistent AbortError so the chat
    // orchestrator's name-only abort check classifies it as a cancel — and so
    // it is never retried or flipped to the OpenAI fallback.
    const ac = new AbortController();
    ac.abort();
    const factory = () =>
      stubClient(async () => {
        throw new Error("Request was aborted."); // name === "Error"
      });
    const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    const err = await provider
      .generate(buildParams(), buildContext({ abortSignal: ac.signal }))
      .catch((e: unknown) => e);
    expect((err as Error).name).toBe("AbortError");
    expect(err).not.toBeInstanceOf(ProviderOutageError);
  });

  it("generateStream() forwards the signal AND bails with AbortError mid-stream", async () => {
    const ac = new AbortController();
    let seenSignal: AbortSignal | undefined;
    // A stream that fires the cancel after the first delta, then yields a
    // second delta the provider must NOT forward (it should throw first).
    const abortingStream: AnthropicStreamHandle = {
      async *[Symbol.asyncIterator]() {
        yield textDeltaEvent("partial");
        ac.abort();
        yield textDeltaEvent("should-not-be-forwarded");
      },
      finalMessage: async () => fakeAnthropicResponse({ textBlocks: ["x"] }),
    };
    const factory = () =>
      stubClient(
        async () => {
          throw new Error("create() should not be called on the streaming path");
        },
        (_params, options) => {
          seenSignal = options?.signal;
          return abortingStream;
        }
      );
    const provider = new AnthropicProvider({ clientFactory: factory });
    const deltas: string[] = [];
    const err = await provider.generateStream!(
      buildParams(),
      buildContext({ abortSignal: ac.signal }),
      (c) => {
        deltas.push(c);
      }
    ).catch((e: unknown) => e);
    expect(seenSignal).toBe(ac.signal);
    expect((err as Error).name).toBe("AbortError");
    // Only the pre-abort delta was forwarded; the loop bailed before the next.
    expect(deltas).toEqual(["partial"]);
  });
});

describe("AnthropicProvider — cache_control placement", () => {
  it("attaches cache_control to the system block when cacheSystemAndTools is true", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({
        cacheSystemAndTools: true,
        tools: [
          { name: "a", description: "a", input_schema: { type: "object" } },
          { name: "b", description: "b", input_schema: { type: "object" } },
        ],
      }),
      buildContext()
    );
    const payload = captured[0];
    expect(Array.isArray(payload.system)).toBe(true);
    const systemBlock = (payload.system as Anthropic.TextBlockParam[])[0];
    expect(systemBlock.cache_control).toEqual({ type: "ephemeral" });
  });

  it("omits the `tools` key entirely when the tool list is empty", async () => {
    // The API rejects `tools: []` with a 400 (which bypasses failover →
    // opaque run:errored). A tools-restricted call whose filtered set is empty
    // (e.g. the never-empty forced answer pass with no cite tool) must send no
    // `tools` key at all, not an empty array.
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(buildParams({ tools: [] }), buildContext());
    expect("tools" in captured[0]!).toBe(false);
  });

  it("strips empty message text blocks before sending to Anthropic", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({
        model: "claude-sonnet-5",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "" },
              { type: "text", text: "   " },
              { type: "text", text: "size the cloud database market" },
            ],
          },
          {
            role: "assistant",
            content: [{ type: "text", text: "" }],
          },
        ],
      }),
      buildContext()
    );
    expect(captured[0].messages).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "size the cloud database market" }],
      },
    ]);
  });

  it("keeps non-text blocks and moves cache_control to the last remaining assistant block", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({
        cacheLastAssistantMessage: true,
        messages: [
          {
            role: "assistant",
            content: [
              { type: "text", text: "summary" },
              { type: "text", text: "" },
            ],
          },
        ],
      }),
      buildContext()
    );
    const message = captured[0].messages[0]!;
    expect(message.content).toEqual([
      { type: "text", text: "summary", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("attaches cache_control to the LAST tool (and only the last) when caching is on", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse();
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({
        cacheSystemAndTools: true,
        tools: [
          { name: "a", description: "a", input_schema: { type: "object" } },
          { name: "b", description: "b", input_schema: { type: "object" } },
          { name: "c", description: "c", input_schema: { type: "object" } },
        ],
      }),
      buildContext()
    );
    const payload = captured[0];
    const tools = payload.tools as Anthropic.Tool[];
    expect(tools[0].cache_control).toBeUndefined();
    expect(tools[1].cache_control).toBeUndefined();
    expect(tools[2].cache_control).toEqual({ type: "ephemeral" });
  });

  it("omits cache_control entirely when cacheSystemAndTools is false", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse();
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({
        cacheSystemAndTools: false,
        tools: [{ name: "a", description: "a", input_schema: { type: "object" } }],
      }),
      buildContext()
    );
    const payload = captured[0];
    const systemBlock = (payload.system as Anthropic.TextBlockParam[])[0];
    expect(systemBlock.cache_control).toBeUndefined();
    expect((payload.tools as Anthropic.Tool[])[0].cache_control).toBeUndefined();
  });
});

describe("AnthropicProvider — toolChoice translation (Sprint 16.10-B / B')", () => {
  // These tests pin the wire shape that Anthropic's API receives for
  // each canonical `toolChoice` value. They are LOAD-BEARING for D-001:
  // if the translation regresses (e.g. force-mode stops emitting
  // `disable_parallel_tool_use`), the dispatch loophole reopens.

  it("omits tool_choice when toolChoice is undefined (Sprint 4 default behavior)", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(buildParams(), buildContext());
    expect(captured[0].tool_choice).toBeUndefined();
  });

  it("translates toolChoice='auto-single' to { type: 'auto', disable_parallel_tool_use: true }", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["ok"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(buildParams({ toolChoice: "auto-single" }), buildContext());
    expect(captured[0].tool_choice).toEqual({
      type: "auto",
      disable_parallel_tool_use: true,
    });
  });

  it("translates toolChoice={ type: 'force', toolName: 'run_skill' } to { type: 'tool', name: 'run_skill', disable_parallel_tool_use: true } (closes D-001 prose-only-no-tool loophole)", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({
          toolUses: [{ id: "tu1", name: "run_skill", input: { name: "research", input: {} } }],
          stopReason: "tool_use",
        });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    await provider.generate(
      buildParams({ toolChoice: { type: "force", toolName: "run_skill" } }),
      buildContext()
    );
    expect(captured[0].tool_choice).toEqual({
      type: "tool",
      name: "run_skill",
      disable_parallel_tool_use: true,
    });
  });

  it("translates toolChoice='none' to { type: 'none' } while keeping the full tools array (answer-guarantee rescue pass)", async () => {
    const captured: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const factory = () =>
      stubClient(async (params) => {
        captured.push(params);
        return fakeAnthropicResponse({ textBlocks: ["answer"] });
      });
    const provider = new AnthropicProvider({ clientFactory: factory });
    const tools = [
      { name: "web_search", description: "s", input_schema: { type: "object" } },
      { name: "cite", description: "c", input_schema: { type: "object" } },
    ];
    await provider.generate(buildParams({ toolChoice: "none", tools }), buildContext());
    expect(captured[0].tool_choice).toEqual({ type: "none" });
    // The tools array is NOT filtered — that would bust the prompt cache.
    expect((captured[0].tools as Anthropic.Tool[]).map((t) => t.name)).toEqual([
      "web_search",
      "cite",
    ]);
  });

  it("translates toolChoice='none' on the streaming path too (must not drift from generate())", async () => {
    const captured: Anthropic.MessageStreamParams[] = [];
    const provider = new AnthropicProvider({
      clientFactory: () =>
        stubClient(
          async () => {
            throw new Error("non-streaming path should not run");
          },
          (params) => {
            captured.push(params);
            return fakeStream(
              [textDeltaEvent("ok")],
              fakeAnthropicResponse({ textBlocks: ["ok"] })
            );
          }
        ),
    });
    await provider.generateStream!(
      buildParams({
        toolChoice: "none",
        tools: [{ name: "cite", description: "c", input_schema: { type: "object" } }],
      }),
      buildContext(),
      () => {}
    );
    expect(captured[0].tool_choice).toEqual({ type: "none" });
  });
});

describe("AnthropicProvider — retry + outage taxonomy", () => {
  /**
   * Fixtures for the outage-vs-passthrough matrix. Mirrors the
   * spec's acceptance criterion: 5 outage classes, 4 passthrough
   * classes. Each fixture is a single-throw function that the
   * stub client calls once per attempt.
   */
  const outageFixtures: Array<[string, () => Error]> = [
    ["HTTP 529", () => Object.assign(new Error("overloaded"), { status: 529 })],
    ["HTTP 503", () => Object.assign(new Error("service unavailable"), { status: 503 })],
    ["HTTP 500", () => Object.assign(new Error("internal error"), { status: 500 })],
    [
      "ECONNREFUSED",
      () => Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    ],
    [
      "UND_ERR_SOCKET",
      () => Object.assign(new Error("socket hang up"), { code: "UND_ERR_SOCKET" }),
    ],
    [
      "ERR_STREAM_PREMATURE_CLOSE",
      () => Object.assign(new Error("Premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" }),
    ],
  ];

  const passthroughFixtures: Array<[string, () => Error]> = [
    ["HTTP 400", () => Object.assign(new Error("bad request"), { status: 400 })],
    ["HTTP 401", () => Object.assign(new Error("unauthorized"), { status: 401 })],
    ["HTTP 403", () => Object.assign(new Error("forbidden"), { status: 403 })],
    ["tool schema error", () => new TypeError("schema validation failed")],
  ];

  it.each(outageFixtures)("maps %s to ProviderOutageError", async (_label, errFn) => {
    const factory = () =>
      stubClient(async () => {
        throw errFn();
      });
    const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    await expect(provider.generate(buildParams(), buildContext())).rejects.toBeInstanceOf(
      ProviderOutageError
    );
  });

  it.each(passthroughFixtures)(
    "passes %s through unchanged (not ProviderOutageError)",
    async (_label, errFn) => {
      const factory = () =>
        stubClient(async () => {
          throw errFn();
        });
      const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
      const p = provider.generate(buildParams(), buildContext());
      await expect(p).rejects.not.toBeInstanceOf(ProviderOutageError);
      await expect(p).rejects.toThrow();
    }
  );

  it("retries on HTTP 429 and succeeds on the 2nd attempt", async () => {
    let calls = 0;
    const factory = () =>
      stubClient(async () => {
        calls += 1;
        if (calls === 1) {
          throw Object.assign(new Error("rate_limit"), { status: 429 });
        }
        return fakeAnthropicResponse({ textBlocks: ["recovered"] });
      });
    const provider = new AnthropicProvider({
      clientFactory: factory,
      maxRateLimitRetries: 2,
    });
    vi.useFakeTimers();
    try {
      const promise = provider.generate(buildParams(), buildContext());
      await vi.runAllTimersAsync();
      const response = await promise;
      expect(calls).toBe(2);
      expect(response.content).toEqual([{ type: "text", text: "recovered" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates 429 after the retry cap is exhausted (NOT as ProviderOutageError)", async () => {
    let calls = 0;
    const factory = () =>
      stubClient(async () => {
        calls += 1;
        throw Object.assign(new Error("rate_limit"), { status: 429 });
      });
    const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 2 });
    vi.useFakeTimers();
    try {
      const promise = provider.generate(buildParams(), buildContext());
      void vi.runAllTimersAsync();
      await expect(promise).rejects.not.toBeInstanceOf(ProviderOutageError);
    } finally {
      vi.useRealTimers();
    }
    expect(calls).toBe(3); // initial + 2 retries
  });

  it("does NOT retry on 529 (outage) — it flips fast via ProviderOutageError", async () => {
    let calls = 0;
    const factory = () =>
      stubClient(async () => {
        calls += 1;
        throw Object.assign(new Error("overloaded"), { status: 529 });
      });
    const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 2 });
    await expect(provider.generate(buildParams(), buildContext())).rejects.toBeInstanceOf(
      ProviderOutageError
    );
    expect(calls).toBe(1);
  });

  it("invokes notifyRetry before each backoff sleep", async () => {
    const retryEvents: Array<{ attempt: number; reason: string }> = [];
    let calls = 0;
    const factory = () =>
      stubClient(async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("rate_limit"), { status: 429 });
        return fakeAnthropicResponse();
      });
    const provider = new AnthropicProvider({ clientFactory: factory, maxRateLimitRetries: 3 });
    const ctx = buildContext({
      notifyRetry: (info) => retryEvents.push({ attempt: info.attempt, reason: info.reason }),
    });
    vi.useFakeTimers();
    try {
      const promise = provider.generate(buildParams(), ctx);
      await vi.runAllTimersAsync();
      await promise;
    } finally {
      vi.useRealTimers();
    }
    expect(retryEvents.length).toBe(2);
    expect(retryEvents[0].attempt).toBe(1);
    expect(retryEvents[1].attempt).toBe(2);
  });
});

describe("AnthropicProvider — API key resolution", () => {
  it("propagates ApiKeyNotConfigured from the resolver without swallowing", async () => {
    const provider = new AnthropicProvider({
      clientFactory: () => stubClient(async () => fakeAnthropicResponse()),
    });
    const ctx = buildContext({
      resolveApiKey: async () => {
        throw new ApiKeyNotConfigured("anthropic", "org-test", "missing env");
      },
    });
    await expect(provider.generate(buildParams(), ctx)).rejects.toBeInstanceOf(ApiKeyNotConfigured);
  });
});

describe("isOutageError helper", () => {
  it("agrees with the Anthropic provider's classification", () => {
    expect(isOutageError(Object.assign(new Error(), { status: 529 }))).toBe(true);
    expect(isOutageError(Object.assign(new Error(), { status: 503 }))).toBe(true);
    expect(isOutageError(Object.assign(new Error(), { status: 429 }))).toBe(false);
    expect(isOutageError(Object.assign(new Error(), { status: 400 }))).toBe(false);
    expect(isOutageError(Object.assign(new Error(), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isOutageError(new TypeError("schema"))).toBe(false);
  });
});
