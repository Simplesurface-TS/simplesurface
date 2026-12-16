import { describe, expect, it } from "vitest";
import {
  PREMIUM_MODEL_IDS,
  canUseModel,
  getPlanCapabilities,
  isPremiumModel,
} from "../plan-capabilities.js";

describe("getPlanCapabilities — premium-model tier by plan", () => {
  it("paid plans (individual, pro, promax, org) get premium models", () => {
    expect(getPlanCapabilities("individual").premiumModels).toBe(true);
    expect(getPlanCapabilities("pro").premiumModels).toBe(true);
    expect(getPlanCapabilities("promax").premiumModels).toBe(true);
    expect(getPlanCapabilities("org").premiumModels).toBe(true);
  });

  it("pay as you go (every new account since #68) gets premium models: the balance is the throttle", () => {
    expect(getPlanCapabilities("payg").premiumModels).toBe(true);
    expect(canUseModel("payg", "claude-opus-4-1")).toBe(true);
  });

  it("trial + free are standard-tier only", () => {
    expect(getPlanCapabilities("trial").premiumModels).toBe(false);
    expect(getPlanCapabilities("free").premiumModels).toBe(false);
  });
});

describe("isPremiumModel", () => {
  it("recognizes the premium ids", () => {
    expect(isPremiumModel("claude-opus-4-1")).toBe(true);
    expect(isPremiumModel("gemini-2.5-pro")).toBe(true);
    expect(isPremiumModel("perplexity-sonar-pro")).toBe(true);
  });

  it("standard-tier ids are not premium", () => {
    expect(isPremiumModel("claude-sonnet-4-6")).toBe(false);
    expect(isPremiumModel("claude-haiku-4-5")).toBe(false);
    expect(isPremiumModel("gpt-4o")).toBe(false);
  });
});

describe("canUseModel — the pure wall", () => {
  it("any plan may use standard-tier models", () => {
    expect(canUseModel("trial", "claude-sonnet-4-6")).toBe(true);
    expect(canUseModel("trial", "claude-haiku-4-5")).toBe(true);
    expect(canUseModel("free", "gpt-4o")).toBe(true);
  });

  it("trial may NOT use premium models", () => {
    expect(canUseModel("trial", "claude-opus-4-1")).toBe(false);
    expect(canUseModel("free", "gemini-2.5-pro")).toBe(false);
  });

  it("paid plans may use premium models", () => {
    expect(canUseModel("individual", "claude-opus-4-1")).toBe(true);
    expect(canUseModel("pro", "gemini-2.5-pro")).toBe(true);
    expect(canUseModel("promax", "claude-opus-4-1")).toBe(true);
    expect(canUseModel("org", "perplexity-sonar-pro")).toBe(true);
  });

  it("opus-4-1 — the only premium id selectable on the billed override path — is gated", () => {
    expect(PREMIUM_MODEL_IDS.has("claude-opus-4-1")).toBe(true);
    expect(canUseModel("trial", "claude-opus-4-1")).toBe(false);
    expect(canUseModel("individual", "claude-opus-4-1")).toBe(true);
  });
});
