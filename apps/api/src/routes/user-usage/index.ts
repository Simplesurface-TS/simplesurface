/**
 * GET /user/credits - the caller's own credit balance, plan and recent ledger entries (see the handler below).
 * (GET /user/usage/current, the skill-runs month-to-date view, was removed on 22 Oct 2026: nothing wrote
 * `skill_runs` any more and its only caller, the sidebar usage chip, was hidden.)
 *
 * Standard authenticate gate - no admin requirement, every signed-in user can see their own.
 */

import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { bundleCreditGrants, creditAccounts, creditLedger, users } from "../../db/schema.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { CREDIT_COSTS, type CreditPlanName } from "../../lib/credits/burn-table.js";
import { resolveBillingAccountId } from "../../lib/credits/ledger.js";
import {
  listOrgAdminNames,
  loadCompanyOrg,
  loadRealCompany,
  ORG_POOL_RETIRED_PLAN,
  orgRoleOf,
} from "../../lib/credits/org-billing.js";
import { getPlanCapabilities, PREMIUM_MODEL_IDS } from "../../lib/credits/plan-capabilities.js";
import { provisionAccount } from "../../lib/credits/provisioning.js";
import { netBalanceUsd, readBalanceUsd } from "../../lib/credits/balance-usd.js";
import { recentChargesOf } from "../../lib/credits/recent-charges.js";
import { chargeStatus, getBillingPolicy } from "../../lib/credits/metered-usage.js";
import { moneyLines } from "../../moe-content/money.js";

/**
 * Ledger rows read for Billing's Recent list. It shows 20 asks, and one question can take ten rows or more (the answer,
 * the voice's re-flow, the correction round, each filing Moe made in the turn, the next-question suggestions).
 */
const RECENT_ROWS_READ = 400;

export default async function userUsageRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /user/credits - Phase 3 (credit meter). The caller's own credit
   * balance + plan + recent ledger entries, plus the published per-action
   * price table so the composer can show a pre-run estimate ("~10
   * credits") without hardcoding prices client-side.
   *
   * Org-truthful-billing fix: resolves the SAME account the debit path
   * resolves (`resolveBillingAccountId`), so this read and the spend it
   * describes can never diverge. Previously this hardcoded
   * `ownerType: "user"` — an org member's chip and billing page showed
   * their (often nonexistent) personal balance while every run actually
   * spent the org pool.
   *
   * adminDb (BYPASSRLS), filtered by the caller's own ids - same
   * single-caller safety as any self-view. The credit tables are
   * user/org-scoped (not workspace), so RLS would otherwise require a
   * workspace context this self-view doesn't have.
   *
   * Self-heals for genuine personal-account users: if the caller has no
   * credit account yet, we lazily provision a trial one here
   * (lazy-create-on-read, mirroring `userDemoRoutes`). New users are
   * provisioned at signup; this catches any straggler in real time so the
   * credit chip never sticks on "no account" - and supersedes the
   * never-wired daily provision cron. Idempotent + race-safe via the
   * partial unique index on credit_accounts(owner_id) WHERE
   * owner_type='user': a concurrent create raises 23505, which we swallow
   * then re-read.
   *
   * Never provisions a personal account for a member of a real
   * (non-personal) org: manufacturing a personal balance for someone who
   * should be spending the company pool is the single worst first
   * impression for a customer whose business is reconciling numbers. Such
   * a caller instead gets the neutral `provisioned: false` shape with
   * `scope: "org"` so the UI never renders a personal upsell for them.
   *
   * Still returns { provisioned: false, ... } in the rare case the
   * provision genuinely failed, so the UI renders a neutral state rather
   * than erroring.
   */
  fastify.get("/user/credits", async (request) => {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId ?? null;

    const selectAccountFields = {
      accountId: creditAccounts.id,
      ownerType: creditAccounts.ownerType,
      balance: creditAccounts.balanceCredits,
      bundleBalance: creditAccounts.bundleBalanceCredits,
      topupBalance: creditAccounts.topupBalanceCredits,
      // Money M2: the part of a charge the ledger carries below a whole credit, taken off every balance shown.
      pending: creditAccounts.pendingCreditFraction,
      plan: creditAccounts.plan,
      trialEndsAt: creditAccounts.trialEndsAt,
      monthlyGrant: creditAccounts.monthlyGrant,
      lifetimeGranted: creditAccounts.lifetimeGrantedCredits,
      lifetimeSpent: creditAccounts.lifetimeSpentCredits,
      // Sprint M5 ($-3) — subscription lifecycle + carry-over display.
      subscriptionStatus: creditAccounts.subscriptionStatus,
      subscriptionCurrentPeriodEnd: creditAccounts.subscriptionCurrentPeriodEnd,
      // Plan-label-coherence — the plan/payment-status split (see
      // hasPurchased's own doc comment on the schema): callers need
      // this to render "purchased" independently of the plan tier.
      hasPurchased: creditAccounts.hasPurchased,
    };

    const loadAccountById = (accountId: string) =>
      fastify.adminDb
        .select(selectAccountFields)
        .from(creditAccounts)
        .where(eq(creditAccounts.id, accountId))
        .limit(1);

    let resolved = await resolveBillingAccountId(fastify.adminDb, { userId, orgId });

    // Whether the caller's active org is a real (non-personal) org — the
    // only case where we must NOT fall back to provisioning a personal
    // account. Defaults to "not an org member" (defensive fail-open to
    // today's personal-provisioning behaviour) if the org row is somehow
    // missing.
    const companyOrg = await loadCompanyOrg(fastify.adminDb, orgId);
    const isOrgMember = companyOrg !== null;
    // Whether that org is a real company (two or more people, org-billing.ts `loadRealCompany`): the only case where
    // a shared balance is offered or a second, personal balance is shown beside it. A solo analyst whose workspace
    // org was never marked personal is not one (staging, 11 Nov). Read once, and only for a non-personal org.
    const isRealCompany =
      companyOrg !== null &&
      (await loadRealCompany(fastify.adminDb, companyOrg.id, userId)) !== null;

    // Launch A-N5: who the caller is in their company, so Billing can send an admin to set the shared balance up
    // (and add funds to it) and tell a member which admin to ask. Only for a real company org; a personal workspace
    // gets none of it. The role is the verified JWT's (never the membership mirror); the names are display only.
    const orgFields = async () => {
      if (!companyOrg) return {};
      const orgRole = orgRoleOf(request.authUser!.activeOrgRole);
      return {
        orgName: companyOrg.name,
        // False for a solo analyst whose non-personal org pays from a pool made before 11 Nov (until the
        // solo-company-pools backfill moves it): Billing then shows no second "personal balance" line.
        orgIsCompany: isRealCompany,
        orgRole,
        orgAdmins:
          orgRole === "admin" ? [] : await listOrgAdminNames(fastify.adminDb, companyOrg.id),
      };
    };

    if (!resolved && !isOrgMember) {
      try {
        await provisionAccount(fastify.adminDb, { ownerType: "user", ownerId: userId });
      } catch (err) {
        // 23505 = unique violation: a concurrent request already created
        // the account - fine, we re-read below. Anything else is real.
        // isUniqueViolation unwraps drizzle's DrizzleQueryError (provision
        // inserts via the query builder, which wraps the PostgresError).
        if (!isUniqueViolation(err)) {
          fastify.log.error({ err, userId }, "lazy credit-account provision failed");
        }
      }
      resolved = await resolveBillingAccountId(fastify.adminDb, { userId, orgId });
    }

    if (!resolved) {
      // Either provisioning genuinely failed, or the caller is an org
      // member with no org credit account yet — either way, no account to
      // show. `scope` still reflects the org context so the UI never
      // renders a personal upgrade CTA for an org member. Only a real
      // company gets the company shape (and an admin the "Set up your
      // company's balance" step); one person in a non-personal org gets
      // the neutral "isn't set up yet" shape, never a company to fund.
      return {
        provisioned: false,
        scope: isRealCompany ? ("org" as const) : ("user" as const),
        ...(isRealCompany ? await orgFields() : {}),
        prices: CREDIT_COSTS,
        costMeter: null,
        lines: moneyLines(),
        recent: [] as unknown[],
        capabilities: getPlanCapabilities("trial"),
        premiumModelIds: [...PREMIUM_MODEL_IDS],
      };
    }

    const [account] = await loadAccountById(resolved.accountId);
    if (!account) {
      // Resolver found an id but the row vanished between the two reads
      // (shouldn't happen outside a concurrent delete) — same neutral
      // fallback as a genuine provisioning failure.
      return {
        provisioned: false,
        scope: isRealCompany ? ("org" as const) : ("user" as const),
        ...(isRealCompany ? await orgFields() : {}),
        prices: CREDIT_COSTS,
        costMeter: null,
        lines: moneyLines(),
        recent: [] as unknown[],
        capabilities: getPlanCapabilities("trial"),
        premiumModelIds: [...PREMIUM_MODEL_IDS],
      };
    }

    // Money M3: Billing's Recent charges, the account's last 20 ledger rows, each as the analyst reads it (what, the
    // amount in dollars, who when a colleague was charged to this balance): lib/credits/recent-charges.ts.
    const recentFields = {
      kind: creditLedger.kind,
      credits: creditLedger.credits,
      action: creditLedger.action,
      description: creditLedger.description,
      metadata: creditLedger.metadata,
      createdAt: creditLedger.createdAt,
      spentByUserId: creditLedger.spentByUserId,
      spentByName: users.name,
    };
    const ownRows = await fastify.adminDb
      .select(recentFields)
      .from(creditLedger)
      .leftJoin(users, eq(users.id, creditLedger.spentByUserId))
      .where(eq(creditLedger.accountId, account.accountId))
      .orderBy(desc(creditLedger.createdAt))
      // More rows than the list shows: one ask settles in several rows, and grouping them must not cut the oldest ask.
      .limit(RECENT_ROWS_READ);
    // A solo analyst whose old company balance was retired into this one (one balance, 11 Nov): what they spent from
    // it is still their history. Only their own charges (spent_by_user_id is the caller: this read is BYPASSRLS, so
    // that is the guard), only debits (the pool's "moved out" half is not money spent), only from a retired pool,
    // and only on a personal balance (a company's Billing is the pool's own).
    const retiredRows =
      account.ownerType === "user"
        ? await fastify.adminDb
            .select(recentFields)
            .from(creditLedger)
            .innerJoin(creditAccounts, eq(creditAccounts.id, creditLedger.accountId))
            .leftJoin(users, eq(users.id, creditLedger.spentByUserId))
            .where(
              and(
                eq(creditAccounts.plan, ORG_POOL_RETIRED_PLAN),
                eq(creditLedger.kind, "debit"),
                eq(creditLedger.spentByUserId, userId)
              )
            )
            .orderBy(desc(creditLedger.createdAt))
            .limit(RECENT_ROWS_READ)
        : [];
    const recentRows = [...ownRows, ...retiredRows]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, RECENT_ROWS_READ);
    // Either read stopping at its limit means the oldest rows read may be part of an ask whose other rows were not.
    const recentTruncated =
      ownRows.length >= RECENT_ROWS_READ || retiredRows.length >= RECENT_ROWS_READ;

    // Sprint M5 ($-3) — the soonest-expiring live carry-over grant, so the
    // account page can show "N credits expire on <date>" for Pro/Pro Max.
    // Empty for Individual (0-month carry — its grant is effectively
    // always "expiring" at the next cycle) and for any account with no
    // bundle_credit_grants rows (trial/free/never-subscribed).
    const [nextExpiring] = await fastify.adminDb
      .select({
        creditsRemaining: bundleCreditGrants.creditsRemaining,
        expiresAt: bundleCreditGrants.expiresAt,
      })
      .from(bundleCreditGrants)
      .where(
        and(
          eq(bundleCreditGrants.accountId, account.accountId),
          gt(bundleCreditGrants.creditsRemaining, 0)
        )
      )
      .orderBy(asc(bundleCreditGrants.expiresAt))
      .limit(1);

    // Review of #910, SF-3: a personal balance above $0 is never hidden. When the company's pool pays here, the
    // caller's own balance (used in their personal workspaces) is still theirs, still forfeited on account deletion.
    // Money M2: every amount in dollars, net of what the ledger carries, at the credit's value (balance-usd.ts).
    const policy = await getBillingPolicy(fastify.adminDb);
    let personalBalance: number | null = null;
    let personalBalanceUsd: number | null = null;
    if (account.ownerType === "org") {
      const [own] = await fastify.adminDb
        .select({ id: creditAccounts.id, balance: creditAccounts.balanceCredits })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, userId)))
        .limit(1);
      personalBalance = own ? own.balance : null;
      personalBalanceUsd = own
        ? ((await readBalanceUsd(fastify.adminDb, own.id, policy.creditValueUsd))?.balanceUsd ??
          null)
        : null;
    }
    const { balanceUsd, bundleUsd, topupUsd } = netBalanceUsd(
      {
        balance: account.balance,
        bundle: account.bundleBalance,
        topup: account.topupBalance,
        pending: Number(account.pending),
      },
      policy.creditValueUsd
    );
    // Whether this caller's own work is charged: the one rule every metered event is recorded by (money M1).
    const { charged } = await chargeStatus(fastify.adminDb, {
      userId,
      accountId: account.accountId,
      policy,
    });

    return {
      provisioned: true,
      // Which pool this describes — lets the UI label the number
      // honestly ("Company credits" vs "Your credits") instead of always
      // assuming a personal balance.
      scope: account.ownerType as "user" | "org",
      ...(account.ownerType === "org" ? await orgFields() : {}),
      // Staging smoke, 22 Oct (S3): an admin of a company whose shared balance isn't set up, who pays personally
      // for now. Billing shows the personal balance that pays here, AND a "Your company" card to set the company's
      // balance up. Only for the company's admin (verified sign-in role); never for a member or a personal workspace.
      // 11 Nov: only for a real company (two or more people). A solo analyst is never offered a second balance.
      ...(account.ownerType === "user" &&
      companyOrg &&
      isRealCompany &&
      orgRoleOf(request.authUser!.activeOrgRole) === "admin"
        ? { companyBalanceToSetUp: { orgName: companyOrg.name } }
        : {}),
      // Money M2: what the screens show. Dollars, net of the part of a charge carried below a whole credit, so the
      // balance moves by the cents each line says (never in 10¢ steps). bundleUsd + topupUsd = balanceUsd.
      balanceUsd,
      bundleUsd,
      topupUsd,
      // False for an account whose own work is never charged (an admin, a free domain): Billing says so.
      charged,
      // The words around every amount (copy:money.LINES), so no screen needs a second read for them.
      lines: moneyLines(),
      // The ledger's whole credits, kept for an older web build; the screens read the dollars above.
      balance: account.balance,
      // Only in a company's scope: the caller's own balance beside the company's (null when they have none).
      ...(account.ownerType === "org" ? { personalBalance, personalBalanceUsd } : {}),
      // Bucket split (PR-1): bundle resets each cycle; top-ups never
      // expire. balance = bundleBalance + topupBalance.
      bundleBalance: account.bundleBalance,
      topupBalance: account.topupBalance,
      plan: account.plan,
      trialEndsAt: account.trialEndsAt,
      monthlyGrant: account.monthlyGrant,
      lifetimeGranted: account.lifetimeGranted,
      lifetimeSpent: account.lifetimeSpent,
      // Sprint M5 — subscription lifecycle + carry-over display.
      subscriptionStatus: account.subscriptionStatus,
      subscriptionCurrentPeriodEnd: account.subscriptionCurrentPeriodEnd,
      hasPurchased: account.hasPurchased,
      nextExpiringGrant: nextExpiring
        ? { credits: nextExpiring.creditsRemaining, expiresAt: nextExpiring.expiresAt }
        : null,
      // Kept for response compatibility; customer-facing budgets are credits.
      costMeter: null,
      prices: CREDIT_COSTS,
      // Phase 6 - plan walls. The UI greys out premium models in the
      // picker when `capabilities.premiumModels` is false; the route
      // gate (PUT /workspaces/:id/model-overrides) is the hard backstop.
      capabilities: getPlanCapabilities(account.plan as CreditPlanName),
      premiumModelIds: [...PREMIUM_MODEL_IDS],
      recent: recentChargesOf(recentRows, {
        creditValueUsd: policy.creditValueUsd,
        callerId: userId,
        truncated: recentTruncated,
      }),
    };
  });
}
