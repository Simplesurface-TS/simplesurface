/**
 * Anthropic provider — Sprint 4's primary LLM path.
 *
 * Wraps `@anthropic-ai/sdk`'s `messages.create` behind the
 * provider interface. Canonical message shape = Anthropic shape,
 * so this provider is a near-passthrough: it inflates the
 * `cache_control` hints when requested, handles rate-limit retries
 * inline, and classifies non-retryable errors into
 * `ProviderOutageError` so the failover client can flip to OpenAI.
 *
 * Model is hardcoded here (not in the orchestrator) per Round 2:
 * Sonnet 4.5 stays the default, we bump only when the team agrees.
 */

import Anthropic from "@anthropic-ai/sdk";
import { ProviderOutageError, classifyError } from "./errors.js";
import { compatibilityForProvider } from "./compatibility.js";
import type {
  GenerateParams,
  GenerateResponse,
  LlmProvider,
  ProviderContentBlock,
  ProviderContext,
  ProviderMessage,
  ProviderToolSpec,
} from "./types.js";

/**
 * Default model for the Anthropic provider — the model used when the
 * orchestrator passes `params.model = ""` (the chat-mode default,
 * versus skill-mode which resolves through `model-resolver.ts`).
 *
 * Bumped to claude-sonnet-4-6 in Sprint 16.10-B (2026-05-04) to align
 * with the rest of the system: skills runtime (`_runtime.ts:72`),
 * model-resolver (`DEFAULT_SKILL_MODEL_ID`), and the LLMOps panel's
 * `GLOBAL_DEFAULT_MODEL_ID` were all already on Sonnet 4.6, but the
 * Moe chat orchestrator silently ran on 4.5 because this constant
 * lagged behind. The drift was caught while diagnosing D-001 dispatch
 * failures and fixed alongside the Path A/B work — Sonnet 4.6's
 * tool-use selection is meaningfully better, and the directive routing
 * rules in the persona were authored assuming 4.6 behavior anyway.
 *
 * Any model change goes through a separate sprint because tool-use
 * fidelity + JSON-schema adherence regress unpredictably across Claude
 * model families. Bumping requires a Sprint 17 eval re-baseline.
 */
export const ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-4-6";

const MAX_RATE_LIMIT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 1500;

/**
 * Sprint MOE.STREAM — structural handle over the Anthropic SDK's
 * `MessageStream`. The SDK's concrete class isn't re-exported at the
 * package root (it lives under `lib/MessageStream`), and we only need
 * two capabilities: iterate the `MessageStreamEvent`s as they arrive
 * and resolve the assembled final `Message`. Typing it structurally
 * (rather than importing the deep class) keeps the fake-client test
 * fixture trivial and avoids coupling to an unexported path.
 */
export type AnthropicStreamHandle = AsyncIterable<Anthropic.MessageStreamEvent> & {
  finalMessage: () => Promise<Anthropic.Message>;
};

/**
 * Narrow type-only contract over the Anthropic SDK's surface this
 * provider depends on. Lets tests pass a fake client without
 * pulling the real SDK into the test fixture.
 */
export interface AnthropicLikeClient {
  messages: {
    create: (
      params: Anthropic.MessageCreateParamsNonStreaming,
      // Optional request options — we pass `{ signal }` so an in-flight
      // call is torn down on cancel. The real SDK accepts `RequestOptions`
      // (a superset); fakes may ignore the second arg.
      options?: { signal?: AbortSignal }
    ) => Promise<Anthropic.Message>;
    // Sprint MOE.STREAM — token-streaming entry point. `MessageStreamParams`
    // is the streaming-shaped params (same fields as create, minus the
    // `stream` discriminator which the SDK sets internally).
    stream: (
      params: Anthropic.MessageStreamParams,
      options?: { signal?: AbortSignal }
    ) => AnthropicStreamHandle;
  };
}

export interface AnthropicProviderOptions {
  /**
   * Default model string. Defaults to `ANTHROPIC_DEFAULT_MODEL`;
   * the orchestrator usually leaves this alone but a test or a
   * future experiment might override.
   */
  model?: string;
  /**
   * Factory that constructs the underlying SDK client. Defaults to
   * `new Anthropic({ apiKey })`. Tests inject a stub.
   */
  clientFactory?: (apiKey: string) => AnthropicLikeClient;
  /**
   * Override the rate-limit retry cap. Defaults to 2; set to 0 in
   * tests to keep them fast.
   */
  maxRateLimitRetries?: number;
}

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic" as const;
  private readonly model: string;
  private readonly clientFactory: (apiKey: string) => AnthropicLikeClient;
  private readonly maxRateLimitRetries: number;

  constructor(opts: AnthropicProviderOptions = {}) {
    this.model = opts.model ?? ANTHROPIC_DEFAULT_MODEL;
    this.clientFactory = opts.clientFactory ?? ((apiKey) => new Anthropic({ apiKey }));
    this.maxRateLimitRetries = opts.maxRateLimitRetries ?? MAX_RATE_LIMIT_RETRIES;
  }

  async generate(params: GenerateParams, ctx: ProviderContext): Promise<GenerateResponse> {
    const apiKey = await ctx.resolveApiKey("anthropic", ctx.orgId);
    const client = this.clientFactory(apiKey);
    const { model, requestBody } = buildRequest(params, this.model);

    // The retry loop is shared with `generateStream` via `withRetry`;
    // the per-attempt closure is the only thing that differs (create vs
    // stream). Rate-limit retry + ProviderOutageError classification
    // semantics live in `withRetry` so both paths stay identical.
    return this.withRetry(ctx, async () => {
      // Forward the abort signal so a cancel tears down the in-flight HTTP
      // request immediately (rather than waiting for the call to return).
      // The SDK throws on abort; classifyError passes AbortError through
      // (never an outage → no spurious failover), and the caller's abort
      // classifier handles it.
      const r = await client.messages.create(
        requestBody as Anthropic.MessageCreateParamsNonStreaming,
        { signal: ctx.abortSignal }
      );
      return toCanonicalResponse(r, model);
    });
  }

  /**
   * Sprint MOE.STREAM — token-streaming variant of `generate`. Builds
   * the SAME request body (minus the NonStreaming cast), opens an SDK
   * `messages.stream`, and forwards each text delta to `onDelta` as it
   * arrives. After the stream drains, resolves the assembled final
   * message and converts it to the IDENTICAL canonical GenerateResponse
   * that `generate` returns — so the orchestrator's post-call logic
   * (whole-message "text" frame, usage accounting) is unchanged.
   *
   * Retry + outage classification are shared with `generate` via
   * `withRetry`: a rate-limit on stream open retries the whole stream;
   * an outage propagates to the failover client. Deltas already emitted
   * before a mid-stream error are tolerated by the additive SSE
   * contract (the authoritative final "text" frame still wins).
   */
  async generateStream(
    params: GenerateParams,
    ctx: ProviderContext,
    onDelta: (text: string) => void | Promise<void>
  ): Promise<GenerateResponse> {
    const apiKey = await ctx.resolveApiKey("anthropic", ctx.orgId);
    const client = this.clientFactory(apiKey);
    const { model, requestBody } = buildRequest(params, this.model);

    return this.withRetry(ctx, async () => {
      // Forward the abort signal so a cancel tears down the in-flight
      // stream connection (parity with the OpenAI provider's mid-stream
      // abort check, openai.ts).
      const stream = client.messages.stream(requestBody as Anthropic.MessageStreamParams, {
        signal: ctx.abortSignal,
      });
      for await (const event of stream) {
        // Bail promptly between chunks if cancel fired (the SDK also aborts
        // the underlying fetch via the forwarded signal; this catches the
        // gap before the next chunk arrives). Throw with name "AbortError"
        // so classifyError passes it through and the caller's abort
        // classifier handles it.
        if (ctx.abortSignal?.aborted) {
          throw new DOMException("aborted", "AbortError");
        }
        // Only text deltas drive incremental UI; tool_use input deltas,
        // message_start/stop, etc. are assembled into the final message
        // by the SDK and surfaced via `finalMessage()` below.
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          // await so an SSE-backpressure sink can pause the upstream pull
          // while the client socket drains (Inc 8.6a). A synchronous sink
          // returns undefined → this awaits a resolved value (no-op).
          await onDelta(event.delta.text);
        }
      }
      const finalMessage = await stream.finalMessage();
      return toCanonicalResponse(finalMessage, model);
    });
  }

  /**
   * Shared rate-limit-retry + outage-classification wrapper. The Sprint 4
   * inline-retry loop (was embedded in `generate`) factored out so the
   * streaming path inherits the exact same recovery semantics: outages
   * throw `ProviderOutageError` (failover client flips), rate-limits
   * back off up to the cap, everything else propagates classified.
   */
  private async withRetry(
    ctx: ProviderContext,
    attemptFn: () => Promise<GenerateResponse>
  ): Promise<GenerateResponse> {
    let attempt = 0;
    for (;;) {
      try {
        return await attemptFn();
      } catch (err) {
        // If the call was cancelled, surface a CONSISTENT AbortError
        // regardless of the SDK's error shape. The Anthropic SDK throws
        // `APIUserAbortError` on a forwarded-signal abort, whose `name` is
        // "Error" (not "AbortError") — which the chat orchestrator's
        // name-only abort check would misread as a hard error, and which
        // could otherwise be retried. Normalizing here keeps the abort
        // contract uniform for every caller (orchestrator + skill runtime)
        // and guarantees a user cancel never flips to the OpenAI fallback.
        if (ctx.abortSignal?.aborted) {
          throw new DOMException("aborted", "AbortError");
        }
        const classified = classifyError(err, "anthropic");
        if (classified instanceof ProviderOutageError) {
          // 529 / 5xx / socket — let the failover client flip.
          throw classified;
        }
        // Rate limits + transient 429s retry inline up to the cap;
        // everything else (400, 401, schema, bugs) propagates.
        if (isRateLimit(err) && attempt < this.maxRateLimitRetries) {
          attempt += 1;
          const delay = attempt * BASE_RETRY_DELAY_MS;
          const reason =
            err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
          ctx.notifyRetry?.({ provider: "anthropic", attempt, reason });
          ctx.logger.warn("anthropic rate limit — backing off", { attempt, delayMs: delay });
          await sleep(delay, ctx.abortSignal);
          continue;
        }
        throw classified;
      }
    }
  }
}

/**
 * Build the Anthropic request body shared by `generate` (non-streaming)
 * and `generateStream`. Returns the resolved model + a body that is
 * structurally valid for BOTH `messages.create` and `messages.stream`
 * (the SDK adds the `stream` discriminator internally for the latter).
 * Extracted so the two paths can never drift on cache hints, tool
 * specs, or tool_choice translation.
 */
function buildRequest(
  params: GenerateParams,
  defaultModel: string
): { model: string; requestBody: Anthropic.MessageCreateParams } {
  const model = params.model || defaultModel;
  const systemBlocks = buildSystemBlocks(params.system, params.cacheSystemAndTools);
  const tools = buildToolSpecs(params.tools, params.cacheSystemAndTools);
  const messages = messagesToAnthropic(params.messages, params.cacheLastAssistantMessage ?? false);

  // Sprint 16.10-B / 16.10-B' — translate the canonical `toolChoice`
  // hint into Anthropic's `tool_choice` shape. Default `"auto"` (or
  // undefined) is left implicit so the SDK's own default is the
  // source of truth for the happy path. The two non-default modes:
  //
  //   "auto-single"           → { type: "auto", disable_parallel_tool_use: true }
  //   { type: "force", name } → { type: "tool", name, disable_parallel_tool_use: true }
  //
  // Force-mode is what closes the D-001 loophole where the model
  // would comply with a system-prompt directive in prose ("I've
  // added it to your canvas") without actually emitting run_skill.
  const toolChoice: Anthropic.MessageCreateParams["tool_choice"] | undefined = (() => {
    if (params.toolChoice === "auto-single") {
      return { type: "auto", disable_parallel_tool_use: true };
    }
    // `"none"` — forbid a tool call at the sampler while keeping the full
    // `tools` array on the request (the answer-guarantee rescue pass). The
    // array is unchanged, so the `cache_control` breakpoint on the last tool
    // still hits — unlike the old practice of filtering `tools` down to
    // `cite`, which busted the prompt cache on the most expensive call of the
    // run.
    if (params.toolChoice === "none") {
      return { type: "none" };
    }
    if (
      typeof params.toolChoice === "object" &&
      params.toolChoice !== null &&
      params.toolChoice.type === "force"
    ) {
      return {
        type: "tool",
        name: params.toolChoice.toolName,
        disable_parallel_tool_use: true,
      };
    }
    return undefined;
  })();

  const requestBody: Anthropic.MessageCreateParams = {
    model,
    max_tokens: params.maxTokens,
    system: systemBlocks,
    // Omit `tools` entirely when there are none — the API rejects an empty
    // `tools: []` with a 400 (which bypasses failover and lands as an opaque
    // run:errored). Mirrors the OpenAI provider's `tools.length > 0` guard.
    // Matters for a tools-restricted call (e.g. the never-empty forced answer
    // pass) whose filtered tool set could be empty.
    ...(tools && tools.length > 0 ? { tools } : {}),
    messages,
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  };
  return { model, requestBody };
}

/**
 * Determine whether the error is an Anthropic rate-limit signal
 * (either the SDK's typed `RateLimitError` or a raw 429). 529 is
 * explicitly NOT treated as a rate limit here — it's an outage
 * and flows through `classifyError` above.
 */
function isRateLimit(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const any = err as { status?: number; name?: string };
  if (any.status === 429) return true;
  if (any.name === "RateLimitError") return true;
  return false;
}

/**
 * Build the Anthropic `system` field, attaching a cache breakpoint
 * when the orchestrator asked for it. A single ephemeral breakpoint
 * on the system block already covers the ~14 kB system prompt;
 * individual tool specs also get their own breakpoint below.
 */
function buildSystemBlocks(
  systemText: string,
  cache: boolean
): Anthropic.MessageCreateParams["system"] {
  const block: Anthropic.TextBlockParam = {
    type: "text",
    text: systemText,
  };
  if (cache) {
    block.cache_control = { type: "ephemeral" };
  }
  return [block];
}

/**
 * Convert canonical tool specs to Anthropic's native shape. When
 * caching is requested we attach `cache_control: { type: "ephemeral" }`
 * to the LAST tool only — Anthropic then caches the full tools
 * array up to that point, which is every tool in a single prefix.
 */
function buildToolSpecs(specs: ProviderToolSpec[], cache: boolean): Anthropic.Tool[] {
  return specs.map((spec, idx) => {
    const tool: Anthropic.Tool = {
      name: spec.name,
      description: spec.description,
      input_schema: spec.input_schema as Anthropic.Tool["input_schema"],
    };
    if (cache && idx === specs.length - 1) {
      tool.cache_control = { type: "ephemeral" };
    }
    return tool;
  });
}

function messagesToAnthropic(
  messages: ProviderMessage[],
  cacheLastAssistantMessage: boolean
): Anthropic.MessageParam[] {
  const sanitized = messagesToAnthropicSanitized(messages, cacheLastAssistantMessage);
  if (compatibilityForProvider("anthropic").rejectsEmptyTextBlocks) return sanitized;

  // Sprint 8: find the index of the last assistant message so we
  // can attach a cache breakpoint to its final content block.
  // Anthropic caches every token up to and including that
  // breakpoint; turn 2+ of a multi-turn conversation then only
  // pays fresh input cost for the new user message.
  let lastAssistantIdx = -1;
  if (cacheLastAssistantMessage) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "assistant") {
        lastAssistantIdx = i;
        break;
      }
    }
  }

  return messages.map((m, mi) => ({
    role: m.role,
    content: m.content.map((block, bi) => {
      const isCacheTarget =
        mi === lastAssistantIdx && bi === m.content.length - 1 && cacheLastAssistantMessage;

      if (block.type === "text") {
        const b: Anthropic.TextBlockParam = { type: "text", text: block.text };
        if (isCacheTarget) b.cache_control = { type: "ephemeral" };
        return b;
      }
      if (block.type === "reasoning") {
        const b: Anthropic.TextBlockParam = { type: "text", text: block.text };
        if (isCacheTarget) b.cache_control = { type: "ephemeral" };
        return b;
      }
      if (block.type === "tool_use") {
        const b: Anthropic.ToolUseBlockParam = {
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: block.input as Record<string, unknown>,
        };
        if (isCacheTarget) b.cache_control = { type: "ephemeral" };
        return b;
      }
      // Sprint 36C — multimodal: pass image blocks straight through
      // to the Anthropic SDK. Cache control on an image block is
      // permitted but cheaper to skip (the image bytes are the bulk
      // of the payload; ephemeral caching saves nothing meaningful
      // for one-shot uploads).
      if (block.type === "image") {
        const b: Anthropic.ImageBlockParam = {
          type: "image",
          source: {
            type: "base64",
            // SDK expects the literal media_type as a discriminated
            // union; we type-assert here because the canonical shape
            // accepts any string but the SDK's narrows to its known
            // set. Validation happens client-side at upload + on the
            // orchestrator's Zod schema.
            media_type: block.source.media_type as
              | "image/png"
              | "image/jpeg"
              | "image/webp"
              | "image/gif",
            data: block.source.data,
          },
        };
        return b;
      }
      // tool_result
      const b: Anthropic.ToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: block.tool_use_id,
        content: block.content,
        is_error: block.is_error,
      };
      if (isCacheTarget) b.cache_control = { type: "ephemeral" };
      return b;
    }),
  }));
}

function messagesToAnthropicSanitized(
  messages: ProviderMessage[],
  cacheLastAssistantMessage: boolean
): Anthropic.MessageParam[] {
  let lastAssistantIdx = -1;
  if (cacheLastAssistantMessage) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "assistant") {
        lastAssistantIdx = i;
        break;
      }
    }
  }

  const out: Anthropic.MessageParam[] = [];
  for (let mi = 0; mi < messages.length; mi += 1) {
    const m = messages[mi];
    const content: Array<
      | Anthropic.TextBlockParam
      | Anthropic.ToolUseBlockParam
      | Anthropic.ImageBlockParam
      | Anthropic.ToolResultBlockParam
    > = [];

    for (const block of m.content) {
      if (block.type === "text") {
        // Sonnet 5 rejects empty text blocks with
        // "messages: text content blocks must be non-empty". Older models
        // were more forgiving, so sanitize at the provider boundary.
        if (block.text.trim().length === 0) continue;
        content.push({ type: "text", text: block.text });
        continue;
      }
      if (block.type === "reasoning") {
        if (block.text.trim().length > 0) {
          content.push({ type: "text", text: block.text });
        }
        continue;
      }
      if (block.type === "tool_use") {
        content.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: block.input as Record<string, unknown>,
        });
        continue;
      }
      if (block.type === "image") {
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: block.source.media_type as
              | "image/png"
              | "image/jpeg"
              | "image/webp"
              | "image/gif",
            data: block.source.data,
          },
        });
        continue;
      }
      content.push({
        type: "tool_result",
        tool_use_id: block.tool_use_id,
        content: block.content,
        is_error: block.is_error,
      });
    }

    if (content.length === 0) continue;
    if (mi === lastAssistantIdx && cacheLastAssistantMessage) {
      content[content.length - 1]!.cache_control = { type: "ephemeral" };
    }
    out.push({ role: m.role, content });
  }
  return out;
}

/**
 * Convert Anthropic's native response into our canonical shape.
 *
 * Token usage is NOT a plain field rename. Anthropic reports
 * `input_tokens`, `cache_read_input_tokens` and
 * `cache_creation_input_tokens` as three DISJOINT counts. The canonical
 * shape follows the OpenAI convention that `computeCostUsd` is written
 * against, where `inputTokens` is the total and `cachedInputTokens` is a
 * SUBSET the calculator subtracts back out. We reconcile the two here —
 * see the note on `inputTokens` below.
 */
export function anthropicResponseToCanonical(
  r: Anthropic.Message,
  modelUsed: string
): GenerateResponse {
  const content = r.content
    .map(anthropicBlockToCanonical)
    .filter((block): block is ProviderContentBlock => block !== null)
    .filter((block) => block.type !== "text" || block.text.trim().length > 0);

  return {
    provider: "anthropic",
    model: modelUsed,
    content,
    stopReason: mapStopReason(r.stop_reason),
    usage: {
      // Fold cache reads back in so the calculator's
      // `max(0, inputTokens - cachedInputTokens)` lands on the real
      // uncached count. Anthropic excludes them from `input_tokens`, so
      // passing that through raw made every cache read silently erase an
      // equal number of FULL-RATE input tokens from the bill — a
      // systematic under-count of our own provider cost on every cached
      // turn. Cache WRITES deliberately stay out: they are billed
      // separately off `cacheCreationInputTokens` and the calculator does
      // not subtract them, so adding them here would double-count.
      inputTokens: (r.usage?.input_tokens ?? 0) + (r.usage?.cache_read_input_tokens ?? 0),
      outputTokens: r.usage?.output_tokens ?? 0,
      cachedInputTokens: r.usage?.cache_read_input_tokens ?? 0,
      // Anthropic charges this at 1.25× input rate when the
      // ephemeral cache breakpoint is first written. Surfaced here
      // so the orchestrator's billable math matches Sprint 3 and
      // turn-1 costs stop falling off the ledger.
      cacheCreationInputTokens: r.usage?.cache_creation_input_tokens ?? 0,
    },
  };
}

function toCanonicalResponse(r: Anthropic.Message, modelUsed: string): GenerateResponse {
  return anthropicResponseToCanonical(r, modelUsed);
}

function anthropicBlockToCanonical(block: Anthropic.ContentBlock): ProviderContentBlock | null {
  if (block.type === "text") {
    if (block.text.trim().length === 0) return null;
    return { type: "text", text: block.text };
  }
  if (block.type === "tool_use") {
    return { type: "tool_use", id: block.id, name: block.name, input: block.input };
  }
  // Unknown block types (e.g. provider-specific thinking blocks) are
  // intentionally not exposed to Moe chat/canvas history. The adapter
  // returns only canonical blocks the orchestrator understands.
  return null;
}

function mapStopReason(r: Anthropic.Message["stop_reason"]): GenerateResponse["stopReason"] {
  if (r === "end_turn" || r === "tool_use" || r === "max_tokens" || r === "stop_sequence") {
    return r;
  }
  return "error";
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
