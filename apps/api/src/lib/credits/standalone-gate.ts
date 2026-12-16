/**
 * The credit gate for work that runs outside a Moe chat run (report review, deck generation). Mirrors the Moe run gate
 * (routes/moe/orchestrator.ts): platform admins / internal accounts are unmetered and pass (their usage settles as
 * free); otherwise it refuses when an enforced account cannot pay. On refusal the reply is already sent: 402, or 503
 * `billing_unavailable` when no billing account exists even after provisioning (the work would otherwise run free).
 *
 * K6: given the workspace the work is for, the paying account is the payer's (lib/credits/payer.ts): the workspace's
 * funding for a member on the pay switch, else the caller's own. An empty one is refused with no fallback to the
 * other; in a workspace with more than one person the refusal carries the collaboration line (`line`, `vars`,
 * `message`).
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { withRLS } from "../../db/with-rls.js";
import { decideCredit, isUnmeteredUser, shouldBlockForTrialExpiry } from "./enforcement.js";
import { getAccountGateState, resolveBillingAccountId } from "./ledger.js";
import { getBillingPolicy } from "./metered-usage.js";
import { companyBalanceRefusal, companyRefusalContext } from "./org-billing.js";
import { payerRefusal, resolvePayer } from "./payer.js";
import { alertFounder } from "../founder-alerts.js";

/** The refusal when no billing account exists after provisioning (the Moe run gate's 503 `billing_unavailable`). */
export const BILLING_UNAVAILABLE_LINE =
  "Billing couldn't be set up for your account, so this didn't start. Please try again in a few minutes.";

export async function standaloneCreditGate(
  fastify: FastifyInstance,
  reply: FastifyReply,
  userId: string,
  orgId: string | null,
  requiredCredits: number,
  /** The caller's org role from the verified JWT (`request.authUser.activeOrgRole`): admin or member wording. */
  activeOrgRole: string | null = null,
  /** The workspace the work is for: who pays follows its pay switch (K6). */
  workspaceId: string | null = null
): Promise<boolean> {
  const refusal = await standaloneCreditRefusal(
    fastify,
    userId,
    orgId,
    requiredCredits,
    activeOrgRole,
    workspaceId
  );
  if (!refusal) return true;
  reply.status(refusal.error === "billing_unavailable" ? 503 : 402).send(refusal);
  return false;
}

/**
 * The same gate as a decision: null when the work may run, else the refusal body. For a side path that has no one to
 * answer (the canvas save's background summaries skip instead of refusing).
 */
export async function standaloneCreditRefusal(
  fastify: FastifyInstance,
  userId: string,
  orgId: string | null,
  requiredCredits: number,
  activeOrgRole: string | null = null,
  workspaceId: string | null = null
): Promise<Record<string, unknown> | null> {
  if (await isUnmeteredUser(fastify.db, userId)) return null;
  const policy = await getBillingPolicy(fastify.db);
  const payer = await resolvePayer(fastify, { userId, orgId }, workspaceId);
  const teamLine = payerRefusal(payer) ?? {};
  let account = payer.account;
  // The workspace's funding has no account (a company with none set up): refused, never the member's own.
  if (!account && payer.kind === "workspace")
    return { error: "out_of_budget", balance: null, required: requiredCredits, ...teamLine };
  if (!account) {
    // Launch A-N5: a company with no shared balance yet — say who sets it up, never bill a personal balance.
    const orgRefusal =
      policy.enforcementMode === "enforce"
        ? await companyBalanceRefusal(fastify, { userId, orgId }, activeOrgRole)
        : null;
    if (orgRefusal) return { ...orgRefusal, balance: null, required: requiredCredits };
    await fastify.ensureUserBillingAccount(userId);
    account = await withRLS(fastify.db, { userId, orgId }, (tx) =>
      resolveBillingAccountId(tx, { userId, orgId })
    );
  }
  // No account after provisioning: the work would run free (every usage event "no_account"). Refused, as the Moe run
  // gate does (orchestrator B-4), whatever the enforcement mode.
  if (!account) {
    fastify.log.error({ userId }, "credit gate: billing account could not be created");
    return { error: "billing_unavailable", message: BILLING_UNAVAILABLE_LINE };
  }
  if (policy.enforcementMode !== "enforce") return null;
  const gate = await payer.run((tx) => getAccountGateState(tx, account!.accountId));
  if (!gate) return null;
  if (
    shouldBlockForTrialExpiry({
      plan: gate.plan,
      trialEndsAt: gate.trialEndsAt,
      hasPurchased: gate.hasPurchased,
    })
  ) {
    return { error: "trial_expired", balance: gate.balanceCredits, ...teamLine };
  }
  const decision = decideCredit({
    mode: policy.enforcementMode,
    balance: gate.balanceCredits,
    required: requiredCredits,
  });
  if (decision.blocked || gate.balanceCredits <= 0) {
    // Founder alerts: a user who never paid can no longer start this work (checked and sent once, later).
    if (payer.kind === "own" && !gate.hasPurchased && gate.balanceCredits <= 0)
      alertFounder("balance_used", { userId });
    return {
      error: "out_of_budget",
      balance: gate.balanceCredits,
      required: requiredCredits,
      ...(payer.kind === "own"
        ? await companyRefusalContext(fastify, account.ownerType, orgId, activeOrgRole)
        : {}),
      ...teamLine,
    };
  }
  return null;
}
