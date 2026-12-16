/**
 * Provider gateway guardrails — Moe Studio v1 Phase B5.
 *
 * Pure, no-I/O middleware that rewrites outbound request bodies headed
 * to inference providers so they satisfy the v1.1 compliance posture
 * before they leave our process. Today's only enforcement is the
 * Fireworks Response API `store=false` flag (spec §7 v1.1-Q8): we do
 * NOT want Fireworks to retain prompt + response content for training.
 *
 * Design notes:
 *   - The function is pure. It returns a NEW object so callers can keep
 *     the original body unmodified (this matters when the same body is
 *     reused across retries / fallback paths).
 *   - It is idempotent: applying it twice yields the same result as
 *     applying it once. Callers can compose it without tracking state.
 *   - The provider switch is intentionally narrow — every other
 *     provider passes through unchanged. Adding a new guardrail (e.g.
 *     OpenAI `metadata.user_id` injection, an Anthropic header rewrite)
 *     is a one-case-in-the-switch change with a colocated unit test.
 *
 * Where this lives in the call graph:
 *
 *     run executor (Phase D)
 *       └─ buildFireworksRequestBody(...)
 *         └─ applyProviderGuardrails("fireworks", body)
 *           └─ POST https://api.fireworks.ai/inference/v1/responses
 *
 * The guardrail is the LAST thing that touches the body before it is
 * serialized onto the wire. Anything that needs to be enforced ("must
 * be present", "must be a particular value") belongs here, not inside
 * the body builder, so a missed call site can never silently leak.
 */

export type ProviderName = "anthropic" | "openai" | "gemini" | "groq" | "fireworks" | "perplexity";

/**
 * Returns a new request body with provider-specific guardrails applied.
 *
 * Behavior matrix:
 *   - fireworks → forces `store: false` (compliance: do not retain
 *     prompts/completions on the provider). Idempotent regardless of
 *     whether the caller already set `store`, or set it to `true`.
 *   - everything else → unchanged (returns a shallow clone for
 *     defensive immutability).
 *
 * The shape is `Record<string, unknown>` because each provider's body
 * is its own type. Callers cast at the boundary.
 */
export function applyProviderGuardrails(
  provider: string,
  requestBody: Record<string, unknown>
): Record<string, unknown> {
  if (provider === "fireworks") {
    // Object spread first, then override `store` so a caller-supplied
    // `store: true` is always replaced. Idempotent: applying twice is
    // the same as applying once.
    return { ...requestBody, store: false };
  }
  // Defensive clone so the caller can mutate the returned object
  // without accidentally aliasing into the original body.
  return { ...requestBody };
}
