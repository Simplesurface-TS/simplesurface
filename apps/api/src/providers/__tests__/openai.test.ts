/**
 * Tests for the OpenAI provider. The normalization path is the
 * highest-risk part (Sprint 4's canonical shape is Anthropic's, so
 * OpenAI is the one doing the real translation), so we cover every
 * finish_reason and both content shapes + tool_calls.
 */

import { describe, expect, it, vi } from "vitest";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from "openai/resources/chat/completions";
import type { Stream } from "openai/streaming";
import {
  OpenAIProvider,
  OPENAI_DEFAULT_MODEL,
  messagesToOpenAI,
  openaiResponseToCanonical,
  toolsToOpenAI,
  type OpenAILikeClient,
} from "../openai.js";
import { ProviderOutageError } from "../errors.js";
import { staticKeyResolver } from "../byok-resolver.js";
import type { GenerateParams, ProviderContext, ProviderMessage } from "../types.js";

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function buildContext(overrides: Partial<ProviderContext> = {}): ProviderContext {
  return {
    orgId: "org-test",
    logger: silentLogger,
    resolveApiKey: staticKeyResolver({ anthropic: "sk-a", openai: "sk-o" }),
    ...overrides,
  };
}

function buildParams(overrides: Partial<GenerateParams> = {}): GenerateParams {
  return {
    model: "gpt-4o",
    system: "you are a test agent",
    messages: [
      {
        role: "user",
        content: [{ type: "text", text: "hi" }],
      } satisfies ProviderMessage,
    ],
    tools: [],
    maxTokens: 1024,
    cacheSystemAndTools: true, // ignored on OpenAI side by design
    ...overrides,
  };
}

function stubClient(
  impl: (p: ChatCompletionCreateParamsNonStreaming) => Promise<ChatCompletion>
): OpenAILikeClient {
  return { chat: { completions: { create: impl } } } as OpenAILikeClient;
}

/**
 * Wrap an array of `ChatCompletionChunk`s as the async-iterable
 * `Stream<ChatCompletionChunk>` the streaming `create` overload
 * resolves to. The provider only consumes `[Symbol.asyncIterator]`,
 * so a structural fake suffices — cast through `unknown` because the
 * real `Stream` class carries an AbortController + helper methods we
 * don't exercise.
 */
function fakeStream(chunks: ChatCompletionChunk[]): Stream<ChatCompletionChunk> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
    },
  } as unknown as Stream<ChatCompletionChunk>;
}

function fakeFailingStream(
  chunks: ChatCompletionChunk[],
  err: unknown
): Stream<ChatCompletionChunk> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
      throw err;
    },
  } as unknown as Stream<ChatCompletionChunk>;
}

/**
 * Stub client whose streaming `create` (stream: true) yields the
 * provided chunks. `captured` records the request body so tests can
 * assert `stream`/`stream_options` were set. The non-streaming
 * overload throws — these tests only exercise `generateStream`.
 */
function stubStreamClient(
  chunks: ChatCompletionChunk[],
  captured?: ChatCompletionCreateParamsStreaming[]
): OpenAILikeClient {
  return {
    chat: {
      completions: {
        create: (
          p: ChatCompletionCreateParamsStreaming | ChatCompletionCreateParamsNonStreaming
        ) => {
          if ((p as ChatCompletionCreateParamsStreaming).stream === true) {
            captured?.push(p as ChatCompletionCreateParamsStreaming);
            return Promise.resolve(fakeStream(chunks));
          }
          throw new Error("non-streaming create() should not be called on the streaming path");
        },
      },
    },
  } as OpenAILikeClient;
}

/** A content-delta streaming chunk (no usage, no finish_reason). */
function textChunk(text: string): ChatCompletionChunk {
  return {
    id: "chatcmpl-stream",
    object: "chat.completion.chunk",
    created: 0,
    model: OPENAI_DEFAULT_MODEL,
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
  } as unknown as ChatCompletionChunk;
}

/**
 * A tool-call fragment chunk. The first fragment of a given index
 * carries id+name; later fragments carry only the args continuation.
 */
function toolCallChunk(opts: {
  index: number;
  id?: string;
  name?: string;
  argsFragment: string;
}): ChatCompletionChunk {
  return {
    id: "chatcmpl-stream",
    object: "chat.completion.chunk",
    created: 0,
    model: OPENAI_DEFAULT_MODEL,
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: opts.index,
              ...(opts.id !== undefined ? { id: opts.id } : {}),
              type: "function",
              function: {
                ...(opts.name !== undefined ? { name: opts.name } : {}),
                arguments: opts.argsFragment,
              },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  } as unknown as ChatCompletionChunk;
}

/**
 * The terminal chunk: empty delta, the request's `finish_reason`, and
 * the usage block (present because the provider sets
 * `stream_options.include_usage`).
 */
function finalChunk(opts: {
  finish_reason: ChatCompletionChunk.Choice["finish_reason"];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number };
}): ChatCompletionChunk {
  return {
    id: "chatcmpl-stream",
    object: "chat.completion.chunk",
    created: 0,
    model: OPENAI_DEFAULT_MODEL,
    choices: [{ index: 0, delta: {}, finish_reason: opts.finish_reason }],
    usage: {
      prompt_tokens: opts.usage?.prompt_tokens ?? 100,
      completion_tokens: opts.usage?.completion_tokens ?? 50,
      total_tokens: (opts.usage?.prompt_tokens ?? 100) + (opts.usage?.completion_tokens ?? 50),
      ...(opts.usage?.cached_tokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: opts.usage.cached_tokens } }
        : {}),
    },
  } as unknown as ChatCompletionChunk;
}

/**
 * Minimal ChatCompletion shape for assertions. `as unknown as` cast
 * keeps this test fixture readable without recreating every field
 * OpenAI's SDK types demand.
 */
function fakeCompletion(opts: {
  content?: string | null;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  finish_reason: ChatCompletion["choices"][number]["finish_reason"];
  usage?: Partial<ChatCompletion["usage"]> & { cached_tokens?: number };
}): ChatCompletion {
  const message: ChatCompletion["choices"][number]["message"] = {
    role: "assistant",
    content: opts.content ?? null,
    refusal: null,
  } as ChatCompletion["choices"][number]["message"];
  if (opts.toolCalls) {
    (message as unknown as { tool_calls?: unknown }).tool_calls = opts.toolCalls.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: c.arguments },
    }));
  }
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model: OPENAI_DEFAULT_MODEL,
    choices: [
      {
        index: 0,
        message,
        logprobs: null,
        finish_reason: opts.finish_reason,
      },
    ],
    usage: {
      prompt_tokens: opts.usage?.prompt_tokens ?? 100,
      completion_tokens: opts.usage?.completion_tokens ?? 50,
      total_tokens: (opts.usage?.prompt_tokens ?? 100) + (opts.usage?.completion_tokens ?? 50),
      ...(opts.usage?.cached_tokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: opts.usage.cached_tokens } }
        : {}),
    } as ChatCompletion["usage"],
  } as ChatCompletion;
}

describe("openaiResponseToCanonical", () => {
  it("maps text-only responses (finish_reason=stop)", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({ content: "hello world", finish_reason: "stop" }),
      "gpt-4o"
    );
    expect(r.provider).toBe("openai");
    expect(r.model).toBe("gpt-4o");
    expect(r.stopReason).toBe("end_turn");
    expect(r.content).toEqual([{ type: "text", text: "hello world" }]);
  });

  it("maps tool_calls-only responses (finish_reason=tool_calls)", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({
        content: null,
        toolCalls: [{ id: "tc1", name: "web_search", arguments: '{"query":"q"}' }],
        finish_reason: "tool_calls",
      }),
      "gpt-4o"
    );
    expect(r.stopReason).toBe("tool_use");
    expect(r.content).toEqual([
      { type: "tool_use", id: "tc1", name: "web_search", input: { query: "q" } },
    ]);
  });

  it("maps mixed text + tool_calls responses", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({
        content: "I'll search now.",
        toolCalls: [{ id: "tc1", name: "web_search", arguments: "{}" }],
        finish_reason: "tool_calls",
      }),
      "gpt-4o"
    );
    expect(r.content).toEqual([
      { type: "text", text: "I'll search now." },
      { type: "tool_use", id: "tc1", name: "web_search", input: {} },
    ]);
  });

  it("maps finish_reason=length to max_tokens", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({ content: "truncated", finish_reason: "length" }),
      "gpt-4o"
    );
    expect(r.stopReason).toBe("max_tokens");
  });

  it("maps finish_reason=content_filter to error", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({ content: null, finish_reason: "content_filter" }),
      "gpt-4o"
    );
    expect(r.stopReason).toBe("error");
  });

  it("salvages malformed tool_call arguments into { _raw }", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({
        content: null,
        toolCalls: [{ id: "tc1", name: "bad_tool", arguments: "{not json" }],
        finish_reason: "tool_calls",
      }),
      "gpt-4o"
    );
    expect(r.content[0]).toEqual({
      type: "tool_use",
      id: "tc1",
      name: "bad_tool",
      input: { _raw: "{not json" },
    });
  });

  it("surfaces cached-token counts from prompt_tokens_details", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({
        content: "cached",
        finish_reason: "stop",
        usage: { prompt_tokens: 1200, completion_tokens: 40, cached_tokens: 800 },
      }),
      "gpt-4o"
    );
    expect(r.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 40,
      cachedInputTokens: 800,
      cacheCreationInputTokens: 0,
    });
  });

  it("defaults cachedInputTokens to 0 when OpenAI doesn't include details", () => {
    const r = openaiResponseToCanonical(
      fakeCompletion({ content: "uncached", finish_reason: "stop" }),
      "gpt-4o"
    );
    expect(r.usage.cachedInputTokens).toBe(0);
  });

  /**
   * Sprint 4.1: OpenAI has no cache-write charge (its automatic
   * prefix cache is free), so the canonical shape always reports
   * `cacheCreationInputTokens: 0` on OpenAI responses — independent
   * of what OpenAI's own usage block says. This keeps the
   * orchestrator's billable math symmetrical across providers.
   */
  it("always reports cacheCreationInputTokens=0 on OpenAI responses (Sprint 4.1)", () => {
    const cached = openaiResponseToCanonical(
      fakeCompletion({
        content: "cached",
        finish_reason: "stop",
        usage: { prompt_tokens: 2000, completion_tokens: 100, cached_tokens: 1500 },
      }),
      "gpt-4o"
    );
    expect(cached.usage.cacheCreationInputTokens).toBe(0);

    const uncached = openaiResponseToCanonical(
      fakeCompletion({ content: "x", finish_reason: "stop" }),
      "gpt-4o"
    );
    expect(uncached.usage.cacheCreationInputTokens).toBe(0);
  });
});

describe("messagesToOpenAI", () => {
  it("prepends the system prompt as the first message", () => {
    const out = messagesToOpenAI("sys text", []);
    expect(out[0]).toEqual({ role: "system", content: "sys text" });
  });

  it("flattens canonical user text blocks to a single user content string", () => {
    const out = messagesToOpenAI("sys", [
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
    expect(out[1]).toEqual({ role: "user", content: "hi" });
  });

  it("maps canonical user image blocks to OpenAI image_url content parts", () => {
    const out = messagesToOpenAI("sys", [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: "iVBORw0KGgo=",
            },
          },
          { type: "text", text: "What is in this image?" },
        ],
      },
    ]);
    expect(out[1]).toEqual({
      role: "user",
      content: [
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
        },
        { type: "text", text: "What is in this image?" },
      ],
    });
  });

  it('emits tool_result blocks as role:"tool" messages keyed by tool_use_id', () => {
    const out = messagesToOpenAI("sys", [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu1", content: '{"ok":true}' }],
      },
    ]);
    expect(out[1]).toEqual({ role: "tool", tool_call_id: "tu1", content: '{"ok":true}' });
  });

  it("wraps is_error tool_result content into a JSON error shape", () => {
    const out = messagesToOpenAI("sys", [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu1", content: "boom", is_error: true }],
      },
    ]);
    expect(out[1]).toEqual({
      role: "tool",
      tool_call_id: "tu1",
      content: JSON.stringify({ error: "boom" }),
    });
  });

  it("combines assistant text + tool_use into a single OpenAI assistant message with tool_calls", () => {
    const out = messagesToOpenAI("sys", [
      {
        role: "assistant",
        content: [
          { type: "text", text: "searching" },
          { type: "tool_use", id: "tu1", name: "web_search", input: { q: "x" } },
        ],
      },
    ]);
    const assistant = out[1] as {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    };
    expect(assistant.role).toBe("assistant");
    expect(assistant.content).toBe("searching");
    expect(assistant.tool_calls).toHaveLength(1);
    expect(assistant.tool_calls?.[0].id).toBe("tu1");
    expect(assistant.tool_calls?.[0].function.name).toBe("web_search");
    expect(JSON.parse(assistant.tool_calls![0].function.arguments)).toEqual({ q: "x" });
  });

  it("handles assistant messages that are tool_use only (no text)", () => {
    const out = messagesToOpenAI("sys", [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "tu1", name: "cite", input: { source_ids: ["s1"] } }],
      },
    ]);
    const assistant = out[1] as {
      content: string | null;
      tool_calls?: unknown;
    };
    expect(assistant.content).toBe(null);
    expect(Array.isArray(assistant.tool_calls)).toBe(true);
  });
});

describe("toolsToOpenAI", () => {
  it("wraps each canonical spec as a function tool", () => {
    const out = toolsToOpenAI([
      { name: "web_search", description: "search", input_schema: { type: "object" } },
    ]);
    expect(out).toEqual([
      {
        type: "function",
        function: {
          name: "web_search",
          description: "search",
          parameters: { type: "object" },
        },
      },
    ]);
  });
});

describe("OpenAIProvider.generate", () => {
  it("calls the injected client and normalises the canonical response", async () => {
    const factory = () =>
      stubClient(async () => fakeCompletion({ content: "hi from openai", finish_reason: "stop" }));
    const provider = new OpenAIProvider({ clientFactory: factory });
    const response = await provider.generate(buildParams(), buildContext());
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([{ type: "text", text: "hi from openai" }]);
  });

  it("classifies 503 as ProviderOutageError", async () => {
    const factory = () =>
      stubClient(async () => {
        throw Object.assign(new Error("service unavailable"), { status: 503 });
      });
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    await expect(provider.generate(buildParams(), buildContext())).rejects.toBeInstanceOf(
      ProviderOutageError
    );
  });

  it("passes 400 / bad request through unchanged", async () => {
    const factory = () =>
      stubClient(async () => {
        throw Object.assign(new Error("bad request"), { status: 400 });
      });
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    const p = provider.generate(buildParams(), buildContext());
    await expect(p).rejects.not.toBeInstanceOf(ProviderOutageError);
    await expect(p).rejects.toThrow(/bad request/);
  });
});

describe("OpenAIProvider.generateStream", () => {
  it("streams text deltas in order and assembles text + tool_use into the canonical response", async () => {
    // Wire format under test: two content-delta chunks, a tool call
    // split across two chunks (id+name+partial args, then the args
    // tail), then the terminal chunk with finish_reason + usage.
    const chunks: ChatCompletionChunk[] = [
      textChunk("Hello "),
      textChunk("world"),
      toolCallChunk({ index: 0, id: "tc1", name: "do_thing", argsFragment: '{"a":' }),
      toolCallChunk({ index: 0, argsFragment: "1}" }),
      finalChunk({
        finish_reason: "tool_calls",
        usage: { prompt_tokens: 120, completion_tokens: 7, cached_tokens: 30 },
      }),
    ];
    const factory = () => stubStreamClient(chunks);
    const provider = new OpenAIProvider({ clientFactory: factory });

    const deltas: string[] = [];
    const response = await provider.generateStream!(buildParams(), buildContext(), (chunk) => {
      deltas.push(chunk);
    });

    // onDelta fired per content fragment, in arrival order.
    expect(deltas).toEqual(["Hello ", "world"]);

    // Canonical content: joined text block, then the tool_use with the
    // concatenated arguments parsed into `input`.
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([
      { type: "text", text: "Hello world" },
      { type: "tool_use", id: "tc1", name: "do_thing", input: { a: 1 } },
    ]);

    // finish_reason="tool_calls" → canonical "tool_use".
    expect(response.stopReason).toBe("tool_use");

    // Usage taken from the final (include_usage) chunk.
    expect(response.usage).toEqual({
      inputTokens: 120,
      outputTokens: 7,
      cachedInputTokens: 30,
      cacheCreationInputTokens: 0,
    });
  });

  it("sets stream:true + stream_options.include_usage on the request", async () => {
    const captured: ChatCompletionCreateParamsStreaming[] = [];
    const factory = () =>
      stubStreamClient([textChunk("hi"), finalChunk({ finish_reason: "stop" })], captured);
    const provider = new OpenAIProvider({ clientFactory: factory });
    await provider.generateStream!(buildParams(), buildContext(), () => {});
    expect(captured).toHaveLength(1);
    expect(captured[0].stream).toBe(true);
    expect(captured[0].stream_options).toEqual({ include_usage: true });
  });

  it("emits a text-only canonical response (no tool_use blocks) when no tool calls stream", async () => {
    const factory = () =>
      stubStreamClient([
        textChunk("just "),
        textChunk("text"),
        finalChunk({ finish_reason: "stop", usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      ]);
    const provider = new OpenAIProvider({ clientFactory: factory });
    const deltas: string[] = [];
    const response = await provider.generateStream!(buildParams(), buildContext(), (c) => {
      deltas.push(c);
    });
    expect(deltas).toEqual(["just ", "text"]);
    expect(response.content).toEqual([{ type: "text", text: "just text" }]);
    expect(response.stopReason).toBe("end_turn");
    expect(response.usage.cachedInputTokens).toBe(0);
  });

  it("salvages malformed concatenated tool-call args into { _raw } (matches buffered path)", async () => {
    const factory = () =>
      stubStreamClient([
        toolCallChunk({ index: 0, id: "tc1", name: "bad", argsFragment: "{not " }),
        toolCallChunk({ index: 0, argsFragment: "json" }),
        finalChunk({ finish_reason: "tool_calls" }),
      ]);
    const provider = new OpenAIProvider({ clientFactory: factory });
    const response = await provider.generateStream!(buildParams(), buildContext(), () => {});
    expect(response.content).toEqual([
      { type: "tool_use", id: "tc1", name: "bad", input: { _raw: "{not json" } },
    ]);
  });

  it("classifies a 503 on stream open as ProviderOutageError", async () => {
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: () => {
              throw Object.assign(new Error("service unavailable"), { status: 503 });
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    await expect(
      provider.generateStream!(buildParams(), buildContext(), () => {})
    ).rejects.toBeInstanceOf(ProviderOutageError);
  });

  it("classifies a premature stream close as ProviderOutageError", async () => {
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: () => {
              throw Object.assign(new Error("Premature close"), {
                code: "ERR_STREAM_PREMATURE_CLOSE",
              });
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    await expect(
      provider.generateStream!(buildParams(), buildContext(), () => {})
    ).rejects.toBeInstanceOf(ProviderOutageError);
  });

  it("retries a pre-output premature stream close as buffered OpenAI before failover", async () => {
    let calls = 0;
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: (
              p: ChatCompletionCreateParamsStreaming | ChatCompletionCreateParamsNonStreaming
            ) => {
              calls += 1;
              if ((p as ChatCompletionCreateParamsStreaming).stream === true) {
                throw Object.assign(new Error("Premature close"), {
                  code: "ERR_STREAM_PREMATURE_CLOSE",
                });
              }
              return Promise.resolve(
                fakeCompletion({
                  content: "buffered ok",
                  finish_reason: "stop",
                  usage: { prompt_tokens: 10, completion_tokens: 2 },
                })
              );
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    const deltas: string[] = [];

    const response = await provider.generateStream!(buildParams(), buildContext(), (c) => {
      deltas.push(c);
    });

    expect(calls).toBe(2);
    expect(deltas).toEqual(["buffered ok"]);
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([{ type: "text", text: "buffered ok" }]);
    expect(response.stopReason).toBe("end_turn");
  });

  it("retries after a tool-call-only stream fragment closes prematurely", async () => {
    let calls = 0;
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: (
              p: ChatCompletionCreateParamsStreaming | ChatCompletionCreateParamsNonStreaming
            ) => {
              calls += 1;
              if ((p as ChatCompletionCreateParamsStreaming).stream === true) {
                return Promise.resolve(
                  fakeFailingStream(
                    [toolCallChunk({ index: 0, id: "tc1", name: "web_search", argsFragment: "{" })],
                    Object.assign(new Error("Premature close"), {
                      code: "ERR_STREAM_PREMATURE_CLOSE",
                    })
                  )
                );
              }
              return Promise.resolve(
                fakeCompletion({
                  content: "buffered after tool fragment",
                  finish_reason: "stop",
                  usage: { prompt_tokens: 10, completion_tokens: 4 },
                })
              );
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    const deltas: string[] = [];

    const response = await provider.generateStream!(buildParams(), buildContext(), (c) => {
      deltas.push(c);
    });

    expect(calls).toBe(2);
    expect(deltas).toEqual(["buffered after tool fragment"]);
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([{ type: "text", text: "buffered after tool fragment" }]);
  });

  it("emits only the missing suffix when retrying after visible text streamed", async () => {
    let calls = 0;
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: (
              p: ChatCompletionCreateParamsStreaming | ChatCompletionCreateParamsNonStreaming
            ) => {
              calls += 1;
              if ((p as ChatCompletionCreateParamsStreaming).stream === true) {
                return Promise.resolve(
                  fakeFailingStream(
                    [textChunk("buffered ")],
                    Object.assign(new Error("Premature close"), {
                      code: "ERR_STREAM_PREMATURE_CLOSE",
                    })
                  )
                );
              }
              return Promise.resolve(
                fakeCompletion({
                  content: "buffered recovery",
                  finish_reason: "stop",
                  usage: { prompt_tokens: 10, completion_tokens: 2 },
                })
              );
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 0 });
    const deltas: string[] = [];

    const response = await provider.generateStream!(buildParams(), buildContext(), (c) => {
      deltas.push(c);
    });

    expect(calls).toBe(2);
    expect(deltas).toEqual(["buffered ", "recovery"]);
    expect(response.provider).toBe("openai");
    expect(response.content).toEqual([{ type: "text", text: "buffered recovery" }]);
  });

  it("retries the whole stream on 429 and succeeds on the 2nd attempt", async () => {
    let calls = 0;
    const factory = (): OpenAILikeClient =>
      ({
        chat: {
          completions: {
            create: (
              p: ChatCompletionCreateParamsStreaming | ChatCompletionCreateParamsNonStreaming
            ) => {
              calls += 1;
              if (calls === 1) {
                throw Object.assign(new Error("rate_limit"), { status: 429 });
              }
              void p;
              return Promise.resolve(
                fakeStream([textChunk("recovered"), finalChunk({ finish_reason: "stop" })])
              );
            },
          },
        },
      }) as OpenAILikeClient;
    const provider = new OpenAIProvider({ clientFactory: factory, maxRateLimitRetries: 2 });
    const deltas: string[] = [];
    vi.useFakeTimers();
    try {
      const promise = provider.generateStream!(buildParams(), buildContext(), (c) => {
        deltas.push(c);
      });
      await vi.runAllTimersAsync();
      const response = await promise;
      expect(calls).toBe(2);
      expect(deltas).toEqual(["recovered"]);
      expect(response.content).toEqual([{ type: "text", text: "recovered" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("OpenAIProvider — toolChoice='none' translation (answer-guarantee rescue pass)", () => {
  const TOOLS = [
    { name: "web_search", description: "s", input_schema: { type: "object" } },
    { name: "cite", description: "c", input_schema: { type: "object" } },
  ];

  it("sends tool_choice: 'none' with the FULL tools array on the non-streaming path", async () => {
    const captured: ChatCompletionCreateParamsNonStreaming[] = [];
    const factory = (): OpenAILikeClient =>
      stubClient(async (p) => {
        captured.push(p);
        return fakeCompletion({ content: "answer", finish_reason: "stop" });
      });
    const provider = new OpenAIProvider({ clientFactory: factory });
    await provider.generate(buildParams({ toolChoice: "none", tools: TOOLS }), buildContext());
    expect(captured[0].tool_choice).toBe("none");
    expect((captured[0].tools ?? []).map((t) => t.function.name)).toEqual(["web_search", "cite"]);
    // parallel_tool_calls is not forced here (moot when calls are forbidden).
    expect(captured[0].parallel_tool_calls).toBeUndefined();
  });

  it("sends tool_choice: 'none' on the streaming path too (must not drift from generate())", async () => {
    const captured: ChatCompletionCreateParamsStreaming[] = [];
    const factory = (): OpenAILikeClient =>
      stubStreamClient([textChunk("answer"), finalChunk({ finish_reason: "stop" })], captured);
    const provider = new OpenAIProvider({ clientFactory: factory });
    await provider.generateStream!(
      buildParams({ toolChoice: "none", tools: TOOLS }),
      buildContext(),
      () => {}
    );
    expect(captured[0].tool_choice).toBe("none");
    expect((captured[0].tools ?? []).map((t) => t.function.name)).toEqual(["web_search", "cite"]);
  });
});
