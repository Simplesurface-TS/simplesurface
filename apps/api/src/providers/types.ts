/**
 * LLM provider contract — Sprint 4 abstraction over the Anthropic
 * + OpenAI SDKs.
 *
 * The canonical message / content / tool-spec shapes mirror
 * Anthropic's native types. Anthropic's provider passes these
 * through unchanged; OpenAI's provider translates in and out at
 * its boundary. Making "Anthropic shape = canonical" means the
 * orchestrator stays untouched when the primary provider answers
 * (the happy path), and the lossy translation is isolated to the
 * failover provider.
 *
 * Everything in this file is an interface — no runtime code. The
 * concrete implementations live next door in `anthropic.ts` and
 * `openai.ts`; the failover wrapper in `failover-client.ts` hands
 * the same interface back to the orchestrator.
 */

export type ProviderName = "anthropic" | "openai" | "fireworks" | "together";

/**
 * Canonical content blocks inside one message. Mirrors Anthropic's
 * `TextBlock | ToolUseBlock | ToolResultBlockParam` union. Keeping
 * field names identical means the Anthropic provider can emit and
 * accept these directly without conversion.
 */
export type ProviderContentBlock =
  | { type: "text"; text: string }
  /**
   * Provider-native hidden reasoning that must be replayed unchanged on the
   * next tool round. It is never rendered or persisted as answer text.
   */
  | { type: "reasoning"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }
  // Sprint 36C — multimodal Moe input. Anthropic's image content
  // block, base64 transport. Carried inside a user message alongside
  // text blocks. The Anthropic provider passes this through to the
  // SDK unchanged; the OpenAI provider maps it to Chat Completions
  // `image_url` parts with a data URL. `mediaType` is one of
  // "image/png" | "image/jpeg" | "image/webp" | "image/gif" — the
  // same set Anthropic accepts.
  | {
      type: "image";
      source: { type: "base64"; media_type: string; data: string };
    };

/**
 * One turn in the conversation. `content` is always an array of
 * blocks — never a raw string — so the provider doesn't have to
 * branch on shape. The orchestrator wraps its initial user prompt
 * into a single text block before calling generate().
 */
export interface ProviderMessage {
  role: "user" | "assistant";
  content: ProviderContentBlock[];
}

/**
 * Tool manifest the provider hands to the underlying SDK. The
 * `input_schema` is JSON Schema draft 2020-12 (already cleaned
 * up by `moe/tool-spec.ts`'s `normalizeJsonSchemaFor2020`).
 */
export interface ProviderToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface GenerateParams {
  model: string;
  /** Fully-assembled system prompt. Workspace context is already appended upstream. */
  system: string;
  messages: ProviderMessage[];
  tools: ProviderToolSpec[];
  maxTokens: number;
  /**
   * Request prompt-cache hints. Only Anthropic honours this today
   * (emits `cache_control: { type: "ephemeral" }` on system + last
   * tool); OpenAI caches automatically above ~1024 tokens and
   * ignores this flag.
   */
  cacheSystemAndTools: boolean;
  /**
   * Sprint 8 multi-turn optimisation. When true, also attach a
   * `cache_control: { type: "ephemeral" }` marker to the LAST
   * assistant message in the prior history. Anthropic caches
   * everything up to that breakpoint, so turns 2+ only pay to
   * (re-)send the new user message. No-op when the history contains
   * no assistant messages (turn 1). OpenAI ignores the flag.
   */
  cacheLastAssistantMessage?: boolean;
  /** Stable per-run key used by compatible hosts for prompt-cache affinity. */
  sessionAffinity?: string;
  /**
   * Sprint 16.10-B / 16.10-B' — tool selection mode.
   *
   *   - `"auto"` (default when omitted): the model picks zero or more
   *     tools per turn; parallel tool use is allowed. This is the
   *     Sprint 4 status quo and matches Anthropic / OpenAI defaults.
   *   - `"auto-single"`: the model still picks zero or one tool per
   *     turn, but it MAY NOT call multiple tools in parallel within
   *     the same response. Translates to Anthropic's
   *     `tool_choice: { type: "auto", disable_parallel_tool_use: true }`
   *     and OpenAI's `parallel_tool_calls: false`.
   *   - `{ type: "force"; toolName: string }`: the model is FORCED to
   *     emit exactly one tool_use of `toolName` on this turn. It
   *     cannot pick a different tool, and it cannot pick zero tools
   *     and write a chat reply instead. Translates to Anthropic's
   *     `tool_choice: { type: "tool", name, disable_parallel_tool_use: true }`
   *     and OpenAI's `tool_choice: { type: "function", function: { name } }`
   *     + `parallel_tool_calls: false`. Sprint 16.10-B' added this to
   *     close the residual D-001 loophole where the model could
   *     comply with the system-prompt directive in PROSE ("I've added
   *     it to your canvas") without actually emitting `run_skill`.
   *
   * The Moe orchestrator sets:
   *   - `"force-skill"` (i.e. `{ type: "force", toolName: "run_skill" }`)
   *     on ROUND 1 of a turn when the intent classifier detected a
   *     skill route — guarantees the run_skill tool fires.
   *   - `"auto-single"` on rounds 2+ of the same turn — the model
   *     needs to write the final chat reply after the tool_result
   *     comes back; forcing run_skill again would infinite-loop. We
   *     keep parallel-tool-use disabled to prevent late hedging.
   *   - `undefined` for free-form prose turns where the classifier
   *     didn't match — chat-mode multi-search fan-out stays allowed.
   *   - `"none"`: the model MAY NOT emit a tool call on this turn — it is
   *     forbidden at the sampler, not merely un-offered. Translates to
   *     Anthropic's `tool_choice: { type: "none" }` and OpenAI's
   *     `tool_choice: "none"`. Used by the post-loop answer-guarantee ladder
   *     (`ensure-answer.ts`): the FULL tools array still rides on the request
   *     (so the prompt-cache breakpoint on the last tool is preserved), but
   *     the rescue pass cannot search/cite/spawn — it can only write prose.
   *     Removing the tool *definitions* was never a real control (the API
   *     validates the request, never the model's choice of name); this is.
   */
  toolChoice?: "auto" | "auto-single" | "none" | { type: "force"; toolName: string };
}

export interface GenerateResponse {
  provider: ProviderName;
  /** Actual model that answered (may differ from params.model on fallback). */
  model: string;
  /** Canonical content blocks — same shape as ProviderMessage.content. */
  content: ProviderContentBlock[];
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "stop_sequence" | "error";
  usage: {
    inputTokens: number;
    outputTokens: number;
    /** Cache hits, 0 when absent on a provider. */
    cachedInputTokens: number;
    /**
     * Cache-writes — Anthropic charges 1.25× input rate when the
     * `cache_control: ephemeral` prefix is first written on turn 1
     * of a run. Billed against the user's daily cap alongside input
     * + output. OpenAI has no equivalent (it caches opportunistically
     * without a separate write charge) so the OpenAI provider always
     * reports 0 here. Optional at the type level so future providers
     * that don't surface this can omit it; concrete providers always
     * emit a number.
     */
    cacheCreationInputTokens?: number;
  };
}

export interface ProviderLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

/**
 * Signature shared by every BYOK resolver. Sprint 4 ships
 * `envKeyResolver` (env-var lookup). Sprint 4.5 adds a DB-backed
 * implementation; the orchestrator only depends on this type.
 */
export type ResolveApiKey = (provider: ProviderName, orgId: string) => Promise<string>;

/**
 * Per-request context threaded into every `provider.generate`
 * call. Kept intentionally small — providers don't need workspace
 * / user identity, only what's needed to authenticate the call and
 * report lifecycle events.
 *
 * `notifyRetry` is an optional extension the orchestrator supplies
 * so user-visible "we're retrying" SSE events keep working when
 * the retry loop lives inside the provider. Sprint 3 emitted
 * `run:retry` on the SSE stream; Sprint 4 preserves that signal
 * via this callback instead of hard-coding SSE into the provider.
 */
export interface ProviderContext {
  orgId: string;
  logger: ProviderLogger;
  abortSignal?: AbortSignal;
  resolveApiKey: ResolveApiKey;
  /** Optional UI-surfacing hook called before each backoff sleep on a retry. */
  notifyRetry?: (info: { provider: ProviderName; attempt: number; reason: string }) => void;
}

/**
 * The contract every concrete provider satisfies. The failover
 * client also implements this so the orchestrator can't tell it
 * apart from a single provider — the wrapper is invisible at the
 * call site.
 */
export interface LlmProvider {
  readonly name: ProviderName;
  generate(params: GenerateParams, context: ProviderContext): Promise<GenerateResponse>;
  /**
   * Sprint MOE.STREAM — optional token-streaming variant of `generate`.
   *
   * Same params/context as `generate`; additionally takes an `onDelta`
   * callback invoked with each text chunk as the provider emits it. The
   * returned `GenerateResponse` is the SAME canonical shape `generate`
   * returns (the full assembled message + usage), so the orchestrator's
   * post-call logic (whole-message "text" frame, cost accounting,
   * stopReason handling) stays identical — `onDelta` is purely
   * incremental UI sugar fired DURING generation.
   *
   * Optional so non-streaming providers (or a future provider that can't
   * stream) keep satisfying the contract; callers feature-detect with
   * `provider.generateStream ? ... : provider.generate(...)`.
   */
  generateStream?(
    params: GenerateParams,
    context: ProviderContext,
    // Inc 8.6a — may return a promise so the orchestrator can apply SSE
    // backpressure (await a socket `drain`) between chunks; the provider
    // `await`s it, pausing the upstream pull while the client is slow. A
    // plain `() => void` sink still satisfies this (await of undefined is
    // a no-op), so existing synchronous callers are unaffected.
    onDelta: (text: string) => void | Promise<void>
  ): Promise<GenerateResponse>;
}
