/**
 * Server-side context-budget guard + per-read truncation (Inc 8.6b).
 *
 * Before this, NOTHING bounded the input size of a provider call. A long
 * `read_document` (full DOCX→HTML), a large `read_block`, a dense
 * `read_pdf`, or several moderate reads accumulating across agentic
 * rounds could push the transcript past the model's context window.
 * Anthropic answers that with a 400 `invalid_request_error` ("prompt is
 * too long") — which is NOT an outage, so it bypasses failover and lands
 * as an opaque `run:errored` mid-turn instead of a graceful "that's too
 * large, narrow the range" steer.
 *
 * Two complementary, fail-soft mechanisms, both pure (unit-testable
 * without Fastify) and neither touching the provider interface:
 *
 *   (a) `trimMessagesToBudget` — a backstop run just before each
 *       provider call. When the estimated input exceeds the budget it
 *       shortens the OLDEST `tool_result` block CONTENTS in place: the
 *       most recent reads are what the current round needs, so the
 *       freshest results are preserved (a deliberate ANSWER-QUALITY
 *       choice). It NEVER removes a block, so every `tool_use` keeps its
 *       matching `tool_result` (orphaning one is a *different* 400), and
 *       it never touches the system/tools prefix.
 *
 *       Caveat (cost, not correctness): with `cacheLastAssistantMessage`
 *       on, Anthropic's cached prefix on rounds 2+ includes the PRIOR
 *       rounds' tool_results too. Editing the oldest one invalidates the
 *       cache from that point and incurs a fresh cache-write (1.25×) when
 *       the guard fires. That is accepted: the guard fires only on
 *       unusually long runs, and we prioritise keeping the freshest read
 *       intact over preserving the cache on that one pathological turn.
 *
 *   (b) `capForClaude` — the read tools cap their result content to a
 *       generous per-read budget with a visible marker, so a single
 *       large read can't blow the window and the model is told to ask
 *       for a narrower range. This reduces the common trigger; (a) is
 *       the guarantee for the compounding case.
 *
 * Token counts use the codebase's chars/4 heuristic (approximate by
 * design — the budget carries headroom for the slop and for image
 * tokens, which chars/4 over base64 would wildly mis-count, so images
 * use a flat per-image allowance instead).
 */

import type { ProviderContentBlock, ProviderMessage } from "../providers/types.js";

/** ~4 chars per token — the same heuristic used elsewhere in the app. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Flat token allowance per image block. Anthropic bills images by
 * dimensions (~(w*h)/750 tokens, capped ~1600 for a large image); we
 * don't have the decoded dimensions here, so a conservative flat
 * allowance keeps the estimate from under-counting image-heavy turns
 * (and we must NOT chars/4 the base64, which would wildly over-count).
 */
export const IMAGE_TOKEN_ALLOWANCE = 1_600;

/**
 * Input-side token budget for one provider call. The guard runs ONCE,
 * before the failover client picks a provider, so it must fit the
 * SMALLEST window in the chain — not the primary's. The primary
 * (Anthropic Sonnet 4.6) has a 1M window, but the OpenAI failover leg
 * (gpt-4o) is only 128k. If we sized to Sonnet, a large transcript would
 * sail past the guard and then 400 on the gpt-4o fallback — the exact
 * opaque error this guard exists to prevent, relocated to the degraded
 * path. So: 128k fallback window − 16k output reserve (orchestrator
 * maxTokens) − ~12k headroom for the chars/4 slop + image under-count
 * ≈ 100k for system + tools + transcript. Conservative on the primary
 * (which could hold far more) but the guard only TRIMS when exceeded,
 * and it trims oldest tool-results first — so the cost on Sonnet is at
 * most shortening stale reads on an unusually long run, in exchange for
 * never 400-ing on either leg.
 */
export const CONTEXT_TOKEN_BUDGET = 100_000;

/**
 * Per-read content cap (chars) for tool results injected into the
 * transcript. ~24k chars ≈ ~6k tokens — generous for a medium doc/block,
 * while still leaving room for several reads + history under the budget.
 */
export const READ_RESULT_CHAR_CAP = 24_000;

/** Appended when a single read's content is truncated. */
export const READ_TRUNCATION_MARKER =
  "\n\n[…truncated to fit the context window — ask to read a narrower section or page range if you need more.]";

/** Replaces an older tool_result's content when the transcript is trimmed to fit. */
export const TRIM_MARKER =
  "[earlier tool result dropped to fit the context window — re-read a narrower range if you still need it.]";

/**
 * Cap a single tool-result string to `maxChars`, appending a visible
 * truncation marker when it overflows. Returns the input unchanged when
 * it already fits. Never throws.
 */
export function capForClaude(text: string, maxChars: number = READ_RESULT_CHAR_CAP): string {
  if (typeof text !== "string" || text.length <= maxChars) return text;
  return text.slice(0, maxChars) + READ_TRUNCATION_MARKER;
}

function blockTokens(block: ProviderContentBlock): number {
  switch (block.type) {
    case "text":
      return estimateTokens(block.text);
    case "tool_use":
      return estimateTokens(block.name) + estimateTokens(JSON.stringify(block.input ?? {}));
    case "tool_result":
      return estimateTokens(block.content ?? "");
    case "image":
      return IMAGE_TOKEN_ALLOWANCE;
    default:
      return 0;
  }
}

function messagesTokens(messages: ProviderMessage[]): number {
  let total = 0;
  for (const m of messages) for (const b of m.content) total += blockTokens(b);
  return total;
}

export interface RequestShape {
  system: string;
  messages: ProviderMessage[];
  /** The tool specs sent with the request (estimated via JSON length). */
  tools?: unknown;
}

/** Total estimated input tokens for a request (system + tools + transcript). */
export function estimateRequestTokens(req: RequestShape): number {
  return (
    estimateTokens(req.system ?? "") +
    estimateTokens(req.tools ? JSON.stringify(req.tools) : "") +
    messagesTokens(req.messages)
  );
}

export interface TrimResult {
  messages: ProviderMessage[];
  /** True when at least one tool_result was shortened. */
  trimmed: boolean;
  /** Estimated input tokens AFTER trimming. */
  estimatedTokens: number;
  /** True when still over budget after trimming all tool_results (pathological). */
  stillOverBudget: boolean;
}

/**
 * Shrink the transcript to fit `budget` by truncating the OLDEST
 * tool_result contents in place. Pure: returns a new array; the caller's
 * messages/blocks are not mutated. Pairing is structurally preserved
 * (blocks are never removed), the system/tools prefix is never touched
 * (cache-safe), and text / tool_use blocks (the actual conversation) are
 * left intact — only tool-result dumps are trimmed.
 */
export function trimMessagesToBudget(
  req: RequestShape,
  budget: number = CONTEXT_TOKEN_BUDGET
): TrimResult {
  const fixed =
    estimateTokens(req.system ?? "") + estimateTokens(req.tools ? JSON.stringify(req.tools) : "");
  let total = fixed + messagesTokens(req.messages);
  if (total <= budget) {
    return {
      messages: req.messages,
      trimmed: false,
      estimatedTokens: total,
      stillOverBudget: false,
    };
  }

  // Shallow-clone each message's content array so we can replace blocks
  // without mutating the caller's structures.
  const out: ProviderMessage[] = req.messages.map((m) => ({ ...m, content: m.content.slice() }));
  const trimMarkerTokens = estimateTokens(TRIM_MARKER);
  let trimmed = false;

  outer: for (const msg of out) {
    for (let i = 0; i < msg.content.length; i++) {
      if (total <= budget) break outer;
      const block = msg.content[i]!;
      if (block.type === "tool_result" && block.content && block.content !== TRIM_MARKER) {
        const saved = estimateTokens(block.content) - trimMarkerTokens;
        if (saved <= 0) continue;
        msg.content[i] = { ...block, content: TRIM_MARKER };
        total -= saved;
        trimmed = true;
      }
    }
  }

  return { messages: out, trimmed, estimatedTokens: total, stillOverBudget: total > budget };
}
