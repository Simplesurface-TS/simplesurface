import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envKeyResolver, providerKeyConfigured, staticKeyResolver } from "../byok-resolver.js";
import { ApiKeyNotConfigured } from "../errors.js";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe("envKeyResolver", () => {
  it("returns the Anthropic key from ANTHROPIC_API_KEY", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    const key = await envKeyResolver("anthropic", "org-alpha");
    expect(key).toBe("sk-ant-test");
  });

  it("returns the OpenAI key from OPENAI_API_KEY", async () => {
    process.env.OPENAI_API_KEY = "sk-openai-test";
    const key = await envKeyResolver("openai", "org-alpha");
    expect(key).toBe("sk-openai-test");
  });

  it("throws ApiKeyNotConfigured for a missing Anthropic key", async () => {
    await expect(envKeyResolver("anthropic", "org-alpha")).rejects.toBeInstanceOf(
      ApiKeyNotConfigured
    );
  });

  it("throws ApiKeyNotConfigured for a missing OpenAI key", async () => {
    await expect(envKeyResolver("openai", "org-alpha")).rejects.toBeInstanceOf(ApiKeyNotConfigured);
  });

  it("error message names the env var so operators know what to set", async () => {
    try {
      await envKeyResolver("anthropic", "org-alpha");
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiKeyNotConfigured);
      expect((err as Error).message).toContain("ANTHROPIC_API_KEY");
    }
  });

  it("treats whitespace-only keys as unset", async () => {
    process.env.ANTHROPIC_API_KEY = "   ";
    await expect(envKeyResolver("anthropic", "org-alpha")).rejects.toBeInstanceOf(
      ApiKeyNotConfigured
    );
  });

  it("carries the provider + orgId on the thrown error for structured logging", async () => {
    try {
      await envKeyResolver("openai", "org-beta");
      throw new Error("expected throw");
    } catch (err) {
      const e = err as ApiKeyNotConfigured;
      expect(e.provider).toBe("openai");
      expect(e.orgId).toBe("org-beta");
    }
  });
});

describe("providerKeyConfigured", () => {
  it("is true when the provider's env key is set and non-empty", () => {
    process.env.OPENAI_API_KEY = "sk-openai-test";
    expect(providerKeyConfigured("openai")).toBe(true);
  });

  it("is false when the env key is unset", () => {
    expect(providerKeyConfigured("anthropic")).toBe(false);
  });

  it("treats a whitespace-only key as unset (matches envKeyResolver)", () => {
    process.env.ANTHROPIC_API_KEY = "   ";
    expect(providerKeyConfigured("anthropic")).toBe(false);
  });
});

describe("staticKeyResolver", () => {
  it("returns configured keys", async () => {
    const resolve = staticKeyResolver({ anthropic: "k-a", openai: "k-o" });
    expect(await resolve("anthropic", "org-x")).toBe("k-a");
    expect(await resolve("openai", "org-x")).toBe("k-o");
  });

  it("throws ApiKeyNotConfigured for a provider not in the map", async () => {
    const resolve = staticKeyResolver({ anthropic: "only-a" });
    await expect(resolve("openai", "org-x")).rejects.toBeInstanceOf(ApiKeyNotConfigured);
  });
});
