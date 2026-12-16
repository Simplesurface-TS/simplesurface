export const DEFAULT_MARGIN_PCT = 20;
/**
 * 1 credit = $0.10 flat — LOCKED with Joshua 2026-07-03 (USD-native
 * re-peg; was 50/900 ≈ $0.056). Runtime override lives in
 * billing_settings.credit_value_usd (migration 0085 re-pegged the row);
 * this constant is the fallback when no row exists. History is immune:
 * every metered_usage_events row snapshots the value it was priced at.
 */
export const DEFAULT_CREDIT_VALUE_USD = 0.1;

export interface UsageCreditEstimate {
  providerCostUsd: number;
  customerCostUsd: number;
  credits: number;
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value * 1_000_000) / 1_000_000);
}

export function estimateCreditsForCost(
  providerCostUsd: number,
  policy: { marginPct: number; creditValueUsd: number }
): UsageCreditEstimate {
  const providerCost = roundUsd(providerCostUsd);
  const creditValueUsd = Math.max(0.000001, policy.creditValueUsd);
  const customerCostUsd = roundUsd(providerCost * (1 + Math.max(0, policy.marginPct) / 100));
  return {
    providerCostUsd: providerCost,
    customerCostUsd,
    credits: customerCostUsd > 0 ? Math.ceil(customerCostUsd / creditValueUsd) : 0,
  };
}

/**
 * The done line's figure for one turn, from its metered events (turnUsageTotals): what was charged when the account
 * is metered; for an unmetered account (nothing charged), the provider cost through the same pricing, so the line can
 * say what it would have cost ("13¢ · not charged").
 */
export function donePriceUsd(
  spent: { providerCostUsd: number; customerCostUsd: number },
  o: { charged: boolean; policy: { marginPct: number; creditValueUsd: number } }
): number {
  return o.charged
    ? roundUsd(spent.customerCostUsd)
    : estimateCreditsForCost(spent.providerCostUsd, o.policy).customerCostUsd;
}

/**
 * A credit fraction that landed JUST under a whole number purely from
 * IEEE-754 division error (e.g. `0.3 / 0.1 === 2.9999999999999996` in
 * JS, not `3`) must still floor to that whole number. `Math.ceil` never
 * had this problem — ceiling forgives an undershoot by rounding UP
 * regardless. `Math.floor` does not forgive it, so floor-and-carry
 * needs its own epsilon guard or it silently shaves a whole credit off
 * an exact-multiple settlement (caught 2026-09-04 by
 * `settles multiple turns of the same run into separate debit rows`
 * going from 3 credits to 2 in CI).
 *
 * 1e-9 is many orders of magnitude above realistic FP noise (~1e-15
 * relative, even after summing many events) and many orders below the
 * smallest sub-credit fraction that could ever matter financially
 * (currency inputs are 6-decimal USD; the coarsest genuine remainder is
 * ~1e-3 credits). It nudges only floating-point noise across a
 * boundary, never a real amount.
 */
const CREDIT_FRACTION_EPSILON = 1e-9;

/**
 * Floor a credit-fraction total that already includes a carried
 * remainder, epsilon-guarded against FP undershoot. Returns the whole
 * credits to charge and the new remainder to carry — always clamped to
 * `[0, 1)`, never negative (an epsilon-nudged floor can otherwise leave
 * `due - creditsCharged` a hair below zero).
 */
export function floorCreditFraction(due: number): { creditsCharged: number; remainder: number } {
  const creditsCharged = Math.floor(due + CREDIT_FRACTION_EPSILON);
  const remainder = Math.max(0, due - creditsCharged);
  return { creditsCharged, remainder };
}
