import { describe, expect, it } from "vitest";
import {
  CREDIT_COSTS,
  DEFAULT_PLAN,
  PAID_TIERS,
  STARTING_BALANCE_CREDITS,
  TOPUP_PACKS,
  isPaidTier,
  planConfig,
} from "../burn-table.js";
import { DEFAULT_CREDIT_VALUE_USD, estimateCreditsForCost } from "../metered-usage-math.js";

describe("burn-table — USD-native plans (LOCKED 2026-07-03)", () => {
  it("billing honesty: the published price list is empty (no metered per-action surfaces)", () => {
    // Billing is the per-token/tool cost meter settled through the credit
    // ledger; every key here would be a promise to charge that amount.
    expect(Object.keys(CREDIT_COSTS)).toEqual([]);
    expect(CREDIT_COSTS.chat).toBeUndefined();
    expect(CREDIT_COSTS.research).toBeUndefined();
  });

  it("new accounts are pay as you go: $2 (20 credits) once, no trial window, no bundle (#68)", () => {
    expect(DEFAULT_PLAN).toBe("payg");
    expect(STARTING_BALANCE_CREDITS).toBe(20);
    // $2 at the $0.10 credit value — the number the pricing page quotes.
    expect(STARTING_BALANCE_CREDITS * DEFAULT_CREDIT_VALUE_USD).toBeCloseTo(2, 10);
    expect(planConfig("payg")).toEqual({
      initialGrant: STARTING_BALANCE_CREDITS,
      monthlyCredits: 0,
      trialDays: 0,
    });
  });

  it("legacy trial plan (existing rows only): 15-credit grant over 14 days, no monthly bundle", () => {
    const t = planConfig("trial");
    expect(t.initialGrant).toBe(15);
    expect(t.trialDays).toBe(14);
    expect(t.monthlyCredits).toBe(0);
  });

  it("paid tiers: individual 80 / pro 220 / promax 1050 credits per cycle, no trial window (LOCKED 2026-07-11)", () => {
    expect(planConfig("individual")).toEqual({ initialGrant: 0, monthlyCredits: 80, trialDays: 0 });
    expect(planConfig("pro")).toEqual({ initialGrant: 0, monthlyCredits: 220, trialDays: 0 });
    expect(planConfig("promax")).toEqual({ initialGrant: 0, monthlyCredits: 1050, trialDays: 0 });
  });

  it("reward scale: per-credit price improves as you climb (D3, LOCKED 2026-07-11)", () => {
    // $8/80cr = 10.0¢, $20/220cr ≈ 9.09¢, $84/1050cr = 8.0¢ per credit —
    // deliberately NOT flat across tiers (unlike individual's own $8:80
    // ratio, which is exactly the base 10¢ peg). If a tier price/credit
    // count changes, this is the tripwire that the reward scale still
    // slopes the right way.
    const perCreditCents = (priceUsdCents: number, credits: number) => priceUsdCents / credits;
    const individual = perCreditCents(800, planConfig("individual").monthlyCredits);
    const pro = perCreditCents(2000, planConfig("pro").monthlyCredits);
    const promax = perCreditCents(8400, planConfig("promax").monthlyCredits);
    expect(individual).toBeCloseTo(10.0, 5);
    expect(pro).toBeCloseTo(9.0909, 4);
    expect(promax).toBeCloseTo(8.0, 5);
    expect(individual).toBeGreaterThan(pro);
    expect(pro).toBeGreaterThan(promax);
  });

  it("PAID_TIERS/isPaidTier cover exactly individual/pro/promax", () => {
    expect([...PAID_TIERS]).toEqual(["individual", "pro", "promax"]);
    expect(isPaidTier("individual")).toBe(true);
    expect(isPaidTier("promax")).toBe(true);
    expect(isPaidTier("trial")).toBe(false);
    expect(isPaidTier("org")).toBe(false);
    expect(isPaidTier("light")).toBe(false); // pre-rename name is gone (Sprint M5)
  });

  it("reserved plans (org, free) grant nothing", () => {
    expect(planConfig("org")).toEqual({ initialGrant: 0, monthlyCredits: 0, trialDays: 0 });
    expect(planConfig("free")).toEqual({ initialGrant: 0, monthlyCredits: 0, trialDays: 0 });
  });

  it("top-up packs are cut at the flat 10¢/credit value (100 / 250 / 500)", () => {
    expect(TOPUP_PACKS.small.credits).toBe(100); // $10
    expect(TOPUP_PACKS.medium.credits).toBe(250); // $25
    expect(TOPUP_PACKS.large.credits).toBe(500); // $50
  });
});

describe("credit value — $0.10 flat", () => {
  it("DEFAULT_CREDIT_VALUE_USD is exactly a dime", () => {
    expect(DEFAULT_CREDIT_VALUE_USD).toBe(0.1);
  });

  it("estimateCreditsForCost boundary: $0.083 provider cost (+20% margin ≈ $0.0996) → 1 credit", () => {
    const est = estimateCreditsForCost(0.083, {
      marginPct: 20,
      creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
    });
    expect(est.customerCostUsd).toBeCloseTo(0.0996, 6);
    expect(est.credits).toBe(1);
  });

  it("estimateCreditsForCost boundary: $0.084 provider cost (+20% margin ≈ $0.1008) → 2 credits (ceil)", () => {
    const est = estimateCreditsForCost(0.084, {
      marginPct: 20,
      creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
    });
    expect(est.customerCostUsd).toBeCloseTo(0.1008, 6);
    expect(est.credits).toBe(2);
  });

  it("a $1 provider-cost run ≈ 12 credits at the new value (was ~22 at 50/900)", () => {
    const est = estimateCreditsForCost(1, {
      marginPct: 20,
      creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
    });
    expect(est.credits).toBe(12);
  });
});
