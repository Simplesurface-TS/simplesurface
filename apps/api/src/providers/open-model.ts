import OpenAI from "openai";
import { MODELS, type ModelInfo, type ModelKey } from "../moe-next/models.js";
import { createFailoverClient } from "./failover-client.js";
import { OpenAIProvider, type OpenAILikeClient, type OpenAIProviderOptions } from "./openai.js";
import type { GenerateParams, GenerateResponse, LlmProvider, ProviderContext } from "./types.js";

const BASE_URL = {
  fireworks: "https://api.fireworks.ai/inference/v1",
  together: "https://api.together.xyz/v1",
} as const;

type ClientFactory = NonNullable<OpenAIProviderOptions["clientFactory"]>;

export interface FireworksTogetherProviderOptions {
  model: ModelKey;
  fireworksClientFactory?: ClientFactory;
  togetherClientFactory?: ClientFactory;
}

function hostedClient(host: keyof typeof BASE_URL): ClientFactory {
  return (apiKey, sessionAffinity): OpenAILikeClient =>
    new OpenAI({
      apiKey,
      baseURL: BASE_URL[host],
      defaultHeaders: sessionAffinity ? { "x-session-affinity": sessionAffinity } : undefined,
    });
}

/**
 * Moe's open-model chat adapter. Both hosts reuse the canonical OpenAI
 * translator; the existing failover wrapper switches to Together only for a
 * genuine Fireworks outage or an exhausted rate limit.
 */
export class FireworksTogetherProvider implements LlmProvider {
  readonly name = "fireworks" as const;
  private readonly primary: OpenAIProvider;
  private readonly fallback: OpenAIProvider;

  constructor(opts: FireworksTogetherProviderOptions) {
    const model = MODELS[opts.model] as ModelInfo;
    const fireworks = model.hosts.fireworks;
    const together = model.hosts.together;
    if (!fireworks || !together) {
      throw new Error(`${model.label} must be hosted by both Fireworks and Together`);
    }
    this.primary = new OpenAIProvider({
      providerName: "fireworks",
      model: fireworks.id,
      acceptsModel: (candidate) => candidate === fireworks.id,
      clientFactory: opts.fireworksClientFactory ?? hostedClient("fireworks"),
      rateLimitIsOutage: true,
    });
    this.fallback = new OpenAIProvider({
      providerName: "together",
      model: together.id,
      acceptsModel: (candidate) => candidate === together.id,
      clientFactory: opts.togetherClientFactory ?? hostedClient("together"),
    });
  }

  generate(params: GenerateParams, context: ProviderContext): Promise<GenerateResponse> {
    return this.client(context).generate(params, context);
  }

  generateStream(
    params: GenerateParams,
    context: ProviderContext,
    onDelta: (text: string) => void | Promise<void>
  ): Promise<GenerateResponse> {
    return this.client(context).generateStream!(params, context, onDelta);
  }

  private client(context: ProviderContext): LlmProvider {
    return createFailoverClient({
      primary: this.primary,
      fallback: this.fallback,
      logger: context.logger,
    });
  }
}
