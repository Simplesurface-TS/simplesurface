/**
 * Sprint 27.2.2 — pure `summarizeBlock` function.
 *
 * Given a canvas block, produce a `BlockSummary` (text + metadata) by
 * extracting the block's textual surface, hashing it, and asking Haiku
 * 4.5 for a meaning-preserving condensed prose summary. The function is
 * pure / telemetry-friendly: it never throws on an API failure, it
 * returns a discriminated `SummarizeBlockResult` that the wiring layer
 * (Sprint 27.2.3) can react to.
 *
 * Per Sprint 27.2 design doc (`docs/SPRINT_27_2_DESIGN.md`):
 *   - §2 Model: Haiku 4.5, hardcoded — summarization is internal infra.
 *   - §3.4 Caching: BlockSummary shape (text, model, promptVersion,
 *     sourceHash, computedAt). `sourceHash` lets the wiring layer skip
 *     re-summarizing when the source text is unchanged.
 *   - §3.7 Cost guardrails: skip-if-too-small (handled here on the
 *     extracted text); workspace daily budget + rate limits live in
 *     the wiring layer (27.2.3), NOT here.
 *   - §3.9 Failure modes: silent fallback. We return `kind: "failed"`
 *     with telemetry-friendly `reason` + `error` strings; the caller
 *     logs and falls back to truncation.
 *   - §11 Sequencing: 27.2.2 is pure-function only. No wiring, no
 *     canvas-update path, no /summarize-if-missing endpoint here.
 *
 * The function takes an injectable Anthropic client so unit tests can
 * mock the SDK without touching the network.
 */

import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";

// NOTE: `BlockSummary` is added to `packages/shared/src/types/canvas.ts`
// by the parallel agent on Sprint 27.2.1. If the import fails to resolve
// at typecheck time, the consolidator will see a flagged followup
// alongside this file. The structural shape we depend on is stable per
// the design doc §3.4:
//
//   interface BlockSummary {
//     text: string;
//     model: string;
//     promptVersion: string;
//     sourceHash: string;
//     computedAt: string;
//   }
import type { BlockSummary, CanvasBlock } from "@simplesurface/shared";

/**
 * Bumped whenever the summarization prompt template changes. Together
 * with `SUMMARIZE_MODEL`, gates cache freshness on read (Sprint 27.2.4).
 */
export const SUMMARIZE_PROMPT_VERSION = "1.0.0";

/**
 * Anthropic model id. Hardcoded per design §2.2 — summarization is
 * internal infra; analyst-facing model overrides do not flow here.
 */
export const SUMMARIZE_MODEL = "claude-haiku-4-5";

/**
 * Below this extracted-text length there is no point summarizing —
 * existing truncation already preserves enough meaning. Matches the
 * Sprint 27.1 `TEXT_PREFILL_CHAR_LIMIT`.
 */
export const SKIP_THRESHOLD_CHARS = 1200;

/**
 * Target character cap for the produced summary. Drives `max_tokens`
 * on the SDK call (~4 chars/token + headroom = 250 tokens).
 */
export const MAX_SUMMARY_CHARS = 500;

/**
 * Approx 4 chars per token for English prose; +20% headroom for the
 * model overshooting the target. Keeps the SDK call from truncating
 * mid-sentence on a model that lands near the cap.
 */
const SUMMARIZE_MAX_TOKENS = Math.ceil((MAX_SUMMARY_CHARS / 4) * 1.2);

/**
 * Length of the SHA-256 hex prefix retained as the `sourceHash`. 16
 * hex chars = 64 bits, more than enough for staleness comparison
 * (we are not defending against adversarial collisions).
 */
const SOURCE_HASH_HEX_LEN = 16;

/**
 * System prompt — locked at v1.0.0 of `SUMMARIZE_PROMPT_VERSION`. Any
 * edit here that changes the produced summary shape MUST bump the
 * version constant so cached summaries invalidate on next read.
 */
const SUMMARIZE_SYSTEM_PROMPT = [
  "You compress block content into one paragraph that preserves meaning.",
  "Aim for 500 characters or fewer.",
  "Do not editorialize, do not speculate, do not add framing like 'This block contains...' — just state the substance.",
  "Preserve specific names, numbers, and dates verbatim.",
  "Output the summary text only, with no preamble or trailing commentary.",
].join(" ");

export interface SummarizeBlockOptions {
  /** Injectable Anthropic client. Tests pass a fake; production omits and we construct one with the env API key. */
  client?: Anthropic;
  /** Override the prompt version stamp (test pre-version-bump scenarios). */
  promptVersion?: string;
  /** Override the model id (covers the §3 contingency where Haiku is unavailable). */
  model?: string;
}

/**
 * Real provider token usage from the summarize call — surfaced so the wiring
 * layer can meter the spend against the workspace owner's credit account
 * (CEO-questions 2026-07-09: summarize LLM spend was previously unmetered).
 * Field names mirror the LLM-provider contract so `computeCostUsd` consumes
 * it directly.
 */
export interface SummarizeUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
}

/**
 * Discriminated union — the wiring layer (27.2.3) branches on `kind`
 * to decide persist-vs-fallback-vs-skip and to emit OTEL spans.
 */
export type SummarizeBlockResult =
  | { kind: "summary"; summary: BlockSummary; usage: SummarizeUsage }
  | { kind: "skipped"; reason: "too_small" | "no_text_content" | "unsupported_block_type" }
  | { kind: "failed"; reason: "api_error" | "empty_response"; error: string };

/**
 * Project a `CanvasBlock` to the text surface that summarization
 * operates on. Returns `null` for block types that don't carry summarizable
 * text (image, group, file, researchPrompt, skillRefusal). Per design
 * §2.1 the in-scope variants for summarization are text, table, and
 * note.
 */
function projectBlockToText(block: CanvasBlock): { text: string; supported: boolean } {
  const data = block.data;
  switch (data.type) {
    case "text":
      // The text block carries the raw content; caption is excluded
      // from the summarization input per design §3.4 (caption isn't
      // summary-driving).
      return { text: data.content ?? "", supported: true };

    case "note":
      return { text: data.content ?? "", supported: true };

    case "table": {
      // Flatten to CSV-like prose. We include header row + each data
      // row joined with " | " between cells, "\n" between rows. The
      // aiProvenance title is prepended when present so the summarizer
      // can anchor on the skill-run intent (mirrors `buildNodeContext`
      // serialization conventions in canvas.ts).
      const headerLine = data.columns.map((c) => c.name).join(", ");
      const rowLines = data.rows.map((r) =>
        data.columns.map((c) => r.cells[c.id] ?? "").join(", ")
      );
      const body = [headerLine, ...rowLines].join("\n");
      const text = data.aiProvenance
        ? `${data.aiProvenance.title} (${data.aiProvenance.skillName})\n${body}`
        : body;
      return { text, supported: true };
    }

    default:
      // file, group, researchPrompt, skillRefusal, image — out of scope
      // for summarization in 27.2 (see design §2.1).
      return { text: "", supported: false };
  }
}

/**
 * Stable hash of the extracted text, used as the cache key for
 * staleness comparison in 27.2.4. SHA-256, hex-encoded, truncated to
 * 16 chars (64 bits) — enough for bucketing, not crypto.
 */
function computeSourceHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, SOURCE_HASH_HEX_LEN);
}

/**
 * Extract the summary text from an Anthropic Message response. Returns
 * `""` if no `text` block is present.
 */
function extractTextFromResponse(response: Anthropic.Message): string {
  const parts: string[] = [];
  for (const block of response.content) {
    if (block.type === "text") {
      parts.push(block.text);
    }
  }
  return parts.join("").trim();
}

/**
 * Pure function — no side effects beyond the Anthropic API call. Safe
 * to call in tests with a mocked client; safe to call in production
 * without holding any global state.
 */
export async function summarizeBlock(
  block: CanvasBlock,
  options: SummarizeBlockOptions = {}
): Promise<SummarizeBlockResult> {
  const projection = projectBlockToText(block);

  if (!projection.supported) {
    return { kind: "skipped", reason: "unsupported_block_type" };
  }

  const sourceText = projection.text;

  if (sourceText.trim().length === 0) {
    return { kind: "skipped", reason: "no_text_content" };
  }

  if (sourceText.length < SKIP_THRESHOLD_CHARS) {
    return { kind: "skipped", reason: "too_small" };
  }

  const sourceHash = computeSourceHash(sourceText);
  const model = options.model ?? SUMMARIZE_MODEL;
  const promptVersion = options.promptVersion ?? SUMMARIZE_PROMPT_VERSION;
  // Lazy-construct the SDK client. In production the wiring layer will
  // pass one in; if it doesn't, fall through to the env-API-key
  // constructor (safe — `Anthropic({})` reads `ANTHROPIC_API_KEY`).
  const client = options.client ?? new Anthropic();

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model,
      max_tokens: SUMMARIZE_MAX_TOKENS,
      // Temperature 0 → deterministic re-runs against the same input
      // produce the same summary, so the `sourceHash` bucket stays
      // cache-stable under retry. Per design §3.4.
      temperature: 0,
      system: SUMMARIZE_SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: sourceText,
        },
      ],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "failed", reason: "api_error", error: message };
  }

  const summaryText = extractTextFromResponse(response);
  if (!summaryText) {
    return {
      kind: "failed",
      reason: "empty_response",
      error: "model returned empty content",
    };
  }

  const summary: BlockSummary = {
    text: summaryText,
    model,
    promptVersion,
    sourceHash,
    computedAt: new Date().toISOString(),
  };

  // Real usage for downstream metering. Anthropic's snake_case → the
  // provider-contract camelCase `computeCostUsd` expects. Haiku has no
  // separate cache-write charge, but map the fields defensively anyway.
  //
  // `inputTokens` folds in cache reads for the same reason as
  // `anthropicResponseToCanonical`: Anthropic's three usage counts are
  // disjoint, `computeCostUsd` expects cached to be a subset it subtracts
  // out. This path sends no `cache_control`, so the added term is 0 today
  // — it is here so the mapping stays correct if caching is ever enabled
  // for summarization, rather than turning into a silent under-count.
  const usage: SummarizeUsage = {
    inputTokens: (response.usage.input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0),
    outputTokens: response.usage.output_tokens ?? 0,
    cachedInputTokens: response.usage.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
  };

  return { kind: "summary", summary, usage };
}
