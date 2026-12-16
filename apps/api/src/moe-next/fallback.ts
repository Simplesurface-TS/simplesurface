/**
 * When the $$ models do not answer (Joshua, 19 Oct: decision 3): the $$ research model is OpenAI's, and when OpenAI fails
 * the turn runs again on the $ models with one plain line, rather than ending in an error. The chat's tier is not
 * changed: the next message tries $$ again.
 */
import { HostError } from "./llm.js";
import { MODELS, modelFor, type ModelKey, type Tier } from "./models.js";
import { defineText } from "../moe-content/store.js";

/** The one line the analyst reads. */
export const FALLBACK_LINE = "The $$ models aren't answering right now, so this one runs on $.";
/** The line as the content store has it (copy:fallback.LINE); the orchestrator reads it once, when it falls back. */
export const fallbackLine = defineText("copy:fallback.LINE", FALLBACK_LINE);

/**
 * The tier and model to run on instead, or null when the failure is not OpenAI not answering, the turn was stopped, or it
 * already filed or offered something (running it again would do that twice).
 */
export function openAiFallback(o: {
  err: unknown;
  tier: Tier;
  model: ModelKey;
  aborted: boolean;
  started: boolean;
}): { tier: Tier; model: ModelKey } | null {
  if (o.aborted || o.started) return null;
  if (!(o.err instanceof HostError)) return null;
  if (o.tier === "casual" || MODELS[o.model].lab !== "openai") return null;
  const model = modelFor("casual", "research");
  return MODELS[model].lab === "openai" ? null : { tier: "casual", model };
}
