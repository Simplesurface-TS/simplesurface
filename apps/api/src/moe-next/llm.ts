// One client for every model: OpenAI-compatible chat with native tool calls, on each model's primary host with the
// others as fallbacks, in order (models.ts sets it). Every call returns its own token counts and cost, so the run's trace adds up to the real bill.
import { createHash } from "node:crypto";
import { providerKey, keyEnvName } from "./keys.js";
import { callCostUsd } from "./call-cost.js";
import {
  MODELS,
  OPENAI_TIER_PRICES,
  serviceTierOf,
  servedPrice,
  type Host,
  type ModelInfo,
  type ModelKey,
} from "./models.js";
import {
  currentCallRecord,
  keepCapture,
  keepFailedCall,
  type CallCapture,
} from "./call-capture.js";
import { recordHostAttempts, recordModelCall, redactErrorText } from "./trace.js";
import { defineNumber } from "../moe-content/store.js";
import { opsLog } from "../lib/ops-log.js";
import { alertFounder } from "../lib/founder-alerts.js";
import { sanitizeStringForJsonb } from "../lib/sanitize-jsonb.js";

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};
/** A user turn may carry pictures (the deck's rendered-slide review); every other turn is text. */
export type ContentPart =
  | {
      type: "text";
      text: string;
      /**
       * Ends a prefix the caller sends unchanged on its other calls: every message and part up to and including this
       * one. Claude caches only where it is told, so this is where it is told (cacheMarked); every other host caches a
       * repeated prefix on its own and is not sent the mark. Mark only a prefix that is sent again within minutes, and
       * send one call ahead of the rest: Claude writes a cached prefix at 1.25 times the input price, and each call
       * sent before the first one's reply starts writes its own.
       */
      cacheEnd?: true;
    }
  | { type: "image_url"; image_url: { url: string } };
export type Msg = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Thinking models (Kimi K3 in particular) need their reasoning passed back unchanged across tool turns. */
  reasoning_content?: string;
};
export type ToolSpec = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

/**
 * OpenAI refuses a prompt_cache_key (and a `user`) longer than this; the other hosts read the same value as a routing
 * hint. Every key promptCacheKey makes is well under it.
 */
export const CACHE_KEY_MAX = 64;

/**
 * The prompt-cache key for one conversation on one tier: the same on every call of every turn of that chat, so the
 * host routes them to one replica and the static prefix (the brief and the platform rules, agent.ts systemPrompt) is
 * read from cache on the next turn too. Before 24 Nov it was a fresh UUID per turn, so each turn started cold. A hash,
 * never the raw id: the hosts see no id of ours, and the key is a fixed 36 characters, well under CACHE_KEY_MAX.
 */
export function promptCacheKey(conversationId: string, tier: string): string {
  const h = createHash("sha256").update(`moe-chat:${conversationId}:${tier}`).digest("hex");
  return `moe-${h.slice(0, 32)}`;
}

export type CallOpts = {
  model: ModelKey;
  messages: Msg[];
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none" | "required";
  json?: boolean;
  maxTokens?: number;
  /**
   * Routes calls to the same replica so the prompt prefix stays cached: sent as OpenAI's prompt_cache_key (Responses),
   * as `user` (chat completions), as Together's prompt_cache_key and as Fireworks' x-session-affinity header. A chat turn sends promptCacheKey (stable
   * per conversation and tier), so its next turn lands where the static prefix is already cached.
   */
  affinity?: string;
  effort?: "low" | "medium" | "high";
  /** Request-body fields for one host only, set last (hosts turn reasoning off differently). */
  hostBody?: Partial<Record<Host, Record<string, unknown>>>;
  /** Overrides the model's default sampling temperature. */
  temperature?: number;
  timeoutMs?: number;
  /** How long the host may take to answer at all (the reply's first byte) before the call goes to the next host. The
   *  default grows with the output allowance (see firstByteMs); a caller that knows its call is slow can set it. */
  firstByteMs?: number;
  /** R1: a shorter wait for the first byte while another host is left to try (a research round's). The last host in the
   *  order always gets the full wait (firstByteMs), so a call never fails only because every host was slow. A host left
   *  at this shorter wait is "slow", not proven silent: it is not timed out (HOST_TIMEOUT_MS). A streamed call also has
   *  its first-token deadline (firstTokenMs): the shorter of the two applies. */
  failoverFirstByteMs?: number;
  /** How long a streamed call waits for the host's first token while another host is left to try; default by lane
   *  (firstTokenMs). Once a token has arrived the answer is never cut for being long. */
  firstTokenMs?: number;
  /** Which queue the call waits in. The run's own research, the narration lines and a file's model calls each have
   *  their own, so one cannot hold up another (see LANES). Default: the run. */
  lane?: Lane;
  /** Cancels the call (the run was stopped). */
  signal?: AbortSignal;
};
/** What a model sends back: always text. */
export type ReplyMsg = Msg & { content: string | null };
export type CallResult = {
  message: ReplyMsg;
  finish: string;
  host: Host;
  model: ModelKey;
  ms: number;
  inTok: number;
  cachedTok: number;
  outTok: number;
  thinkTok: number;
  usd: number;
  /** The hosts asked before the one that answered and given up on (silent, down, refusing, a bad reply), in order;
   *  absent when the first host answered. The turn record writes each as its own row; the research time budget does
   *  not count their wait (run.ts). */
  attempts?: HostAttempt[];
};

/** One host given up on during a call: when it was asked, how long the call waited on it, and why it was left. */
export type HostAttempt = {
  host: Host;
  /** Epoch ms when it was asked. */
  startedAt: number;
  ms: number;
  /** An HTTP status, "silent" or "bad_reply"; null for a network failure or a host that could not be asked. */
  why: number | "silent" | "slow" | "bad_reply" | null;
  error: string;
  /** The call's kind (its lane: "run" is a chat turn, "files" a build step, "helpers" a workflow helper), so cost and
   *  latency reports can tell a chat turn's switch from a build step's. */
  kind?: Lane;
};

const URLS: Record<Host, string> = {
  fireworks: "https://api.fireworks.ai/inference/v1/chat/completions",
  together: "https://api.together.xyz/v1/chat/completions",
  // OpenAI's own API, called directly with the key from the secret openai-api-key (keys.ts). A call without tools goes to
  // chat completions; a call with tools goes to OPENAI_RESPONSES_URL (see wireFor).
  openai: "https://api.openai.com/v1/chat/completions",
  // OpenAI-compatible: the chat voice (voice.ts), deployed with VOICE_PROVIDER=groq and the secret groq-api-key.
  groq: "https://api.groq.com/openai/v1/chat/completions",
  // A router over many hosts; the last fallback for every model it serves, and the only host for some.
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
};

/** OpenAI's gpt-6 models refuse function tools on chat completions (400, probed 2026-10-16: "use /v1/responses"), so a
 *  call with tools goes here. */
const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

/**
 * What every OpenRouter call carries. `data_collection: "deny"` sends it only to hosts that do not keep or train on
 * prompts (the research loop sends the same, services/research-loop/loop.py OPENROUTER_BODY); `allow_fallbacks` lets
 * OpenRouter move to another such host when one fails. A model's own `body` for the host, then the caller's hostBody,
 * still come after and win: field by field inside `provider`, whole for every other field (callHost).
 */
export const OPENROUTER_BODY = {
  provider: { data_collection: "deny", allow_fallbacks: true },
} as const;
/**
 * Claude's most cache marks in one request: openrouter.ai/docs/features/prompt-caching (read 2026-12-10), "There is a
 * limit of four explicit breakpoints." A prefix that ends at an earlier mark is still found from a later one (Anthropic
 * looks back 20 blocks from each).
 */
const CACHE_MARKS_MAX = 4;

/** A content part and a message as a host is sent them: a Claude call's marked part carries `cache_control`. */
type SentPart =
  | Exclude<ContentPart, { type: "text" }>
  | { type: "text"; text: string; cache_control?: { type: "ephemeral" } };
type SentMsg = Omit<Msg, "content"> & { content: string | SentPart[] | null };

/**
 * The messages as a host is sent them, with the caller's cache marks (ContentPart.cacheEnd) put the host's way.
 * - `told` (Claude, on OpenRouter, its only host): each marked part carries `cache_control: {type: "ephemeral"}`, the
 *   last four marks only. openrouter.ai/docs/features/prompt-caching (read 2026-12-10): "Place `cache_control` directly
 *   on individual content blocks"; a cache write is charged at 1.25 times the input price, a read at the listing's
 *   cached price (Sonnet 5.5: $0.10 against $2.00), and later calls go to the same provider ("provider sticky
 *   routing"). platform.claude.com/docs/en/build-with-claude/prompt-caching (read 2026-12-10): the cache covers
 *   "`tools`, `system`, and `messages` (in that order), up to and including the block designated with
 *   `cache_control`", lives 5 minutes from its last use, and needs 512 tokens on Sonnet 5.5 and Haiku 5.5; a shorter
 *   prefix is "processed without caching, and no error is returned".
 * - otherwise the mark is not sent: the other hosts cache a repeated prefix without one (OpenAI's prefix caching,
 *   Fireworks', Together's; OpenRouter's guide: OpenAI, DeepSeek and Moonshot models are "automated and does not
 *   require any additional configuration").
 * Messages with no mark come back as they were, so a call that marks nothing is sent exactly as before.
 */
function cacheMarked(messages: Msg[], told: boolean): SentMsg[] {
  // A part by its place (message, part), not by its object: one part object used twice is two blocks to the host.
  const placesOf = (pick: (p: ContentPart) => boolean): string[] =>
    messages.flatMap((m, i) =>
      Array.isArray(m.content) ? m.content.flatMap((p, j) => (pick(p) ? [`${i}:${j}`] : [])) : []
    );
  if (!placesOf((p) => p.type === "text" && "cacheEnd" in p).length) return messages;
  const kept = new Set(
    told ? placesOf((p) => p.type === "text" && p.cacheEnd === true).slice(-CACHE_MARKS_MAX) : []
  );
  return messages.map((m, i) =>
    Array.isArray(m.content)
      ? {
          ...m,
          content: m.content.map((p, j): SentPart => {
            if (p.type !== "text" || !("cacheEnd" in p)) return p;
            const { cacheEnd: _mark, ...part } = p;
            return kept.has(`${i}:${j}`) ? { ...part, cache_control: { type: "ephemeral" } } : part;
          }),
        }
      : m
  );
}

/** OpenRouter asks for these on every request (they name the app in its dashboard). */
const OPENROUTER_HEADERS = {
  "HTTP-Referer": "https://simplesurface.ai",
  "X-Title": "Simplesurface",
};

/**
 * Each host's rate limit is shared by every run in this process, so calls queue per host. They queue per lane too:
 * a 40-slide job fires a dozen calls at once, and in one shared queue the narration lines (which have 1.5 to 3 s) and
 * every other analyst's research round waited behind it. Each lane has its own room per host, so a busy lane only
 * waits on itself. The host's own limit still applies across lanes (a 429 is retried as before).
 */
export type Lane = "run" | "narration" | "files" | "helpers";
const LANE_ENV: Record<Lane, string> = {
  run: "MOE_CONCURRENCY",
  narration: "MOE_NARRATION_CONCURRENCY",
  files: "MOE_FILES_CONCURRENCY",
  // feat/workflows: a workflow's fan-out helpers, so a big job never starves other analysts' turns.
  helpers: "MOE_HELPERS_CONCURRENCY",
};
const laneLimit = (lane: Lane): number => Number(process.env[LANE_ENV[lane]] || 6);
const pools = new Map<string, { inFlight: number; queue: (() => void)[] }>();
async function slot<T>(host: Host, lane: Lane, fn: () => Promise<T>): Promise<T> {
  const key = `${host}:${lane}`;
  let p = pools.get(key);
  if (!p) pools.set(key, (p = { inFlight: 0, queue: [] }));
  if (p.inFlight >= laneLimit(lane)) await new Promise<void>((r) => p.queue.push(r));
  p.inFlight++;
  try {
    return await fn();
  } finally {
    p.inFlight--;
    p.queue.shift()?.();
  }
}
/** Waits `ms`, or rejects at once when the run is stopped (no retry after a stop). */
function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const done = () => {
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Wait before asking the same host again after a network failure (×1, ×2 …). */
export const NETWORK_RETRY_MS = 1500;
const networkRetryMs = defineNumber("setting:llm.network_retry_ms", NETWORK_RETRY_MS);

/** A model host failed (refused, down, timed out, or does not serve the model): not about the question asked. */
export class HostError extends Error {
  constructor(
    msg: string,
    public retryOtherHost: boolean,
    /**
     * What went wrong, for the failover log and the host's time out: an HTTP status, "silent" (no reply in the full
     * wait), "slow" (no reply in a caller's shorter failover wait: not proven silent) or "bad_reply".
     */
    public why?: number | "silent" | "slow" | "bad_reply"
  ) {
    super(msg);
  }
}

/**
 * A host that is out of credit (402), down (5xx), silent or answering nonsense is asked last for this long (B-4,
 * A3-S3: Moe was down ~16 min on a Together 402 because every call asked Together first). Never skipped outright:
 * when every host is timed out, the call still tries them in order.
 */
const HOST_TIMEOUT_MS = 60_000;
const hostOutUntil = new Map<Host, number>();
/**
 * A host that said it has no deployment of a model (servesNotModel), by host and model: asked last for that model, for
 * this long. Only that model: Together stopped serving DeepSeek V4 Flash (12 Nov) while it still serves V4 Pro. A
 * service with no other host for the model (the research loop has no OpenRouter key) still asks it.
 */
const NOT_SERVED_MS = 60 * 60_000;
const notServedUntil = new Map<string, number>();

/** For tests: forget every host's time out. */
export function __resetHostTimeouts(): void {
  hostOutUntil.clear();
  notServedUntil.clear();
}

/**
 * A 400 that is about the host, not the request: it has no deployment of the model ("endpoint_not_configured", Together
 * 12 Nov) or says the model is not available there. The same request on another host can work, as after a 404.
 */
export const servesNotModel = (status: number, text: string): boolean =>
  status === 400 &&
  /\b(?:endpoint_not_configured|model_not_available|no deployments configured)\b/i.test(text);

/** Whether this failure puts the host out for a while: out of credit, down, silent through the full wait or a reply
 *  that is not JSON. A host left at a shorter failover wait ("slow") is not: it may only have been slow. */
const timesOut = (why: HostError["why"]): boolean =>
  why === 402 || why === "silent" || why === "bad_reply" || (typeof why === "number" && why >= 500);

/** The hosts in the order to ask: those not timed out first (their own order), the timed-out ones last. */
function orderedHosts(hosts: Host[], model: ModelKey, now = Date.now()): Host[] {
  const out = (h: Host) =>
    (hostOutUntil.get(h) ?? 0) > now || (notServedUntil.get(`${h}|${model}`) ?? 0) > now;
  return [...hosts.filter((h) => !out(h)), ...hosts.filter(out)];
}

/** The parts of an OpenAI-compatible chat completion we read. */
type ChatResponse = {
  choices?: {
    finish_reason?: string;
    message?: { content?: string | null; reasoning_content?: string; tool_calls?: ToolCall[] };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    /** Where some of Together's models report the cached tokens instead (docs.together.ai prompt caching). */
    cached_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    /** OpenRouter only: what the call was charged, in US dollars (BYOK: OpenRouter's fee only; call-cost.ts). */
    cost?: number;
    /** OpenRouter only: served on our own provider key. */
    is_byok?: boolean;
    /** OpenRouter only: on a BYOK call, what the provider bills us directly. */
    cost_details?: { upstream_inference_cost?: number | null } | null;
  };
  /** OpenAI only: the service tier that served the call, which may differ from the one asked for (models.ts). */
  service_tier?: string;
};

/** The parts of an OpenAI Responses API reply we read (the openai host, calls with tools). */
type ResponsesReply = {
  status?: string;
  error?: { message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: {
    type?: string;
    id?: string;
    summary?: unknown[];
    encrypted_content?: string;
    content?: { type?: string; text?: string }[];
    call_id?: string;
    name?: string;
    arguments?: string;
  }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
  service_tier?: string;
};

/**
 * Which of OpenAI's two endpoints a call to the openai host uses. gpt-6 models answer function-tool calls only on the
 * Responses API (chat completions refuses them with any reasoning effort, and "none" is not offered), so a call with
 * tools goes there; every other call is plain chat completions.
 */
export const wireFor = (host: Host, o: Pick<CallOpts, "tools">): "chat" | "responses" =>
  host === "openai" && o.tools?.length ? "responses" : "chat";

/** The reasoning items of a Responses reply ride on the assistant message's `reasoning_content` under this prefix, and
 *  go back to OpenAI unchanged on the next turn (the call is stateless, store:false, so they cannot be looked up). */
const OPENAI_REASONING_PREFIX = "openai-reasoning-items:";
function reasoningItemsOf(m: Msg): unknown[] {
  if (!m.reasoning_content?.startsWith(OPENAI_REASONING_PREFIX)) return [];
  try {
    const items = JSON.parse(m.reasoning_content.slice(OPENAI_REASONING_PREFIX.length)) as unknown;
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

const textOf = (c: Msg["content"]): string =>
  typeof c === "string" ? c : (c ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");

/** Our messages as Responses API input items. */
export function toResponsesInput(messages: Msg[]): unknown[] {
  const input: unknown[] = [];
  for (const m of messages) {
    if (m.role === "system") input.push({ role: "system", content: textOf(m.content) });
    else if (m.role === "user") {
      input.push({
        role: "user",
        content:
          typeof m.content === "string" || m.content === null
            ? (m.content ?? "")
            : m.content.map((p) =>
                p.type === "text"
                  ? { type: "input_text", text: p.text }
                  : { type: "input_image", image_url: p.image_url.url }
              ),
      });
    } else if (m.role === "assistant") {
      input.push(...reasoningItemsOf(m));
      const text = textOf(m.content);
      if (text) input.push({ role: "assistant", content: text });
      for (const tc of m.tool_calls ?? [])
        input.push({
          type: "function_call",
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
        });
    } else {
      input.push({
        type: "function_call_output",
        call_id: m.tool_call_id,
        output: textOf(m.content),
      });
    }
  }
  return input;
}

/** A Responses reply in the chat-completions shape the rest of callHost reads. */
export function fromResponses(r: ResponsesReply): ChatResponse {
  if (r.status === "failed" || r.error)
    throw new HostError(`openai: ${r.error?.message ?? "the response failed"}`, false);
  const out = r.output ?? [];
  const tool_calls: ToolCall[] = out
    .filter((o) => o.type === "function_call")
    .map((o) => ({
      id: o.call_id ?? o.id ?? "",
      type: "function" as const,
      function: { name: o.name ?? "", arguments: o.arguments ?? "" },
    }));
  const content = out
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .map((c) => (c.type === "output_text" ? (c.text ?? "") : ""))
    .join("");
  const reasoning = out
    .filter((o) => o.type === "reasoning")
    .map((o) => ({
      type: "reasoning",
      id: o.id,
      summary: o.summary ?? [],
      ...(o.encrypted_content ? { encrypted_content: o.encrypted_content } : {}),
    }));
  const reason = r.incomplete_details?.reason;
  const finish = tool_calls.length
    ? "tool_calls"
    : r.status === "incomplete"
      ? reason === "max_output_tokens"
        ? "length"
        : (reason ?? "length")
      : "stop";
  return {
    choices: [
      {
        finish_reason: finish,
        message: {
          content: content || null,
          ...(tool_calls.length ? { tool_calls } : {}),
          ...(reasoning.length
            ? { reasoning_content: OPENAI_REASONING_PREFIX + JSON.stringify(reasoning) }
            : {}),
        },
      },
    ],
    usage: {
      prompt_tokens: r.usage?.input_tokens ?? 0,
      completion_tokens: r.usage?.output_tokens ?? 0,
      prompt_tokens_details: { cached_tokens: r.usage?.input_tokens_details?.cached_tokens ?? 0 },
      completion_tokens_details: {
        reasoning_tokens: r.usage?.output_tokens_details?.reasoning_tokens ?? 0,
      },
    },
    ...(typeof r.service_tier === "string" ? { service_tier: r.service_tier } : {}),
  };
}

/** What one picture is priced at when a host leaves out its usage: roughly what hosts bill for a slide-sized image. */
export const LIST_PRICE_IMAGE_TOKENS = 1500;

/**
 * The input tokens a reply without usage is priced at (the list-price fallback): about 4 characters a token for the
 * text, and a flat {@link LIST_PRICE_IMAGE_TOKENS} per picture. A picture's base64 data is not counted as characters
 * (a 1 MB slide image would otherwise price at ~350k tokens).
 */
export function listPriceInputTokens(messages: Msg[]): number {
  let images = 0;
  const text = JSON.stringify(messages, (_key, value: unknown) => {
    if (value && typeof value === "object" && (value as { type?: unknown }).type === "image_url") {
      images++;
      return undefined;
    }
    return value;
  });
  return Math.ceil(text.length / 4) + images * LIST_PRICE_IMAGE_TOKENS;
}

/**
 * Thinking never reaches the reply (LEAD-CONTRACT.md §8.5): every `<think>…</think>` pair, an unclosed `<think>` (all
 * after it: the model ran out of room mid-thought) and a lone `</think>` (all before it: the host dropped the opening
 * tag) come out of the content and into the reasoning, which goes back to the host only.
 */
export function splitThinking(content: string | null): {
  content: string | null;
  thinking: string;
} {
  if (!content || !/<\/?think>/.test(content)) return { content, thinking: "" };
  const thoughts: string[] = [];
  let text = content.replace(/<think>([\s\S]*?)<\/think>/g, (_, t: string) => {
    thoughts.push(t);
    return "";
  });
  const close = text.lastIndexOf("</think>");
  if (close >= 0) {
    thoughts.unshift(text.slice(0, close).replace(/<\/?think>/g, ""));
    text = text.slice(close + "</think>".length);
  }
  const open = text.indexOf("<think>");
  if (open >= 0) {
    thoughts.push(text.slice(open + "<think>".length));
    text = text.slice(0, open);
  }
  return { content: text.trim(), thinking: thoughts.join("") };
}

/** The longest a whole call may run (a reply's body counts: it is read inside this). */
const CALL_TIMEOUT_MS = 240_000;
/** How long a host may stay silent before a normal call is given up on and asked of the next host. */
export const FIRST_BYTE_MS = 75_000;
const callTimeoutMs = defineNumber("setting:llm.call_timeout_ms", CALL_TIMEOUT_MS);
const firstByteDefaultMs = defineNumber("setting:llm.first_byte_ms", FIRST_BYTE_MS);

/**
 * The models whose request carries a sampling temperature (the chat-completions hosts). The OpenAI models send none:
 * they take only their default (see callHost). Each is a setting in hundredths (content/quickwins,
 * `setting:llm.temperature_pct.<model>`), defaulting to the catalogue's value in models.ts.
 */
const TEMPERATURE_KEYED = [
  "kimi-k3",
  "deepseek-v4-pro",
  "minimax-m3",
  "glm-5.3",
  "glm-5.3-flash",
  "deepseek-v4-flash",
  "image-reader",
  "voice-groq",
] as const satisfies readonly ModelKey[];
const temperaturePct: Partial<Record<ModelKey, () => number>> = Object.fromEntries(
  TEMPERATURE_KEYED.map((m) => [
    m,
    defineNumber(`setting:llm.temperature_pct.${m}`, Math.round(MODELS[m].temperature * 100)),
  ])
);
/** The temperature a call that asks for none is sent with, read per call. */
const temperatureOf = (model: ModelKey): number => {
  const pct = temperaturePct[model];
  return pct ? pct() / 100 : MODELS[model].temperature;
};
/**
 * How long this call waits for the host to start answering. The calls here are not streamed, so a host answers once
 * the whole reply is written: the wait has to grow with the reply a call allows. The default allowance (8,000 tokens)
 * and every voice, planning and checking call get FIRST_BYTE_MS; a call that allows a long write waits 10 ms more for
 * each token beyond that. Never more than the call's own time limit.
 */
export function firstByteMs(o: Pick<CallOpts, "firstByteMs" | "maxTokens" | "timeoutMs">): number {
  const total = o.timeoutMs ?? callTimeoutMs();
  const wanted =
    o.firstByteMs ?? firstByteDefaultMs() + Math.max(0, (o.maxTokens ?? 8000) - 8000) * 10;
  return Math.min(total, wanted);
}

/**
 * The first-token deadline: how long a streamed call waits for the host's first token (text, reasoning or a tool call)
 * while another host is left to try. Past it, the call is cut and the same request goes to the next host (25 Nov:
 * "when the main provider is slow, switch to the backup"). Only the wait to start counts: once tokens flow, a long
 * answer is never cut. A chat turn's calls (the run lane) get FIRST_TOKEN_MS; a build step's (files) and a workflow
 * helper's (helpers), which send longer prompts, get FIRST_TOKEN_BUILD_MS. Both are settings
 * (`setting:llm.first_token_ms`, `setting:llm.first_token_build_ms`). The last host is not held to it: it gets the full
 * wait (firstByteMs), as before.
 */
export const FIRST_TOKEN_MS = 12_000;
export const FIRST_TOKEN_BUILD_MS = 30_000;
const firstTokenRunMs = defineNumber("setting:llm.first_token_ms", FIRST_TOKEN_MS);
const firstTokenBuildMs = defineNumber("setting:llm.first_token_build_ms", FIRST_TOKEN_BUILD_MS);
function firstTokenMs(o: Pick<CallOpts, "firstTokenMs" | "lane">): number {
  if (o.firstTokenMs !== undefined) return o.firstTokenMs;
  const lane = o.lane ?? "run";
  return lane === "files" || lane === "helpers" ? firstTokenBuildMs() : firstTokenRunMs();
}

/**
 * A streamed call that has started answering is given up on only when the host goes quiet mid-answer for this long (a
 * dropped connection the socket never reports), never for the answer's length.
 */
const STREAM_STALL_MS = 90_000;

/**
 * Whether this call is read as a stream: every call to an open-model host (Fireworks, Together, Groq, OpenRouter)
 * except the narration lane's (short lines on their own tight time limit, hedged in voice.ts). OpenAI's gpt-6 models
 * send no token while they reason, so a first-token deadline would cut a healthy call: they are read whole, as before.
 */
const streams = (host: Host, o: Pick<CallOpts, "tools" | "lane">): boolean =>
  wireFor(host, o) === "chat" && host !== "openai" && (o.lane ?? "run") !== "narration";

/** One server-sent chunk of a streamed chat completion, the parts we read. */
type StreamChunk = {
  error?: { message?: string; code?: number | string };
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      /** OpenRouter's and Groq's name for the reasoning. Counted as a first token; not kept (as before). */
      reasoning?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: ChatResponse["usage"];
  /** Groq puts the usage here on the last chunk. */
  x_groq?: { usage?: ChatResponse["usage"] };
};

/** A streamed reply, assembled chunk by chunk into the shape a whole reply has, so the rest of callHost is unchanged. */
export class StreamAssembler {
  private content = "";
  private reasoning = "";
  private calls: { id: string; name: string; args: string }[] = [];
  private finish: string | undefined;
  private usage: ChatResponse["usage"];
  /** True once a token (text, reasoning or a tool call) or the finish has arrived. */
  started = false;
  /** True once the host said the reply is complete ([DONE] or a finish reason). */
  complete = false;

  /** Reads one `data:` payload. Throws a HostError on a chunk that is not JSON or that carries the host's error. */
  push(data: string, host: Host): void {
    if (data === "[DONE]") {
      this.complete = true;
      return;
    }
    let c: StreamChunk;
    try {
      c = JSON.parse(data) as StreamChunk;
    } catch {
      throw new HostError(`${host} sent a stream chunk that is not JSON`, true, "bad_reply");
    }
    if (c.error) {
      const code = Number(c.error.code);
      throw new HostError(
        `${host} stream error: ${String(c.error.message ?? "unknown").slice(0, 400)}`,
        true,
        Number.isInteger(code) && code >= 400 ? code : "bad_reply"
      );
    }
    const u = c.usage ?? c.x_groq?.usage;
    if (u) this.usage = u;
    for (const ch of c.choices ?? []) {
      const d = ch.delta ?? {};
      if (d.content) {
        this.content += d.content;
        this.started = true;
      }
      if (d.reasoning_content) {
        this.reasoning += d.reasoning_content;
        this.started = true;
      }
      if (d.reasoning) this.started = true;
      for (const t of d.tool_calls ?? []) {
        const i = t.index ?? this.calls.length;
        const cur = (this.calls[i] ??= { id: "", name: "", args: "" });
        if (t.id) cur.id = t.id;
        const name = t.function?.name;
        // Sent whole in the first chunk by most hosts; a host that repeats it whole is not doubled.
        if (name && name !== cur.name) cur.name += name;
        cur.args += t.function?.arguments ?? "";
        this.started = true;
      }
      if (ch.finish_reason) {
        this.finish = ch.finish_reason;
        this.started = true;
        this.complete = true;
      }
    }
  }

  /** The reply as a whole chat completion. */
  result(): ChatResponse {
    const tool_calls: ToolCall[] = this.calls
      .filter(Boolean)
      .map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.args } }));
    return {
      choices: [
        {
          finish_reason: this.finish ?? "",
          message: {
            content: this.content || null,
            ...(this.reasoning ? { reasoning_content: this.reasoning } : {}),
            ...(tool_calls.length ? { tool_calls } : {}),
          },
        },
      ],
      ...(this.usage ? { usage: this.usage } : {}),
    };
  }
}

/**
 * Reads a reply's body. A streamed one (server-sent events) is assembled chunk by chunk; `onToken` is called once, at
 * the first token, and `onChunk` on every chunk (the stall timer). A body that is not a stream (a host that ignored
 * `stream`, an error page) is read whole and parsed as JSON as before, its arrival counting as the first token.
 */
async function readReply(
  res: Response,
  host: Host,
  onToken: () => void,
  onChunk: () => void
): Promise<{ raw: unknown; streamed: boolean }> {
  const body = res.body;
  if (!body) {
    onToken();
    return { raw: JSON.parse(await res.text()) as unknown, streamed: false };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let mode: "sniff" | "sse" | "json" = "sniff";
  const asm = new StreamAssembler();
  const lines = (final: boolean) => {
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0 || (final && buf)) {
      const line = (nl >= 0 ? buf.slice(0, nl) : buf).replace(/\r$/, "");
      buf = nl >= 0 ? buf.slice(nl + 1) : "";
      // Comments (": OPENROUTER PROCESSING" keep-alives), event names and blank lines are not tokens.
      if (!line.startsWith("data:")) continue;
      const was = asm.started;
      asm.push(line.slice(5).trim(), host);
      if (!was && asm.started) onToken();
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        onChunk();
        buf += decoder.decode(value, { stream: true });
      }
      if (mode === "sniff") {
        const head = buf.trimStart();
        if (head.length >= 5 || done)
          mode = /^(?:data:|:|event:|id:|retry:)/.test(head) ? "sse" : head ? "json" : mode;
      }
      if (mode === "sse") lines(done);
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  buf += decoder.decode();
  if (mode === "sse") {
    lines(true);
    if (!asm.started && !asm.complete)
      throw new HostError(`${host} sent an empty stream`, true, "bad_reply");
    // A stream that ends with no finish and no [DONE] was cut off on the way: a blip, retried like one.
    if (!asm.complete) throw new TypeError(`${host} stream ended before the reply was complete`);
    return { raw: asm.result(), streamed: true };
  }
  onToken();
  return { raw: JSON.parse(buf) as unknown, streamed: false };
}

/** A key the host rejected (401, 403): its account here is wrong, which says nothing about the next host. */
const rejectsKey = (status: number) => status === 401 || status === 403;

/**
 * The request body as the host reads it, every string well-formed: a lone UTF-16 surrogate (half an emoji, left by a
 * cut somewhere upstream) is dropped, as is a null byte. JSON.stringify keeps a lone surrogate as an escape, and a host
 * rejects the whole request for it (Together 400 json_syntax_error, live 3 Nov, file job 4c9e6bae), which would fail
 * the same way on every host. Every call to every host is sent through here, so no caller has to remember it.
 */
export function wellFormedJson(body: unknown): string {
  return JSON.stringify(body, (_key, value: unknown) =>
    typeof value === "string" ? sanitizeStringForJsonb(value) : value
  );
}

async function callHost(
  host: Host,
  o: CallOpts,
  netRetries: number,
  /** The wait for the first byte is a caller's shorter failover wait (R1): no reply in it is "slow", not "silent". */
  shortWait = false
): Promise<CallResult> {
  const cfg = (MODELS[o.model] as ModelInfo).hosts[host];
  if (!cfg) throw new HostError(`${MODELS[o.model].label} is not offered on ${host}`, true);
  const key = providerKey(host);
  if (!key) throw new HostError(`The ${host} key is not configured (${keyEnvName(host)})`, true);
  const wire = wireFor(host, o);
  // The caller's cache marks, put this host's way: Claude is told where to cache, no other host is sent them. The
  // Responses input (toResponsesInput) never carries one.
  const messages = cacheMarked(
    o.messages,
    host === "openrouter" && cfg.id.startsWith("anthropic/")
  );
  let body: Record<string, unknown>;
  if (wire === "responses") {
    // Probed 2026-10-16 on gpt-6.1-sol: stateless (store:false) with the reasoning items asked back, function tools
    // not strict (our schemas are not), no temperature (the model takes only its default).
    body = {
      model: cfg.id,
      input: toResponsesInput(o.messages),
      max_output_tokens: o.maxTokens ?? 8000,
      store: false,
      include: ["reasoning.encrypted_content"],
      tools: o.tools!.map((t) => ({
        type: "function",
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
        strict: false,
      })),
      tool_choice: o.toolChoice ?? "auto",
    };
    if (o.json) body.text = { format: { type: "json_object" } };
    if (o.effort) body.reasoning = { effort: o.effort };
    if (o.affinity) body.prompt_cache_key = o.affinity;
  } else if (host === "openai") {
    // gpt-6 chat completions (probed 2026-10-16): max_completion_tokens, reasoning_effort low|medium|high|xhigh when a
    // step asks, and no temperature (400 "only the default (1) is supported"). The reasoning of an earlier tool turn
    // is not an input here.
    body = {
      model: cfg.id,
      messages: messages.map(({ reasoning_content: _r, ...m }) => m),
      max_completion_tokens: o.maxTokens ?? 8000,
    };
    if (o.json) body.response_format = { type: "json_object" };
    if (o.effort) body.reasoning_effort = o.effort;
    if (o.affinity) body.user = o.affinity;
  } else {
    body = {
      model: cfg.id,
      messages,
      temperature: o.temperature ?? temperatureOf(o.model),
      max_tokens: o.maxTokens ?? 8000,
    };
    if (o.tools?.length) {
      body.tools = o.tools;
      body.tool_choice = o.toolChoice ?? "auto";
    }
    if (o.json) body.response_format = { type: "json_object" };
    // OpenRouter takes the effort as its own `reasoning` object; every other host as the OpenAI field. A call that
    // names none goes to OpenRouter at the effort the primary host runs the model at (ModelInfo.backupEffort): its
    // hosts each have their own default, and a round that fell over thought ~10 times as long (12-26 Nov).
    const effort = o.effort ?? (host === "openrouter" ? backupEffortOf(o.model) : undefined);
    if (effort) {
      if (host === "openrouter") body.reasoning = { effort };
      else body.reasoning_effort = effort;
    }
    if (o.affinity) body.user = o.affinity;
    // Together routes on prompt_cache_key, a body field (docs.together.ai, prompt caching: a stable key on requests
    // that share a prefix raises the odds of a hit); its docs name no header and not `user`. Without it, round 1 of a
    // chat's next turn read ~0% from the cache (12-26 Nov).
    if (o.affinity && host === "together") body.prompt_cache_key = o.affinity;
  }
  if (host === "openrouter") Object.assign(body, OPENROUTER_BODY);
  // Read as a stream, so the wait on the host can be timed to its first token, not to the whole answer; the usage comes
  // on the last chunk. The reply is assembled before it is handed back, so no caller sees a difference.
  const streamed = streams(host, o);
  if (streamed) Object.assign(body, { stream: true, stream_options: { include_usage: true } });
  // The model's own per-host fields first; the caller's hostBody for this call last, so it wins.
  Object.assign(body, cfg.body);
  Object.assign(body, o.hostBody?.[host]);
  // OpenRouter's provider preferences are merged field by field in the same order, so a model's routing (models.ts
  // FASTEST_PROVIDER) adds to OPENROUTER_BODY's data policy rather than replacing it.
  if (host === "openrouter")
    body.provider = {
      ...OPENROUTER_BODY.provider,
      ...(cfg.body?.provider as Record<string, unknown> | undefined),
      ...(o.hostBody?.openrouter?.provider as Record<string, unknown> | undefined),
    };

  const t0 = Date.now();
  const retryMs = networkRetryMs();
  // A caller's own time limit holds for the whole call. The default one holds only until the first token of a streamed
  // reply: past it the answer is never cut for its length, only for a stall (STREAM_STALL_MS).
  const ownLimit = o.timeoutMs !== undefined;
  const timeoutMs = o.timeoutMs ?? callTimeoutMs();
  // A network failure (fetch failed, connection reset, timeout) is retried on the same host after a short wait:
  // a blip on the primary host should not cost the run or send it to the fallback.
  let netFailures = 0;
  const networkRetry = async (e: unknown, what: string): Promise<void> => {
    if (o.signal?.aborted) throw e;
    if (netFailures++ >= netRetries)
      throw new HostError(`${host} ${what}: ${(e as Error).message}`, true);
    await pause(retryMs * netFailures, o.signal);
  };
  let j!: ChatResponse;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    let read: Promise<{ raw: unknown; streamed: boolean }> | undefined;
    const silence = new AbortController();
    const overall = new AbortController();
    let silent = false;
    let stalled = false;
    const timers: {
      first?: ReturnType<typeof setTimeout>;
      whole?: ReturnType<typeof setTimeout>;
      stall?: ReturnType<typeof setTimeout>;
    } = {};
    const clearTimers = () => {
      clearTimeout(timers.first);
      clearTimeout(timers.whole);
      clearTimeout(timers.stall);
    };
    try {
      res = await slot(host, o.lane ?? "run", async () => {
        // The wait for the host's first token (a whole reply's first byte) starts when the call is sent, not while it
        // queues.
        const wait = firstByteMs(o);
        timers.first = setTimeout(() => {
          silent = true;
          silence.abort();
        }, wait);
        timers.whole = setTimeout(
          () => overall.abort(new Error(`timed out after ${timeoutMs} ms`)),
          timeoutMs
        );
        const signal = AbortSignal.any([
          ...(o.signal ? [o.signal] : []),
          overall.signal,
          silence.signal,
        ]);
        const r = await fetch(wire === "responses" ? OPENAI_RESPONSES_URL : URLS[host], {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            ...(o.affinity ? { "x-session-affinity": o.affinity } : {}),
            ...(host === "openrouter" ? OPENROUTER_HEADERS : {}),
          },
          body: wellFormedJson(body),
          signal,
        });
        if (!r.ok || !streamed) {
          // A whole reply, or a refusal: its first byte is the answer starting, as before.
          clearTimeout(timers.first);
          return r;
        }
        // A stream sends its headers at once: the first-token wait goes on while its body is read, inside the host's
        // slot as a whole reply's wait was.
        const p = readReply(
          r,
          host,
          () => {
            clearTimeout(timers.first);
            if (!ownLimit) clearTimeout(timers.whole);
          },
          () => {
            clearTimeout(timers.stall);
            timers.stall = setTimeout(() => {
              stalled = true;
              overall.abort(new Error(`no data for ${STREAM_STALL_MS} ms`));
            }, STREAM_STALL_MS);
          }
        );
        read = p;
        // Its errors are read below, with the whole reply's.
        await p.catch(() => undefined);
        return r;
      });
    } catch (e) {
      clearTimers();
      // A host that never started answering is not asked again while another host is waiting: the next host is.
      if (silent && !o.signal?.aborted && netRetries <= 1)
        throw new HostError(
          `${host} sent no reply in ${Math.round(firstByteMs(o) / 1000)} s`,
          true,
          shortWait ? "slow" : "silent"
        );
      await networkRetry(e, silent ? "sent no reply" : "did not answer");
      continue;
    }
    if (read) {
      try {
        const got = await read;
        clearTimers();
        j = got.raw as ChatResponse;
        break;
      } catch (e) {
        clearTimers();
        if (e instanceof HostError) throw e;
        // The stream's first token never came (the deadline): as for a host that never answered.
        if (silent && !o.signal?.aborted && netRetries <= 1)
          throw new HostError(
            `${host} sent no reply in ${Math.round(firstByteMs(o) / 1000)} s`,
            true,
            shortWait ? "slow" : "silent"
          );
        if (e instanceof SyntaxError)
          throw new HostError(`${host} sent a reply that is not JSON`, true, "bad_reply");
        await networkRetry(
          e,
          silent ? "sent no reply" : stalled ? "stalled mid-reply" : "broke off its reply"
        );
        continue;
      }
    }
    if (res.status === 429 && attempt < 3) {
      clearTimers();
      const wait = Number(res.headers.get("retry-after")) * 1000 || 3000 * 2 ** attempt;
      await res.text().catch(() => "");
      await pause(Math.min(wait, 30_000), o.signal);
      continue;
    }
    if (res.status >= 500 && attempt < 1) {
      clearTimers();
      await res.text().catch(() => "");
      await pause(2000, o.signal);
      continue;
    }
    if (!res.ok) {
      clearTimers();
      const text = (await res.text()).slice(0, 400);
      // A bad request would fail on the other host too; overload and outages are worth one try elsewhere.
      // So is a 402: the host's account is out of credit, which says nothing about the next host.
      // So is a 404: the host does not serve this model ("Model not found, inaccessible, and/or not
      // deployed"), which says nothing about the other host -- Fireworks withdrew both DeepSeek V4
      // deployments on 2026-09-26 while Together kept serving the same versions.
      // And so is a 401 or 403: this host's key was revoked or rotated, which says nothing about the next host.
      // And so is a 400 that says the host has no deployment of the model (servesNotModel): a 404 in all but its
      // status (Together, 12 Nov: DeepSeek V4 Flash 0731 answered 400 endpoint_not_configured, so every chat-voice
      // check skipped OpenRouter's V4 Flash and went to its Groq fallback).
      throw new HostError(
        `${host} ${res.status}: ${text}`,
        res.status === 429 ||
          res.status === 402 ||
          res.status >= 500 ||
          res.status === 404 ||
          rejectsKey(res.status) ||
          servesNotModel(res.status, text),
        res.status
      );
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch (e) {
      clearTimers();
      // A reply that is not JSON is not a blip (a proxy's error page, a broken host): the next host is asked (B-4).
      // A connection dropped while reading it is a blip.
      if (e instanceof SyntaxError)
        throw new HostError(`${host} sent a reply that is not JSON`, true, "bad_reply");
      await networkRetry(e, "broke off its reply");
      continue;
    }
    clearTimers();
    j = wire === "responses" ? fromResponses(raw as ResponsesReply) : (raw as ChatResponse);
    break;
  }
  const choice = j.choices?.[0] || {};
  const m = choice.message || {};
  const split = splitThinking(m.content ?? null);
  const content = split.content;
  const reasoning = [m.reasoning_content, split.thinking].filter(Boolean).join("") || undefined;
  // A host that leaves out its usage would be metered at $0 (B-4, A3-L2): the call is priced at the list price from
  // its size instead (about 4 characters a token), and the gap is logged.
  const noUsage = !j.usage || (!j.usage.prompt_tokens && !j.usage.completion_tokens);
  if (noUsage)
    opsLog("warn", "moe.cost.missing", { provider: host, model: o.model, what: "usage" });
  const inTok = noUsage ? listPriceInputTokens(o.messages) : j.usage?.prompt_tokens || 0;
  const cachedTok = j.usage?.prompt_tokens_details?.cached_tokens || j.usage?.cached_tokens || 0;
  const outTok = noUsage
    ? Math.ceil(((m.content ?? "").length + (reasoning ?? "").length) / 4)
    : j.usage?.completion_tokens || 0;
  // OpenAI's service tier (models.ts servedPrice). A call that asked for a tier and was served on another (Fast traffic
  // served at Standard speed) is said, so its timing is not read as the tier it asked for. A call served on Fast whose
  // model has no Fast price in OPENAI_TIER_PRICES is metered at its registry price, and that gap is said too.
  const asked = body.service_tier;
  const served = typeof j.service_tier === "string" ? j.service_tier : undefined;
  if (host === "openai" && served !== undefined) {
    if (serviceTierOf(asked) !== null && serviceTierOf(served) !== serviceTierOf(asked))
      opsLog("info", "moe.openai.service_tier", {
        model: o.model,
        kind: o.lane ?? "run",
        asked,
        served,
      });
    if (serviceTierOf(served) === "fast" && !OPENAI_TIER_PRICES[cfg.id]?.fast)
      opsLog("warn", "moe.cost.missing", {
        provider: host,
        model: o.model,
        what: "service_tier",
        served,
      });
  }
  return {
    message: {
      role: "assistant",
      content,
      ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
      ...(reasoning ? { reasoning_content: reasoning } : {}),
    },
    finish: choice.finish_reason || "",
    host,
    model: o.model,
    ms: Date.now() - t0,
    inTok,
    cachedTok,
    outTok,
    thinkTok: j.usage?.completion_tokens_details?.reasoning_tokens || 0,
    // The host's reported cost when it has one (OpenRouter's host may not be the cheapest listed; a BYOK call adds the
    // provider's upstream bill), else the list price, on OpenAI at the service tier that served the call; never $0 for
    // a paid call that used tokens (call-cost.ts).
    usd: callCostUsd({
      host,
      model: o.model,
      price: servedPrice(host, cfg.id, cfg.price, asked, served),
      usage: j.usage,
      inTok,
      cachedTok,
      outTok,
    }),
  };
}

/** The effort a call that names none is sent to OpenRouter at: the primary host's (ModelInfo.backupEffort). */
const backupEffortOf = (model: ModelKey): CallOpts["effort"] =>
  (MODELS[model] as ModelInfo).backupEffort;

/** The hosts a call may go to, primary first; a host that withdrew the model is never asked. */
export function callHosts(model: ModelKey): Host[] {
  const hosts = (MODELS[model] as ModelInfo).hosts;
  return (Object.keys(hosts) as Host[]).filter((h) => !hosts[h]?.withdrawn);
}

/**
 * One model call on the model's primary host, then each next host in order when one is overloaded, out of credit
 * (429, 402), down (5xx), silent for too long (firstByteMs), does not serve the model (404) or refuses our key
 * (401, 403). A host with no key is skipped, so a fallback that was never
 * set up neither costs a failed try nor hides what really went wrong; when no host has a key, the first one says so. A
 * network failure is retried on the same host first: once when there is another host, twice when there is none.
 */
export async function chat(o: CallOpts): Promise<CallResult> {
  // The Moe bench's record (call-capture.ts): only when the work this call belongs to has a record on.
  const rec = currentCallRecord();
  if (!rec) return chatOnHosts(o);
  const startedAt = Date.now();
  const write = (c: CallCapture, ctx: NonNullable<typeof rec>, r?: CallResult): void =>
    recordModelCall(ctx.rec, ctx.label, {
      parentSeq: ctx.parentSeq,
      startedAt,
      ms: r?.ms ?? Date.now() - startedAt,
      model: MODELS[r?.model ?? o.model].label,
      host: r?.host ?? null,
      tokens: r ? { input: r.inTok, cachedInput: r.cachedTok, output: r.outTok } : null,
      usd: r?.usd ?? 0,
      prompt: c.prompt,
      reply: c.reply,
    });
  try {
    const r = await chatOnHosts(o);
    // A record outside the turn writes its own rows: the hosts given up on first (a turn's mirror site writes them).
    if (rec.mode === "write")
      recordHostAttempts(rec.rec, rec.label, {
        model: MODELS[r.model].label,
        attempts: r.attempts,
        parentSeq: rec.parentSeq,
      });
    keepCapture(rec, o, r, (c, ctx) => write(c, ctx, r));
    return r;
  } catch (e) {
    keepFailedCall(rec, o, redactErrorText(e), (c, ctx) => write(c, ctx));
    throw e;
  }
}

async function chatOnHosts(o: CallOpts): Promise<CallResult> {
  const all = callHosts(o.model);
  if (!all.length) throw new Error(`${MODELS[o.model].label} has no host to call`);
  const keyed = all.filter((h) => providerKey(h));
  const hosts = orderedHosts(keyed.length ? keyed : all.slice(0, 1), o.model);
  const failed: string[] = [];
  const attempts: HostAttempt[] = [];
  for (const [i, host] of hosts.entries()) {
    const last = i === hosts.length - 1;
    const askedAt = Date.now();
    try {
      // Another host is left: this one gets the shorter of the first-token deadline (a streamed call) and the caller's
      // failover wait, when either is shorter than the full wait. The last host always gets the full wait.
      const fullWait = firstByteMs(o);
      const shorter = Math.min(
        streams(host, o) ? firstTokenMs(o) : Infinity,
        o.failoverFirstByteMs ?? Infinity
      );
      const shortWait = !last && shorter < fullWait;
      const opts = shortWait ? { ...o, firstByteMs: shorter } : o;
      const r = await callHost(host, opts, hosts.length === 1 ? 2 : 1, shortWait);
      // Founder alerts: a host that was out of credit or refused our key answers again (a no-op otherwise).
      alertFounder("host_ok", { host });
      return attempts.length ? { ...r, attempts } : r;
    } catch (e) {
      if (e instanceof HostError && timesOut(e.why) && !o.signal?.aborted)
        hostOutUntil.set(host, Date.now() + HOST_TIMEOUT_MS);
      // Founder alerts: out of credit (402) or our key refused (401, 403): the founder is told what Moe falls back to.
      if (e instanceof HostError && (e.why === 402 || e.why === 401 || e.why === 403))
        alertFounder("host_down", {
          host,
          status: e.why,
          model: MODELS[o.model]?.label ?? o.model,
          fallback: last ? null : (hosts[i + 1] ?? null),
        });
      // No deployment of this model there: that host is asked last for this model only, for an hour.
      if (e instanceof HostError && e.why === 400 && e.retryOtherHost)
        notServedUntil.set(`${host}|${o.model}`, Date.now() + NOT_SERVED_MS);
      const more = e instanceof HostError && e.retryOtherHost && !last && !o.signal?.aborted;
      if (more) {
        const waitedMs = Date.now() - askedAt;
        const kind = o.lane ?? "run";
        // Said at warn, with a log alert on it (deploy/monitoring): a failover is never silent (B-4). The wait and the
        // call's kind ride along, so a slow-start switch can be told from an outage in the latency reports.
        opsLog("warn", "moe.host.failover", {
          model: o.model,
          from: host,
          to: hosts[i + 1],
          why: e.why ?? null,
          waitedMs,
          kind,
        });
        failed.push(e.message);
        // Given up on before it answered: no tokens were read from it, so it is recorded at no cost (trace.ts
        // recordHostAttempts); only the host that answers is metered.
        attempts.push({
          host,
          startedAt: askedAt,
          ms: waitedMs,
          why: e.why ?? null,
          error: e.message,
          kind,
        });
        continue;
      }
      if (!failed.length || o.signal?.aborted) throw e;
      throw new HostError([...failed, (e as Error).message].join("; fallback: "), false);
    }
  }
  throw new Error(`${MODELS[o.model].label} has no host to call`); // unreachable: the last host returns or throws
}

function parseJSON(text: string): unknown {
  const s = text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "");
  const a = s.indexOf("{"),
    b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error(`no JSON object in the reply: ${s.slice(0, 160)}`);
  return JSON.parse(s.slice(a, b + 1));
}

/** A failed JSON call, carrying the calls already made so their cost is still counted. */
export class JSONReplyError extends Error {
  constructor(
    msg: string,
    public calls: CallResult[],
    /** True when the model spent its whole output allowance (reasoning included) before a reply. */
    public outOfRoom = false
  ) {
    super(msg);
  }
}

/** A JSON-returning call; an unparseable reply gets its parse error shown back once. `T` is the shape asked for in
 *  the prompt — callers still guard each field, since a model can return anything. */
export async function chatJSON<T = Record<string, unknown>>(
  o: CallOpts
): Promise<{ data: Partial<T>; calls: CallResult[] }> {
  const first = await chat({ ...o, json: true });
  // Reasoning that fills the whole output allowance leaves no reply; asking again would repeat it.
  if (!first.message.content?.trim() && first.finish === "length") {
    throw new JSONReplyError(
      `the model used its whole output allowance (${o.maxTokens ?? 8000} tokens) before replying`,
      [first],
      true
    );
  }
  try {
    return { data: parseJSON(first.message.content || "") as Partial<T>, calls: [first] };
  } catch (e) {
    const again = await chat({
      ...o,
      json: true,
      messages: [
        ...o.messages,
        { role: "assistant", content: first.message.content || "" },
        {
          role: "user",
          content: `That reply was not valid JSON (${(e as Error).message}). Return the complete corrected JSON object only.`,
        },
      ],
    });
    try {
      return { data: parseJSON(again.message.content || "") as Partial<T>, calls: [first, again] };
    } catch (e2) {
      throw new JSONReplyError((e2 as Error).message, [first, again]);
    }
  }
}

/** `chat` for a file's model calls: they wait in the files lane, so a 40-slide job does not hold up anyone's answer. */
export const filesChat = (o: CallOpts): Promise<CallResult> => chat({ lane: "files", ...o });
/** `chatJSON` for a file's model calls (see filesChat). */
export const filesChatJSON: typeof chatJSON = (o) => chatJSON({ lane: "files", ...o });
