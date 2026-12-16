/**
 * Model capability helpers — the vision-capability whitelist + the platform
 * chat default, relocated here from the (now-deleted) skill runtime
 * `_runtime/model-resolver.ts` when the skills system was removed (PR-DEL).
 *
 * These two concerns survive the skills deletion because the Moe chat
 * orchestrator still needs them: the vision whitelist gates image attachments
 * to a vision-capable model, and the chat default is the model id the
 * control-plane seeds / falls back to when no per-conversation model is pinned.
 */

/**
 * The platform's default chat model id (formerly `DEFAULT_SKILL_MODEL_ID`).
 * Repurposed as the chat default per PR-5: `moe_models.is_default` is
 * seeded from this on boot (see ensure-moe-control-plane.ts). The LIVE
 * default an admin sees/edits is `moe_models.is_default` (via
 * `PATCH /admin/moe/models/:id`), not this constant — this only decides
 * which model is default on a fresh install / newly-seeded row. Bumping
 * this requires a deliberate model-migration plan.
 */
export const DEFAULT_CHAT_MODEL_ID = "fireworks-deepseek-v4-pro";

/**
 * Vision-capable model whitelist — the model ids that accept Anthropic-shape
 * `image` content blocks inside a user message. The orchestrator gates image
 * attachments on this: a Moe run with attachments must land on a vision model,
 * never silently drop the imagery.
 *
 * All three shipped Anthropic models are vision-capable today. A future
 * non-vision pin would need to be omitted here so the orchestrator's 422
 * fallback engages for it.
 */
export const MULTIMODAL_CAPABLE_MODEL_IDS: ReadonlySet<string> = new Set([
  "claude-sonnet-5",
  "claude-sonnet-4-6",
  "claude-opus-4-1",
  "claude-haiku-4-5",
]);

/** Pure helper — does this model id accept image content blocks? */
export function isMultimodalCapable(modelId: string): boolean {
  return MULTIMODAL_CAPABLE_MODEL_IDS.has(modelId);
}
