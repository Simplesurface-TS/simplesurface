/**
 * Plan capabilities — feature + model walls by plan (Phase 6).
 *
 * Single source of truth for what each plan may do. Today the only
 * hard wall is the premium-model tier: premium models cost 4-10x the
 * standard tier, so they're gated to PAID plans (individual + org).
 * Trial accounts get the standard tier — credits + the 14-day window
 * are their only other constraints (LOCKED 2026-05-29: no skill walls,
 * no export wall, no BYOK wall — credits are the throttle).
 *
 * IMPORTANT — nothing enforces this wall today. It was written for the skill-run
 * billing path and the model-pin route (PUT /workspaces/:id/model-overrides); both
 * are gone, and the premium ids below are only advertised by GET /user/credits.
 * Moe's models are set by its tier switch, not by this table.
 */
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditAccounts } from "../../db/schema.js";
import type { CreditPlanName } from "./burn-table.js";
import { resolveBillingAccountId } from "./ledger.js";

/**
 * Premium-tier model ids — 4-10x the standard tier's cost. Gated to
 * paid plans. `claude-opus-4-1` is the only one selectable on the
 * billed skill-run path today (the model-override allowlist); the rest
 * are registry models reserved against future billed selection paths.
 */
export const PREMIUM_MODEL_IDS: ReadonlySet<string> = new Set([
  "claude-opus-4-1",
  "gemini-2.5-pro",
  "perplexity-sonar-pro",
  "fireworks-deepseek-v4-pro",
  "fireworks-kimi-k2-6",
]);

/**
 * Plans that may use premium-tier models. Pay as you go (`payg`) is in:
 * with the monthly plans retired (7 Oct 2026) every run is paid from the
 * balance, so walling payg would wall premium models from every new
 * account forever. The balance is the throttle. Only the legacy
 * `trial` / `free` values stay walled.
 */
const PREMIUM_PLANS: ReadonlySet<CreditPlanName> = new Set<CreditPlanName>([
  "payg",
  "individual",
  "pro",
  "promax",
  "org",
]);

export interface PlanCapabilities {
  /** May the plan select / pin premium-tier models. */
  premiumModels: boolean;
}

/** Pure capability lookup for a plan. */
export function getPlanCapabilities(plan: CreditPlanName): PlanCapabilities {
  return { premiumModels: PREMIUM_PLANS.has(plan) };
}

/** Is this a premium-tier model id? */
export function isPremiumModel(modelId: string): boolean {
  return PREMIUM_MODEL_IDS.has(modelId);
}

/**
 * Pure gate: may this plan use this model id? Standard-tier models are
 * always allowed; premium-tier models require a premium-eligible plan.
 */
export function canUseModel(plan: CreditPlanName, modelId: string): boolean {
  if (!isPremiumModel(modelId)) return true;
  return getPlanCapabilities(plan).premiumModels;
}

/**
 * DB-backed: resolve the plan that governs a (user, org) run. Mirrors
 * the billing-account resolution used for credits (org pool preferred
 * over personal) so the model wall and the credit debit agree on which
 * account — and therefore which plan — is in force.
 *
 * No provisioned account → "trial" (the legacy walled value: standard
 * tier only; a new account is provisioned as payg). This is the
 * conservative default: a transient provisioning gap blocks a *premium
 * pin* (a self-healing inconvenience), never a run — runs never strand
 * on our provisioning gap (see decideCredit's null-balance allow).
 */
export async function resolvePlanForRun(
  tx: Database,
  args: { userId: string; orgId: string | null }
): Promise<CreditPlanName> {
  const account = await resolveBillingAccountId(tx, args);
  if (!account) return "trial";
  const [row] = await tx
    .select({ plan: creditAccounts.plan })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, account.accountId))
    .limit(1);
  return (row?.plan as CreditPlanName | undefined) ?? "trial";
}
