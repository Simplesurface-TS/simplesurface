import type { ChatCompletion } from "openai/resources/chat/completions";
import { describe, expect, it, vi } from "vitest";
import { MODELS } from "../../moe-next/models.js";
import { FireworksTogetherProvider } from "../open-model.js";
import { messagesToOpenAI, openaiResponseToCanonical, type OpenAILikeClient } from "../openai.js";
import type { GenerateParams, ProviderContext } from "../types.js";

const params: GenerateParams = {
  model: MODELS["deepseek-v4-pro"].hosts.fireworks.id,
  system: "system",
  messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  tools: [],
  maxTokens: 100,
  cacheSystemAndTools: true,
  sessionAffinity: "run-123",
};

function context(): ProviderContext {
  return {
    orgId: "org-1",
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    resolveApiKey: async (provider) => `${provider}-key`,
  };
}

describe("FireworksTogetherProvider", () => {
  it("fails over to Together when Fireworks is unavailable", async () => {
    const fireworksCreate = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("fireworks down"), { status: 503 }));
    const togetherCreate = vi.fn().mockResolvedValue({
      id: "chat-1",
      object: "chat.completion",
      created: 1,
      model: MODELS["deepseek-v4-pro"].hosts.together.id,
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          logprobs: null,
          message: { role: "assistant", content: "fallback answer", refusal: null },
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40, audio_tokens: 0 },
        completion_tokens_details: {
          reasoning_tokens: 0,
          audio_tokens: 0,
          accepted_prediction_tokens: 0,
          rejected_prediction_tokens: 0,
        },
      },
    } satisfies ChatCompletion);

    const provider = new FireworksTogetherProvider({
      model: "deepseek-v4-pro",
      fireworksClientFactory: () =>
        ({ chat: { completions: { create: fireworksCreate } } }) as unknown as OpenAILikeClient,
      togetherClientFactory: () =>
        ({ chat: { completions: { create: togetherCreate } } }) as unknown as OpenAILikeClient,
    });

    const result = await provider.generate(params, context());

    expect(fireworksCreate).toHaveBeenCalledOnce();
    expect(togetherCreate).toHaveBeenCalledOnce();
    expect(togetherCreate.mock.calls[0]?.[0]).toMatchObject({
      model: MODELS["deepseek-v4-pro"].hosts.together.id,
    });
    expect(result.provider).toBe("together");
    expect(result.content).toEqual([{ type: "text", text: "fallback answer" }]);
  });

  it("round-trips provider reasoning without exposing it as answer text", () => {
    const response = openaiResponseToCanonical(
      {
        id: "chat-2",
        object: "chat.completion",
        created: 1,
        model: MODELS["deepseek-v4-pro"].hosts.fireworks.id,
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            logprobs: null,
            message: {
              role: "assistant",
              content: null,
              refusal: null,
              tool_calls: [
                {
                  id: "call-1",
                  type: "function",
                  function: { name: "web_search", arguments: '{"query":"market"}' },
                },
              ],
              reasoning_content: "hidden chain",
            } as never,
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
      MODELS["deepseek-v4-pro"].hosts.fireworks.id,
      "fireworks"
    );

    expect(response.content[0]).toEqual({ type: "reasoning", text: "hidden chain" });
    const wire = messagesToOpenAI("system", [{ role: "assistant", content: response.content }]);
    expect(wire[1]).toMatchObject({ role: "assistant", reasoning_content: "hidden chain" });
  });
});
