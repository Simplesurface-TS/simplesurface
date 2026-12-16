/**
 * The model call's sampling temperature as the wire sends it (turn.llm, content/quickwins): one call per model whose
 * request carries a temperature (the chat-completions hosts; the OpenAI models send none), with no temperature asked,
 * and one call that asks for its own. Taken on the code before the read moved to the store.
 */
import { chat } from "../../../moe-next/llm.js";
import { json } from "./harness.js";
import { onWire, reply } from "./research-wire.js";

const MODELS_SENT = [
  "kimi-k3",
  "deepseek-v4-pro",
  "minimax-m3",
  "glm-5.3",
  "glm-5.3-flash",
  "deepseek-v4-flash",
  "image-reader",
  "voice-groq",
] as const;

async function sent(model: (typeof MODELS_SENT)[number], temperature?: number) {
  const r = await onWire(
    () => reply("ok"),
    async () => {
      // The wire sets only the Exa and Together keys; the Groq-only voice models need theirs, and DeepSeek V4 Flash
      // (OpenRouter only since 12 Nov) its.
      process.env.GROQ_API_KEY = "test-groq";
      process.env.OPENROUTER_API_KEY = "test-openrouter";
      return chat({
        model,
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 10,
        ...(temperature === undefined ? {} : { temperature }),
      });
    }
  );
  const req = r.requests[0];
  return req
    ? { host: new URL(req.url).host, temperature: req.body.temperature ?? null }
    : { error: (r.out as { error?: string }).error ?? "no request" };
}

export async function composeLlm(): Promise<Record<string, string>> {
  const out: Record<string, unknown> = {};
  for (const m of MODELS_SENT) out[m] = await sent(m);
  out["glm-5.3 asked 0.25"] = await sent("glm-5.3", 0.25);
  return { "llm-temperature.txt": json(out) };
}
