import { afterEach, describe, expect, it } from "vitest";
import {
  LEGACY_RAZORPAY_PLAN_TIERS,
  PAID_TIERS,
  TIER_REGISTRY,
  isPaidTier,
  resolveTierForRazorpayPlanId,
} from "../tier-registry.js";

const PLAN_ENV_KEYS = [
  "RAZORPAY_PLAN_ID_INDIVIDUAL",
  "RAZORPAY_PLAN_ID_PRO",
  "RAZORPAY_PLAN_ID_PROMAX",
  "RAZORPAY_PLAN_ID_INDIVIDUAL_INR",
  "RAZORPAY_PLAN_ID_PRO_INR",
  "RAZORPAY_PLAN_ID_PROMAX_INR",
] as const;
const savedEnv = new Map<string, string | undefined>(PLAN_ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of PLAN_ENV_KEYS) {
    const v = savedEnv.get(key);
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  }
});

describe("TIER_REGISTRY — PRICING LOCKED 2026-07-11", () => {
  it("individual: $8, 80 credits/mo, 0-month carry", () => {
    expect(TIER_REGISTRY.individual.priceUsdMinor).toBe(800);
    expect(TIER_REGISTRY.individual.priceInrMinor).toBe(75000);
    expect(TIER_REGISTRY.individual.monthlyCredits).toBe(80);
    expect(TIER_REGISTRY.individual.carryOverMonths).toBe(0);
  });

  it("pro: $20, 220 credits/mo, 2-month carry", () => {
    expect(TIER_REGISTRY.pro.priceUsdMinor).toBe(2000);
    expect(TIER_REGISTRY.pro.priceInrMinor).toBe(180000);
    expect(TIER_REGISTRY.pro.monthlyCredits).toBe(220);
    expect(TIER_REGISTRY.pro.carryOverMonths).toBe(2);
  });

  it("promax: $84, 1050 credits/mo, 2-month carry, carries a fair-use note", () => {
    expect(TIER_REGISTRY.promax.priceUsdMinor).toBe(8400);
    expect(TIER_REGISTRY.promax.priceInrMinor).toBe(810000);
    expect(TIER_REGISTRY.promax.monthlyCredits).toBe(1050);
    expect(TIER_REGISTRY.promax.carryOverMonths).toBe(2);
    expect(TIER_REGISTRY.promax.fairUseNote).toBeTruthy();
  });

  it("individual and pro carry no fair-use note (D1 is Pro Max only)", () => {
    expect(TIER_REGISTRY.individual.fairUseNote).toBeUndefined();
    expect(TIER_REGISTRY.pro.fairUseNote).toBeUndefined();
  });

  it("PAID_TIERS/isPaidTier cover exactly individual/pro/promax", () => {
    expect([...PAID_TIERS]).toEqual(["individual", "pro", "promax"]);
    expect(isPaidTier("individual")).toBe(true);
    expect(isPaidTier("pro")).toBe(true);
    expect(isPaidTier("promax")).toBe(true);
    expect(isPaidTier("trial")).toBe(false);
    expect(isPaidTier("light")).toBe(false); // pre-rename name is gone
  });
});

describe("resolveTierForRazorpayPlanId — retired plans (launch blocker 1)", () => {
  it("maps each of the six legacy plan ids (USD + INR) back to its tier, so a paid cycle is still fulfilled", () => {
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000001")).toBe("individual");
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000002")).toBe("pro");
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000003")).toBe("promax");
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000004")).toBe("individual");
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000005")).toBe("pro");
    expect(resolveTierForRazorpayPlanId("plan_EXAMPLE00000006")).toBe("promax");
    expect(Object.keys(LEGACY_RAZORPAY_PLAN_TIERS)).toHaveLength(6);
  });

  it("no longer reads the retired RAZORPAY_PLAN_ID_* env vars", () => {
    process.env.RAZORPAY_PLAN_ID_PRO = "plan_pro_from_env";
    expect(resolveTierForRazorpayPlanId("plan_pro_from_env")).toBeNull();
  });

  it("returns null for an unmapped, inherited or null plan id (never guesses)", () => {
    expect(resolveTierForRazorpayPlanId("plan_unknown")).toBeNull();
    expect(resolveTierForRazorpayPlanId("toString")).toBeNull();
    expect(resolveTierForRazorpayPlanId(null)).toBeNull();
  });
});
