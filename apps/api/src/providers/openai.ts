/**
 * OpenAI provider — GPT-4o chat path + cross-provider fallback.
 *
 * Translates the canonical message + tool shapes to OpenAI's Chat
 * Completions API on the way in and normalises the response back to
 * the canonical shape on the way out so the orchestrator can run
 * OpenAI either as the user's selected primary model or as failover.
 *
 * Model pin: `gpt-4o-2024-11-20` — the strongest tool-using OpenAI
 * tier by early 2026 with stable function-calling behaviour. Not
 * the cheapest; spec forbids cost routing in V3.
 */

import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionContentPart,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
} from "openai/resources/chat/completions";
import type { Stream } from "openai/streaming";
import { ProviderOutageError, classifyError } from "./errors.js";
import type {
  GenerateParams,
  GenerateResponse,
  LlmProvider,
  ProviderContentBlock,
  ProviderContext,
  ProviderMessage,
  ProviderName,
  ProviderToolSpec,
} from "./types.js";

export const OPENAI_DEFAULT_MODEL = "gpt-4o-2024-11-20";

const MAX_RATE_LIMIT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 1500;

/**
 * Minimal OpenAI SDK surface the provider needs. Declared locally
 * so tests can inject a fake without depending on the real SDK's
 * internal types.
 *
 * `create` is OVERLOADED to mirror the real SDK: the non-streaming
 * params resolve to a `ChatCompletion`, while the streaming params
 * (`stream: true`) resolve to a `Stream<ChatCompletionChunk>`. The
 * `generate()` path uses the first overload; `generateStream()` uses
 * the second. The matching SDK overloads live in
 * `openai/resources/chat/completions` (`create(body, opts)`); the
 * `Stream` class is exported from `openai/streaming`.
 */
export interface OpenAILikeClient {
  chat: {
    completions: {
      create(params: ChatCompletionCreateParamsNonStreaming): Promise<ChatCompletion>;
      create(params: ChatCompletionCreateParamsStreaming): Promise<Stream<ChatCompletionChunk>>;
    };
  };
}

export interface OpenAIProviderOptions {
  model?: string;
  providerName?: Extract<ProviderName, "openai" | "fireworks" | "together">;
  clientFactory?: (apiKey: string, sessionAffinity?: string) => OpenAILikeClient;
  acceptsModel?: (model: string) => boolean;
  rateLimitIsOutage?: boolean;
  maxRateLimitRetries?: number;
}

export class OpenAIProvider implements LlmProvider {
  readonly name: Extract<ProviderName, "openai" | "fireworks" | "together">;
  private readonly model: string;
  private readonly clientFactory: (apiKey: string, sessionAffinity?: string) => OpenAILikeClient;
  private readonly acceptsModel: (model: string) => boolean;
  private readonly rateLimitIsOutage: boolean;
  private readonly maxRateLimitRetries: number;

  constructor(opts: OpenAIProviderOptions = {}) {
    this.name = opts.providerName ?? "openai";
    this.model = opts.model ?? OPENAI_DEFAULT_MODEL;
    this.clientFactory = opts.clientFactory ?? ((apiKey) => new OpenAI({ apiKey }));
    this.acceptsModel = opts.acceptsModel ?? ((model) => model.startsWith("gpt-"));
    this.rateLimitIsOutage = opts.rateLimitIsOutage ?? false;
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? MAX_RATE_LIMIT_RETRIES;
  }

  async generate(params: GenerateParams, ctx: ProviderContext): Promise<GenerateResponse> {
    const apiKey = await ctx.resolveApiKey(this.name, ctx.orgId);
    const client = this.clientFactory(apiKey, params.sessionAffinity);

    // OpenAI does not honour our `cacheSystemAndTools` flag — its
    // prompt cache kicks in automatically on prefixes ≥1024 tokens
    // and reports cached tokens on `usage.prompt_tokens_details`.
    // We intentionally ignore the flag here rather than error on
    // it so the failover path stays transparent.
    const model = params.model && this.acceptsModel(params.model) ? params.model : this.model;

    const openaiMessages = messagesToOpenAI(params.system, params.messages);
    const tools = toolsToOpenAI(params.tools);

    let attempt = 0;
    for (;;) {
      try {
        // Sprint 16.10-B / 16.10-B' — translate the canonical
        // `toolChoice` hint to OpenAI's wire shape. Force-mode FORCES
        // the named tool selection (closes the D-001 loophole where
        // the model could ignore a directive); auto-single keeps
        // tool selection auto but disables parallel calls; `"none"`
        // forbids a tool call at the sampler while the tools array
        // still rides on the request (the answer-guarantee rescue pass).
        const explicitToolChoice =
          params.toolChoice === "none"
            ? ("none" as const)
            : tools.length > 0 &&
                typeof params.toolChoice === "object" &&
                params.toolChoice !== null
              ? ({
                  type: "function",
                  function: { name: params.toolChoice.toolName },
                } as const)
              : tools.length > 0
                ? ("auto" as const)
                : undefined;
        const disableParallel =
          tools.length > 0 &&
          (params.toolChoice === "auto-single" ||
            (typeof params.toolChoice === "object" && params.toolChoice !== null));

        const r = await client.chat.completions.create({
          model,
          max_tokens: params.maxTokens,
          messages: openaiMessages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: explicitToolChoice,
          ...(disableParallel ? { parallel_tool_calls: false } : {}),
        });
        return openaiResponseToCanonical(r, model, this.name);
      } catch (err) {
        const classified = classifyError(err, this.name);
        if (classified instanceof ProviderOutageError) {
          // Escalate to the orchestrator's outer catch — we're
          // already on the fallback leg, so there's nowhere
          // further to fail over to.
          throw classified;
        }
        if (isRateLimit(err) && attempt < this.maxRateLimitRetries) {
          attempt += 1;
          const delay = attempt * BASE_RETRY_DELAY_MS;
          const reason =
            err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
          ctx.notifyRetry?.({ provider: this.name, attempt, reason });
          ctx.logger.warn(`${this.name} rate limit — backing off`, { attempt, delayMs: delay });
          await sleep(delay, ctx.abortSignal);
          continue;
        }
        if (isRateLimit(err) && this.rateLimitIsOutage) {
          throw new ProviderOutageError(this.name, "rate limit persisted after retries", {
            httpStatus: 429,
            cause: err,
          });
        }
        throw classified;
      }
    }
  }

  /**
   * Sprint MOE.STREAM (P1-B) — token-streaming variant of `generate`,
   * mirroring `AnthropicProvider.generateStream`. Until this existed the
   * failover client buffered OpenAI's whole response and replayed it as a
   * single `onDelta`; with it the fallback leg streams token-by-token.
   *
   * Same preamble as `generate()` (key, client, model, message/tool
   * translation, toolChoice + parallel translation), but opens a
   * `stream: true` completion with `include_usage` so the final chunk
   * still carries token counts. Each `delta.content` fragment is appended
   * to a text accumulator AND forwarded to `onDelta`; tool-call fragments
   * are concatenated per `index` (id/name arrive once, `arguments` arrives
   * as a string fragment per chunk). After the stream drains we assemble
   * the IDENTICAL canonical `GenerateResponse` `generate()` returns —
   * `onDelta` is purely incremental UI sugar fired DURING generation.
   *
   * Retry + outage classification match `generate()` exactly: the whole
   * stream create+consume is wrapped in the same `for(;;)` loop, an outage
   * propagates as `ProviderOutageError`, a 429 backs off up to the cap and
   * restarts the stream, everything else propagates classified.
   */
  async generateStream(
    params: GenerateParams,
    ctx: ProviderContext,
    onDelta: (text: string) => void | Promise<void>
  ): Promise<GenerateResponse> {
    const apiKey = await ctx.resolveApiKey(this.name, ctx.orgId);
    const client = this.clientFactory(apiKey, params.sessionAffinity);

    // Same model resolution + flag handling as generate(): OpenAI's
    // prefix cache is automatic, so cacheSystemAndTools is ignored.
    const model = params.model && this.acceptsModel(params.model) ? params.model : this.model;

    const openaiMessages = messagesToOpenAI(params.system, params.messages);
    const tools = toolsToOpenAI(params.tools);

    let attempt = 0;
    for (;;) {
      let emittedText = "";
      let sawToolDelta = false;
      try {
        const explicitToolChoice =
          params.toolChoice === "none"
            ? ("none" as const)
            : tools.length > 0 &&
                typeof params.toolChoice === "object" &&
                params.toolChoice !== null
              ? ({
                  type: "function",
                  function: { name: params.toolChoice.toolName },
                } as const)
              : tools.length > 0
                ? ("auto" as const)
                : undefined;
        const disableParallel =
          tools.length > 0 &&
          (params.toolChoice === "auto-single" ||
            (typeof params.toolChoice === "object" && params.toolChoice !== null));

        const stream = await client.chat.completions.create({
          model,
          max_tokens: params.maxTokens,
          messages: openaiMessages,
          tools: tools.length > 0 ? tools : undefined,
          tool_choice: explicitToolChoice,
          ...(disableParallel ? { parallel_tool_calls: false } : {}),
          stream: true,
          // Without this OpenAI omits the usage block on streamed
          // responses; the final chunk then carries token counts so
          // the canonical `usage` matches the non-streaming path.
          stream_options: { include_usage: true },
        });

        // Accumulators assembled across chunks. `textParts` joins into
        // the single canonical text block; tool calls are keyed by their
        // stream `index` (the only stable cross-chunk identifier — `id`
        // and `name` arrive once, `arguments` arrives in fragments).
        const textParts: string[] = [];
        const reasoningParts: string[] = [];
        const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();
        let finishReason: ChatCompletionChunk.Choice["finish_reason"] = null;
        let usage: ChatCompletionChunk["usage"] = null;

        for await (const chunk of stream) {
          // Honour mid-stream cancellation the same way `sleep` does on
          // the retry path — surface a DOMException AbortError that the
          // orchestrator's abort unwind expects.
          if (ctx.abortSignal?.aborted) {
            throw new DOMException("aborted", "AbortError");
          }

          const choice = chunk.choices[0];
          const delta = choice?.delta;
          if (delta) {
            if (typeof delta.content === "string" && delta.content.length > 0) {
              textParts.push(delta.content);
              // await for SSE backpressure parity with the Anthropic leg
              // (Inc 8.6a); a synchronous sink awaits a no-op.
              emittedText += delta.content;
              await onDelta(delta.content);
            }
            const reasoning = (delta as unknown as { reasoning_content?: unknown })
              .reasoning_content;
            if (typeof reasoning === "string" && reasoning.length > 0) {
              reasoningParts.push(reasoning);
            }
            for (const tc of delta.tool_calls ?? []) {
              sawToolDelta = true;
              const existing = toolCallsByIndex.get(tc.index) ?? {
                id: "",
                name: "",
                arguments: "",
              };
              if (typeof tc.id === "string") existing.id = tc.id;
              if (typeof tc.function?.name === "string") existing.name = tc.function.name;
              if (typeof tc.function?.arguments === "string") {
                existing.arguments += tc.function.arguments;
              }
              toolCallsByIndex.set(tc.index, existing);
            }
          }
          // `finish_reason` is null on every chunk until the last
          // content-bearing one; keep the last non-null value seen.
          if (choice?.finish_reason != null) finishReason = choice.finish_reason;
          // The final chunk (present because of include_usage) carries
          // the request's token usage; earlier chunks have usage=null.
          if (chunk.usage) usage = chunk.usage;
        }

        const content: ProviderContentBlock[] = [];
        const reasoning = reasoningParts.join("");
        if (reasoning.length > 0) content.push({ type: "reasoning", text: reasoning });
        const text = textParts.join("");
        if (text.length > 0) content.push({ type: "text", text });
        // Replay in ascending stream index so tool_use ordering is
        // deterministic and matches emission order.
        for (const [, call] of [...toolCallsByIndex.entries()].sort((a, b) => a[0] - b[0])) {
          content.push(toolUseBlockFromArgs(call.id, call.name, call.arguments));
        }

        return {
          provider: this.name,
          model,
          content,
          stopReason: mapFinishReason(finishReason ?? undefined),
          usage: {
            inputTokens: usage?.prompt_tokens ?? 0,
            outputTokens: usage?.completion_tokens ?? 0,
            cachedInputTokens: extractCachedTokens(usage),
            cacheCreationInputTokens: 0,
          },
        };
      } catch (err) {
        const classified = classifyError(err, this.name);
        if (classified instanceof ProviderOutageError) {
          if (isPrematureStreamClose(err) || /premature close/i.test(classified.message)) {
            ctx.logger.warn(`${this.name} stream closed prematurely - retrying buffered`, {
              provider: this.name,
              reason: classified.message.slice(0, 200),
              emittedTextChars: emittedText.length,
              sawToolDelta,
            });
            const buffered = await this.generate(params, ctx);
            const text = buffered.content
              .filter((b): b is { type: "text"; text: string } => b.type === "text")
              .map((b) => b.text)
              .join("");
            const missingText = streamRecoveryDelta(text, emittedText);
            if (missingText) await onDelta(missingText);
            return buffered;
          }
          throw classified;
        }
        if (isRateLimit(err) && attempt < this.maxRateLimitRetries) {
          attempt += 1;
          const delay = attempt * BASE_RETRY_DELAY_MS;
          const reason =
            err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
          ctx.notifyRetry?.({ provider: this.name, attempt, reason });
          ctx.logger.warn(`${this.name} rate limit — backing off`, { attempt, delayMs: delay });
          await sleep(delay, ctx.abortSignal);
          continue;
        }
        if (isRateLimit(err) && this.rateLimitIsOutage) {
          throw new ProviderOutageError(this.name, "rate limit persisted after retries", {
            httpStatus: 429,
            cause: err,
          });
        }
        throw classified;
      }
    }
  }
}

function isRateLimit(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const any = err as { status?: number; name?: string };
  if (any.status === 429) return true;
  if (any.name === "RateLimitError") return true;
  return false;
}

function isPrematureStreamClose(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const any = err as { code?: unknown; message?: unknown; cause?: unknown };
  if (any.code === "ERR_STREAM_PREMATURE_CLOSE") return true;
  if (typeof any.message === "string" && /premature close/i.test(any.message)) return true;
  return isPrematureStreamClose(any.cause);
}

function streamRecoveryDelta(bufferedText: string, emittedText: string): string {
  if (!bufferedText) return "";
  if (!emittedText) return bufferedText;
  if (bufferedText.startsWith(emittedText)) return bufferedText.slice(emittedText.length);
  return bufferedText;
}

/**
 * Translate the canonical message list into OpenAI's chat format.
 *
 * Mapping:
 *  - canonical `text` (user)       → `{ role: "user", content: text }`
 *  - canonical `text` (assistant)  → `{ role: "assistant", content: text }`
 *  - canonical `tool_use`          → `assistant.tool_calls[]`
 *  - canonical `tool_result`       → one `{ role: "tool", tool_call_id, content }` per block
 *
 * OpenAI requires `tool_calls` and `tool` role messages in matched
 * pairs and in emission order, which the canonical ordering already
 * preserves because the orchestrator threads each turn's results
 * right after that turn's assistant message.
 */
export function messagesToOpenAI(
  systemText: string,
  messages: ProviderMessage[]
): ChatCompletionCreateParamsNonStreaming["messages"] {
  const out: ChatCompletionCreateParamsNonStreaming["messages"] = [
    { role: "system", content: systemText },
  ];

  for (const msg of messages) {
    if (msg.role === "user") {
      // User messages split into either content parts (text + image)
      // OR a sequence of `role: "tool"` messages when the block list
      // is tool_results. Text-only user messages keep the legacy
      // string content shape to avoid noisy payload churn.
      const parts: ChatCompletionContentPart[] = [];
      const toolResults: Array<{ tool_use_id: string; content: string; is_error?: boolean }> = [];
      for (const block of msg.content) {
        if (block.type === "text") parts.push({ type: "text", text: block.text });
        else if (block.type === "image") {
          parts.push({
            type: "image_url",
            image_url: {
              url: `data:${block.source.media_type};base64,${block.source.data}`,
            },
          });
        } else if (block.type === "tool_result") {
          toolResults.push({
            tool_use_id: block.tool_use_id,
            content: block.content,
            is_error: block.is_error,
          });
        }
        // tool_use blocks shouldn't appear inside a user message in
        // Moe's canonical shape — silently drop if they do.
      }
      for (const tr of toolResults) {
        out.push({
          role: "tool",
          tool_call_id: tr.tool_use_id,
          content: tr.is_error ? JSON.stringify({ error: tr.content }) : tr.content,
        });
      }
      if (parts.length > 0) {
        const hasImage = parts.some((part) => part.type === "image_url");
        out.push({
          role: "user",
          content: hasImage
            ? parts
            : parts
                .filter(
                  (part): part is Extract<ChatCompletionContentPart, { type: "text" }> =>
                    part.type === "text"
                )
                .map((part) => part.text)
                .join("\n"),
        });
      }
      continue;
    }

    // Assistant messages combine text + tool_use blocks into a
    // single OpenAI assistant turn (content string + tool_calls
    // array). OpenAI rejects assistant messages that have neither.
    const assistantTexts: string[] = [];
    const reasoningTexts: string[] = [];
    const toolCalls: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }> = [];
    for (const block of msg.content) {
      if (block.type === "text") assistantTexts.push(block.text);
      else if (block.type === "reasoning") reasoningTexts.push(block.text);
      else if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id,
          type: "function",
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          },
        });
      }
    }
    const content = assistantTexts.length > 0 ? assistantTexts.join("\n") : null;
    const hasToolCalls = toolCalls.length > 0;
    if (content === null && !hasToolCalls) continue;
    out.push({
      role: "assistant",
      content,
      ...(hasToolCalls ? { tool_calls: toolCalls } : {}),
      ...(reasoningTexts.length > 0 ? { reasoning_content: reasoningTexts.join("") } : {}),
    } as (typeof out)[number]);
  }

  return out;
}

export function toolsToOpenAI(
  specs: ProviderToolSpec[]
): NonNullable<ChatCompletionCreateParamsNonStreaming["tools"]> {
  return specs.map((spec) => ({
    type: "function",
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.input_schema,
    },
  }));
}

/**
 * Translate an OpenAI Chat Completion back into the canonical
 * `GenerateResponse`. Exported for unit testing in isolation —
 * Sprint 4's acceptance criteria require round-tripping each
 * `finish_reason` through this function.
 *
 * Subtleties:
 *  - `message.tool_calls[i].function.arguments` is a JSON string;
 *    canonical wants the parsed object on `.input`. Parse errors
 *    fall back to the raw string (wrapped) so the orchestrator
 *    still sees a usable tool_use block.
 *  - `prompt_tokens_details.cached_tokens` is the OpenAI caching
 *    signal; absent on older SDK/model combos, default to 0.
 */
export function openaiResponseToCanonical(
  r: ChatCompletion,
  modelUsed: string,
  provider: Extract<ProviderName, "openai" | "fireworks" | "together"> = "openai"
): GenerateResponse {
  const choice = r.choices[0];
  const message = choice?.message;

  const content: ProviderContentBlock[] = [];
  if (message) {
    const reasoning = (message as unknown as { reasoning_content?: unknown }).reasoning_content;
    if (typeof reasoning === "string" && reasoning.length > 0) {
      content.push({ type: "reasoning", text: reasoning });
    }
    if (typeof message.content === "string" && message.content.length > 0) {
      const think = message.content.match(/<think>([\s\S]*?)<\/think>/)?.[1];
      if (think) content.push({ type: "reasoning", text: think });
      const visible = message.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      if (visible) content.push({ type: "text", text: visible });
    }
    for (const call of message.tool_calls ?? []) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c = call as any;
      content.push(toolUseBlockFromArgs(c.id, c.function.name, c.function.arguments));
    }
  }

  return {
    provider,
    model: modelUsed,
    content,
    stopReason: mapFinishReason(choice?.finish_reason),
    usage: {
      inputTokens: r.usage?.prompt_tokens ?? 0,
      outputTokens: r.usage?.completion_tokens ?? 0,
      cachedInputTokens: extractCachedTokens(r.usage),
      // OpenAI doesn't bill a separate cache-write rate (its
      // automatic prefix cache is free). Always 0 here so the
      // canonical shape stays symmetrical with Anthropic's
      // surface and the orchestrator's billable math can sum
      // unconditionally.
      cacheCreationInputTokens: 0,
    },
  };
}

/**
 * Build a canonical `tool_use` block from OpenAI's tool-call shape.
 * Shared by `openaiResponseToCanonical` (non-streaming, args arrive
 * whole) and `generateStream` (args concatenated across chunks).
 *
 * OpenAI's `arguments` is a JSON string; canonical wants the parsed
 * object on `.input`. If the model emitted malformed JSON (rare but
 * possible on truncation), preserve the raw string inside
 * `{ _raw: ... }` so the tool dispatcher at least sees the claim.
 */
function toolUseBlockFromArgs(
  id: string,
  name: string,
  args: string | undefined
): ProviderContentBlock {
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(args || "{}");
  } catch {
    parsed = { _raw: args };
  }
  return { type: "tool_use", id, name, input: parsed };
}

/**
 * Extract OpenAI's cached-prompt token count. `prompt_tokens_details`
 * is the caching signal; absent on older SDK/model combos (and null on
 * non-final streaming chunks), so default to 0. Shared by both the
 * buffered and streaming paths. Accepts the usage block from either a
 * `ChatCompletion` or a `ChatCompletionChunk` (same field shape).
 */
function extractCachedTokens(usage: ChatCompletion["usage"] | null | undefined): number {
  return (
    (usage as unknown as { prompt_tokens_details?: { cached_tokens?: number } } | null | undefined)
      ?.prompt_tokens_details?.cached_tokens ?? 0
  );
}

function mapFinishReason(
  reason: ChatCompletion["choices"][number]["finish_reason"] | undefined
): GenerateResponse["stopReason"] {
  switch (reason) {
    case "stop":
      return "end_turn";
    case "tool_calls":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "error";
    case "function_call":
      // Legacy reason from before the tool_calls migration — treat
      // as tool_use so downstream dispatch still runs.
      return "tool_use";
    default:
      return "error";
  }
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("aborted", "AbortError"));
      },
      { once: true }
    );
  });
}
