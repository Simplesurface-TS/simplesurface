/**
 * Credit plan config — USD-native re-peg (2026-07, redesign PR-1);
 * paid-tier figures updated to the Sprint M5 pricing lock (2026-07-11).
 *
 * Credits are the ONLY unit users ever see (never tokens, never raw USD
 * meters). Anchor — LOCKED with Joshua 2026-07-03:
 *
 *   1 credit = $0.10 of customer value, flat, everywhere.
 *
 * Metering stays pass-through: `estimateCreditsForCost` converts real
 * provider USD spend (+20% margin) into credits at the $0.10 value
 * (metered-usage-math.ts / billing_settings.credit_value_usd). This file
 * owns the PLAN side: what each tier grants and what top-up packs contain.
 *
 * Tiers — LOCKED 2026-07-11 (see lib/credits/tier-registry.ts for the
 * canonical price/credits/carry-over per paid tier; PLAN_CONFIG below
 * derives its paid-tier entries from there, never a second hardcoded
 * copy):
 *
 *   payg:       the plan every NEW account gets (pay as you go, decision
 *               7 Oct 2026, board #68): the starting balance once
 *               (STARTING_BALANCE_CREDITS below), no time window, no
 *               monthly bundle. Funded by top-ups, which never expire.
 *   trial:      LEGACY. 15 credits once, 14 days, then paywall. No new
 *               account gets it, and migration 0125 moved every personal
 *               trial row to payg (balance kept). The value and its gate stay.
 *   individual: 80 credits / cycle    ($8/mo, 0-month carry)
 *   pro:        220 credits / cycle   ($20/mo, 2-month carry)
 *   promax:     1050 credits / cycle  ($84/mo, 2-month carry)
 *
 * "RESET each cycle" below describes the pre-carry-over legacy behavior,
 * still exactly true for `individual` (0-month carry) and for every
 * account with no bundle_credit_grants rows (trial/free/non-subscribers —
 * unchanged). `pro`/`promax` unused bundle credits instead roll for 2
 * months before lapsing — see lib/credits/bundle-grants.ts. Purchased
 * top-ups NEVER expire; spend order is bundle first, then top-ups.
 *
 * There is no team plan — every seat is purchased individually. The
 * legacy ₹-denominated cost-budget machinery (INR peg, trial ₹ budget,
 * balance_cost_usd columns) was deleted in this re-peg; the credit
 * ledger is the single live meter (migration 0081 cutover, dead columns
 * dropped in 0086).
 */
import { PAID_TIERS as REGISTRY_PAID_TIERS, TIER_REGISTRY } from "./tier-registry.js";

/**
 * User-facing per-action credit price list, published to the UI
 * (routes/user-usage). It must list ONLY actions we actually meter —
 * anything here is a promise to charge that amount.
 *
 * Billing today is the per-token/tool cost meter settled through the
 * credit ledger; there are no fixed per-action prices, so the map is
 * intentionally empty rather than listing a price we don't collect. If a
 * surface becomes fixed-price later, add it back here AND wire the debit
 * at its call site — never list a price we don't collect.
 */
export const CREDIT_COSTS: Record<string, number> = {};

export type CreditPlanName = "payg" | "trial" | "individual" | "pro" | "promax" | "org" | "free";

/**
 * Starting balance for every new account: $2, held as 20 credits at the
 * $0.10 credit value (DEFAULT_CREDIT_VALUE_USD). THIS is the single place
 * the number lives. It replaces the retired 14-day trial (decision 7 Oct
 * 2026, board #68). It lands in the BUNDLE bucket, not top-up: it is not
 * a purchase, so `hasPurchased` stays false, and the re-farm guard
 * (trial-refarm-guard.ts) still withholds it on erase-and-re-sign-up.
 * The web pricing copy that says "$2" points back here.
 */
export const STARTING_BALANCE_CREDITS = 20;

/** The plan every new account is provisioned with: pay as you go. */
export const DEFAULT_PLAN: CreditPlanName = "payg";

/** The paid subscription tiers a user can hold (excludes trial/org/free).
 *  Re-exported from tier-registry.ts — the single source of truth. */
export const PAID_TIERS = REGISTRY_PAID_TIERS;
export type PaidTier = (typeof PAID_TIERS)[number];

export { isPaidTier } from "./tier-registry.js";

export interface PlanConfig {
  /** Credits granted once at account creation. */
  initialGrant: number;
  /** Bundled credits the cycle grants each month (0 = no bundle). */
  monthlyCredits: number;
  /** Trial window in days (0 = not a trial). */
  trialDays: number;
}

/**
 * Plan bundles — LOCKED with Joshua 2026-07-03 (USD-native re-peg);
 * paid-tier credits sourced from TIER_REGISTRY (LOCKED 2026-07-11).
 *   payg:                  the starting balance once, no window (default).
 *   trial:                 LEGACY, 15 credits once / 14 days, then paywall.
 *   individual/pro/promax: monthly bundle grant (see tier-registry.ts
 *                          for each tier's carry-over window).
 *   org:                   reserved (pooled billing deferred — no team
 *                          plan for now).
 *   free:                  reserved; not currently offered.
 */
const PLAN_CONFIG: Record<CreditPlanName, PlanConfig> = {
  payg: { initialGrant: STARTING_BALANCE_CREDITS, monthlyCredits: 0, trialDays: 0 },
  trial: { initialGrant: 15, monthlyCredits: 0, trialDays: 14 },
  individual: {
    initialGrant: 0,
    monthlyCredits: TIER_REGISTRY.individual.monthlyCredits,
    trialDays: 0,
  },
  pro: { initialGrant: 0, monthlyCredits: TIER_REGISTRY.pro.monthlyCredits, trialDays: 0 },
  promax: { initialGrant: 0, monthlyCredits: TIER_REGISTRY.promax.monthlyCredits, trialDays: 0 },
  org: { initialGrant: 0, monthlyCredits: 0, trialDays: 0 },
  free: { initialGrant: 0, monthlyCredits: 0, trialDays: 0 },
};

export function planConfig(plan: CreditPlanName): PlanConfig {
  return PLAN_CONFIG[plan];
}

/**
 * Top-up packs (credits per pack) at the flat 10¢/credit value — the
 * price IS the credit count times a dime, no volume-discount games
 * (simple > clever; promos can come later without touching the unit).
 * INR/USD charge amounts live in lib/payments/razorpay.ts TOPUP_PRICING.
 * Purchased top-up credits NEVER expire (promised in the top-up dialog).
 */
export const TOPUP_PACKS: Record<string, { credits: number }> = {
  small: { credits: 100 }, // $10
  medium: { credits: 250 }, // $25
  large: { credits: 500 }, // $50
};
