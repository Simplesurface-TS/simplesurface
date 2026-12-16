/**
 * Single source of truth for turning a `credit_accounts.plan` value into a
 * user-facing name. "payg" is what every new account gets. The three
 * monthly tiers are retired (launch blocker 1) but an existing subscriber
 * can still hold one until it ends, so their names stay here as a fixed
 * map (GET /payments/tiers no longer lists them). The one surface that
 * wants "Free trial" phrasing (settings/billing) layers that on top
 * locally rather than forking this mapping.
 */
const PLAN_NAMES: Readonly<Record<string, string>> = {
  payg: "Pay as you go",
  trial: "Trial",
  free: "Free",
  individual: "Individual",
  pro: "Pro",
  promax: "Pro Max",
  // Company accounts (admin screens only): the shared pool, and one an admin started paying for but no payment
  // has reached yet (launch A-N5, review S4).
  org: "Company balance",
  org_pending: "Company balance (not paid yet)",
};

/** Retired tiers whose unused monthly budget rolled over for 2 months. */
export const ROLLOVER_TIERS: ReadonlySet<string> = new Set(["pro", "promax"]);

export function tierDisplayName(planId: string | null | undefined): string {
  if (!planId) return "—";
  return Object.hasOwn(PLAN_NAMES, planId) ? PLAN_NAMES[planId]! : planId;
}
