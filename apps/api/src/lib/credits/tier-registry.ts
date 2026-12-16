/**
 * Subscription tier registry — the three RETIRED monthly tiers.
 *
 * Monthly plans are retired (pay as you go only, decision 7 Oct 2026,
 * launch blocker 1, 21 Oct audit). Nobody can start, resume or switch a
 * subscription: POST /payments/subscribe and /change-tier answer 410,
 * and GET /payments/tiers is empty. This file stays ONLY so a
 * subscription that already exists keeps working until it ends:
 *   - the subscription webhook still fulfils a paid cycle (it needs each
 *     tier's monthlyCredits and the plan-id → tier mapping below);
 *   - POST /payments/subscription/cancel still works;
 *   - the lapse reaper still closes the account at period end.
 *
 * The plan ids used to come from six RAZORPAY_PLAN_ID_* Cloud Run env
 * vars. Those bindings are retired; the ids are now a fixed, read-only
 * map (LEGACY_RAZORPAY_PLAN_TIERS). They are not secrets (they were
 * plain env values in deploy/cloudbuild.yaml). Delete this file once no
 * credit_accounts row carries a paid-tier plan and no Razorpay
 * subscription is active.
 */

export type PaidTier = "individual" | "pro" | "promax";
export type Currency = "USD" | "INR";

export const PAID_TIERS = ["individual", "pro", "promax"] as const satisfies readonly PaidTier[];

export interface TierDefinition {
  id: PaidTier;
  /** User-facing name, used on /pricing, the homepage panel, and checkout. */
  displayName: string;
  /** Monthly charge in USD minor units (cents). */
  priceUsdMinor: number;
  /** Monthly charge in INR minor units (paise). */
  priceInrMinor: number;
  /** Credits granted each billing cycle. */
  monthlyCredits: number;
  /**
   * How many EXTRA months an unused cycle grant survives past its own
   * granting month before it lapses (D2, LOCKED 2026-07-11). 0 =
   * use-it-or-lose-it (Individual); 2 = Pro / Pro Max roll for 2 months
   * then lapse. A grant's expires_at = granted_at + (carryOverMonths + 1)
   * months — the "+1" is the grant's own cycle month before any carry
   * starts. See lib/credits/bundle-grants.ts for the consuming logic.
   */
  carryOverMonths: number;
  /**
   * D1, LOCKED 2026-07-11: Pro Max deep research is worded "unlimited"
   * with a "*subject to fair use" asterisk — no hard ceiling in code at
   * launch. Only Pro Max carries this note; it's a copy flag, not an
   * enforcement mechanism.
   */
  fairUseNote?: string;
}

export const TIER_REGISTRY: Record<PaidTier, TierDefinition> = {
  individual: {
    id: "individual",
    displayName: "Individual",
    priceUsdMinor: 800, // $8
    priceInrMinor: 75000, // ₹750
    monthlyCredits: 80,
    carryOverMonths: 0,
  },
  pro: {
    id: "pro",
    displayName: "Pro",
    priceUsdMinor: 2000, // $20
    priceInrMinor: 180000, // ₹1,800
    monthlyCredits: 220,
    carryOverMonths: 2,
  },
  promax: {
    id: "promax",
    displayName: "Pro Max",
    priceUsdMinor: 8400, // $84
    priceInrMinor: 810000, // ₹8,100
    monthlyCredits: 1050,
    carryOverMonths: 2,
    fairUseNote: "Unlimited deep research, subject to fair use.",
  },
};

export function isPaidTier(plan: string): plan is PaidTier {
  return (PAID_TIERS as readonly string[]).includes(plan);
}

export function tierDefinition(tier: PaidTier): TierDefinition {
  return TIER_REGISTRY[tier];
}

/**
 * The six RazorPay plan ids the retired tiers were sold on (USD and INR
 * per tier), formerly the RAZORPAY_PLAN_ID_* env bindings. Read-only:
 * used only to map a subscription webhook back to its tier, so a cycle
 * someone already pays for is still fulfilled. Never used to sell.
 */
export const LEGACY_RAZORPAY_PLAN_TIERS: Readonly<Record<string, PaidTier>> = {
  plan_EXAMPLE00000001: "individual", // $8/mo
  plan_EXAMPLE00000002: "pro", // $20/mo
  plan_EXAMPLE00000003: "promax", // $84/mo
  plan_EXAMPLE00000004: "individual", // ₹750/mo
  plan_EXAMPLE00000005: "pro", // ₹1,800/mo
  plan_EXAMPLE00000006: "promax", // ₹8,100/mo
};

/**
 * Reverse lookup: which retired tier does a RazorPay plan_id belong to?
 * Used by the subscription webhook to size a cycle grant. Null for an
 * unknown id — the caller must refuse to grant rather than guess.
 */
export function resolveTierForRazorpayPlanId(planId: string | null): PaidTier | null {
  if (!planId) return null;
  return Object.hasOwn(LEGACY_RAZORPAY_PLAN_TIERS, planId)
    ? LEGACY_RAZORPAY_PLAN_TIERS[planId]!
    : null;
}
