// Provider keys for the open-model engine. They live in Secret Manager (fireworks-api-key, together-api-key,
// Exa-API-Key — the same keys the deck POC uses) and reach the API as env vars via deploy/cloudbuild.yaml
// --set-secrets, like every other provider key here. Groq runs the chat voice (moe-next/voice.ts; Zero Data Retention
// on): its key is the secret groq-api-key (deploy/cloudbuild.yaml --set-secrets GROQ_API_KEY=groq-api-key), and is read
// from the environment on local. OpenRouter's key is the research loop's secret
// (openrouter-api-key, deploy/RESEARCH-LOOP-DEPLOY-NOTES.md); the API reads it as OPENROUTER_API_KEY. OpenAI's is the
// secret openai-api-key (deploy/cloudbuild.yaml --set-secrets OPENAI_API_KEY=openai-api-key): the serious tier's models
// are called on api.openai.com directly.
export type Provider =
  | "fireworks"
  | "together"
  | "anthropic"
  | "exa"
  | "groq"
  | "openrouter"
  | "openai";

const ENV: Record<Provider, string> = {
  fireworks: "FIREWORKS_API_KEY",
  together: "TOGETHER_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  exa: "EXA_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
};

/** The key, or null when it is not configured (the caller says which one is missing). */
export function providerKey(provider: Provider): string | null {
  return process.env[ENV[provider]]?.trim() || null;
}

export const keyEnvName = (provider: Provider) => ENV[provider];
