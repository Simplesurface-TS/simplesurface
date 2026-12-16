/**
 * BYOK resolver interface + env-var implementation.
 *
 * Hybrid BYOK model (locked Round 3): platform defaults from env
 * vars, per-org overrides from the DB. Sprint 4 ships only the env
 * half — the DB-backed resolver with KMS envelope encryption is a
 * Sprint 4.5 deliverable. Keeping the interface narrow (async
 * `(provider, orgId) => key`) means both resolvers plug into the
 * same ProviderContext slot.
 *
 * A resolver MUST throw `ApiKeyNotConfigured` when no key is
 * available. Providers see that, the failover client passes it
 * through (it's a deploy/config error, not an outage), and the
 * orchestrator surfaces it as a run-level failure.
 */

import { ApiKeyNotConfigured } from "./errors.js";
import type { ProviderName, ResolveApiKey } from "./types.js";

/**
 * Env-var names for each provider's platform key. Centralised
 * here so the failover wiring and the resolver stay in sync.
 */
const ENV_VARS: Record<ProviderName, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  fireworks: "FIREWORKS_API_KEY",
  together: "TOGETHER_API_KEY",
};

/**
 * True when the platform key env var for `provider` is set and non-empty —
 * the same source of truth `envKeyResolver` consults, exposed as a cheap
 * synchronous check. Used by the admin model registry + the `/api/models`
 * selector so a model is only ever exposed when its key is actually present
 * (otherwise users would see a dropdown entry that fails at run time).
 */
export function providerKeyConfigured(provider: ProviderName): boolean {
  const value = process.env[ENV_VARS[provider]];
  return Boolean(value && value.trim());
}

/**
 * Simplest possible BYOK resolver — reads the platform key from
 * process.env. `orgId` is accepted for interface compatibility
 * with the forthcoming DB-backed resolver but is not consulted
 * (every org gets the same platform key in Sprint 4).
 */
export const envKeyResolver: ResolveApiKey = async (provider, orgId) => {
  const envVar = ENV_VARS[provider];
  const value = process.env[envVar];
  if (!value || !value.trim()) {
    throw new ApiKeyNotConfigured(
      provider,
      orgId,
      `set the ${envVar} environment variable on the API service`
    );
  }
  return value;
};

/**
 * Factory that composes a resolver from a plain `provider → key`
 * map. Useful in tests to pin fixed keys without mutating
 * process.env, and as the shape the future DB resolver will return
 * after a lookup hit.
 */
export function staticKeyResolver(keys: Partial<Record<ProviderName, string>>): ResolveApiKey {
  return async (provider, orgId) => {
    const value = keys[provider];
    if (!value) {
      throw new ApiKeyNotConfigured(
        provider,
        orgId,
        `no key provided to staticKeyResolver for "${provider}"`
      );
    }
    return value;
  };
}
