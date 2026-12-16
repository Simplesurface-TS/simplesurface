import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { getBillingPolicy, updateBillingPolicy } from "../../lib/credits/metered-usage.js";
import { bundleCreditGrants, creditAccounts, creditLedger, users } from "../../db/schema.js";

const settingsBodySchema = z
  .object({
    marginPct: z.coerce.number().min(0).max(500).optional(),
    creditValueUsd: z.coerce.number().min(0.000001).max(100).optional(),
    enforcementMode: z.enum(["off", "warn", "enforce"]).optional(),
    freeDomains: z.array(z.string().min(1).max(120)).max(50).optional(),
    providerPriceOverrides: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const windowQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const userLookupQuerySchema = z
  .object({
    userId: z.string().uuid().optional(),
    email: z.string().trim().toLowerCase().email().optional(),
  })
  .refine((v) => Boolean(v.userId) !== Boolean(v.email), {
    message: "provide exactly one of userId or email",
  });

const usageQuerySchema = windowQuerySchema.extend({
  provider: z.string().min(1).max(80).optional(),
  status: z.enum(["pending", "succeeded", "failed", "aborted"]).optional(),
  userId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export default async function adminBillingRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/billing/settings",
    {
      preHandler: requirePlatformAdmin(fastify, { action: "admin.billing.settings.view" }),
    },
    async () => {
      return getBillingPolicy(fastify.adminDb);
    }
  );

  fastify.patch(
    "/admin/billing/settings",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.billing.settings.update",
        getMetadata: (req) => req.body as Record<string, unknown>,
      }),
    },
    async (request, reply) => {
      const parsed = settingsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      return updateBillingPolicy(fastify.adminDb, parsed.data);
    }
  );

  /**
   * GET /admin/billing/user — Sprint M5 ($-3) read-only per-user billing
   * lookup: tier, subscription status/renewal, credit breakdown (bundle
   * vs top-up), every live carry-over grant with its expiry, and recent
   * ledger activity. A support agent needs to SEE this before deciding
   * whether the existing POST /admin/credits/user/grant (M3-E / E2) is
   * the right remedy — this route is deliberately read-only and doesn't
   * touch it; the two coexist (grant credits still land in the
   * never-expiring top-up bucket via grantCredits, untouched by
   * bundle_credit_grants).
   */
  fastify.get(
    "/admin/billing/user",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.billing.user.view",
        getTarget: (req) => {
          const q = (req.query ?? {}) as { userId?: unknown; email?: unknown };
          const id =
            typeof q.userId === "string" ? q.userId : typeof q.email === "string" ? q.email : null;
          return id ? { type: "user", id } : null;
        },
      }),
    },
    async (request, reply) => {
      const parsed = userLookupQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { userId, email } = parsed.data;

      const [user] = await fastify.adminDb
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(userId ? eq(users.id, userId) : eq(users.email, email!))
        .limit(1);
      if (!user) return reply.status(404).send({ error: "user_not_found" });

      const [account] = await fastify.adminDb
        .select({
          id: creditAccounts.id,
          plan: creditAccounts.plan,
          balance: creditAccounts.balanceCredits,
          bundleBalance: creditAccounts.bundleBalanceCredits,
          topupBalance: creditAccounts.topupBalanceCredits,
          hasPurchased: creditAccounts.hasPurchased,
          trialEndsAt: creditAccounts.trialEndsAt,
          subscriptionStatus: creditAccounts.subscriptionStatus,
          subscriptionCurrentPeriodEnd: creditAccounts.subscriptionCurrentPeriodEnd,
          razorpaySubscriptionId: creditAccounts.razorpaySubscriptionId,
        })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, user.id)))
        .limit(1);

      if (!account) {
        return reply.send({ userId: user.id, email: user.email, account: null });
      }

      const [grants, recentLedger] = await Promise.all([
        fastify.adminDb
          .select({
            id: bundleCreditGrants.id,
            tier: bundleCreditGrants.tier,
            creditsGranted: bundleCreditGrants.creditsGranted,
            creditsRemaining: bundleCreditGrants.creditsRemaining,
            grantedAt: bundleCreditGrants.grantedAt,
            expiresAt: bundleCreditGrants.expiresAt,
          })
          .from(bundleCreditGrants)
          .where(
            and(
              eq(bundleCreditGrants.accountId, account.id),
              gt(bundleCreditGrants.creditsRemaining, 0)
            )
          )
          .orderBy(asc(bundleCreditGrants.expiresAt)),
        fastify.adminDb
          .select({
            kind: creditLedger.kind,
            credits: creditLedger.credits,
            balanceAfter: creditLedger.balanceAfter,
            description: creditLedger.description,
            createdAt: creditLedger.createdAt,
          })
          .from(creditLedger)
          .where(eq(creditLedger.accountId, account.id))
          .orderBy(desc(creditLedger.createdAt))
          .limit(10),
      ]);

      return reply.send({
        userId: user.id,
        email: user.email,
        account: {
          accountId: account.id,
          plan: account.plan,
          balance: account.balance,
          bundleBalance: account.bundleBalance,
          topupBalance: account.topupBalance,
          hasPurchased: account.hasPurchased,
          trialEndsAt: account.trialEndsAt,
          subscriptionStatus: account.subscriptionStatus,
          subscriptionCurrentPeriodEnd: account.subscriptionCurrentPeriodEnd,
          razorpaySubscriptionId: account.razorpaySubscriptionId,
        },
        liveBundleGrants: grants,
        recentLedger,
      });
    }
  );

  fastify.get(
    "/admin/billing/overview",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.billing.overview",
        getMetadata: (req) => ({ days: (req.query as { days?: unknown })?.days ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = windowQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { days } = parsed.data;
      const policy = await getBillingPolicy(fastify.adminDb);
      const fixedCostUsd = numberEnv("SIMPLESURFACE_FIXED_COST_USD", 0);
      const paymentFeesUsd = numberEnv("SIMPLESURFACE_PAYMENT_FEES_USD", 0);

      const [totalsResult, providerResult, outstandingResult, revenueResult] = await Promise.all([
        fastify.adminDb.execute<TotalsRow>(sql`
          SELECT
            COALESCE(SUM(provider_cost_usd), 0)::numeric AS provider_cost_usd,
            COALESCE(SUM(customer_cost_usd), 0)::numeric AS customer_cost_usd,
            COALESCE(SUM(credits_charged), 0)::bigint AS credits_charged,
            COALESCE(SUM(CASE WHEN billable = false THEN provider_cost_usd ELSE 0 END), 0)::numeric AS nonbillable_cost_usd,
            COALESCE(SUM(CASE WHEN free_reason IN ('internal', 'internal_domain') THEN provider_cost_usd ELSE 0 END), 0)::numeric AS internal_cost_usd,
            COALESCE(SUM(CASE WHEN status IN ('failed', 'aborted') THEN provider_cost_usd ELSE 0 END), 0)::numeric AS failed_cost_usd,
            COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE created_at >= NOW() - make_interval(days => ${days})
        `),
        fastify.adminDb.execute<ProviderRow>(sql`
          SELECT
            provider,
            COALESCE(tool, operation) AS service,
            COALESCE(SUM(provider_cost_usd), 0)::numeric AS provider_cost_usd,
            COALESCE(SUM(customer_cost_usd), 0)::numeric AS customer_cost_usd,
            COALESCE(SUM(credits_charged), 0)::bigint AS credits_charged,
            COUNT(*)::bigint AS events
          FROM metered_usage_events
          WHERE created_at >= NOW() - make_interval(days => ${days})
          GROUP BY provider, service
          ORDER BY provider_cost_usd DESC
          LIMIT 20
        `),
        fastify.adminDb.execute<{ outstanding_credits: string }>(sql`
          SELECT COALESCE(SUM(balance_credits), 0)::bigint AS outstanding_credits
          FROM credit_accounts
        `),
        fastify.adminDb.execute<{ revenue_usd: string; payments: string }>(sql`
          SELECT
            COALESCE(SUM(
              CASE
                WHEN currency = 'USD' THEN amount_minor / 100.0
                WHEN currency = 'INR' THEN amount_minor / 100.0 / ${usdInrRate()}
                ELSE 0
              END
            ), 0)::numeric AS revenue_usd,
            COUNT(*)::bigint AS payments
          FROM payments
          WHERE status = 'paid'
            AND updated_at >= NOW() - make_interval(days => ${days})
        `),
      ]);

      const totals = unwrapRows<TotalsRow>(totalsResult)[0] ?? emptyTotals();
      const outstanding = Number(
        unwrapRows<{ outstanding_credits: string }>(outstandingResult)[0]?.outstanding_credits ?? 0
      );
      const revenue = unwrapRows<{ revenue_usd: string; payments: string }>(revenueResult)[0];
      const revenueUsd = round2(Number(revenue?.revenue_usd ?? 0));
      const providerCogsUsd = round2(Number(totals.provider_cost_usd));
      const netMarginUsd = round2(revenueUsd - providerCogsUsd - fixedCostUsd - paymentFeesUsd);

      return {
        days,
        settings: policy,
        totals: {
          revenueUsd,
          providerCogsUsd,
          customerCostUsd: round2(Number(totals.customer_cost_usd)),
          creditsCharged: Number(totals.credits_charged),
          internalCogsUsd: round2(Number(totals.internal_cost_usd)),
          nonbillableCogsUsd: round2(Number(totals.nonbillable_cost_usd)),
          failedRunCogsUsd: round2(Number(totals.failed_cost_usd)),
          fixedCostUsd,
          paymentFeesUsd,
          grossMarginUsd: round2(revenueUsd - providerCogsUsd),
          netMarginUsd,
          outstandingCredits: outstanding,
          outstandingCreditLiabilityUsd: round2(outstanding * policy.creditValueUsd),
          events: Number(totals.events),
          payments: Number(revenue?.payments ?? 0),
        },
        byProvider: unwrapRows<ProviderRow>(providerResult).map((row) => ({
          provider: row.provider,
          service: row.service,
          providerCostUsd: round2(Number(row.provider_cost_usd)),
          customerCostUsd: round2(Number(row.customer_cost_usd)),
          creditsCharged: Number(row.credits_charged),
          events: Number(row.events),
        })),
      };
    }
  );

  fastify.get(
    "/admin/billing/usage",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.billing.usage",
        getMetadata: (req) => req.query as Record<string, unknown>,
      }),
    },
    async (request, reply) => {
      const parsed = usageQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { days, provider, status, userId, limit } = parsed.data;

      const rows = await fastify.adminDb.execute<UsageRow>(sql`
        SELECT
          mue.id,
          mue.created_at,
          mue.user_id,
          u.email,
          mue.workspace_id,
          mue.moe_run_id,
          mue.provider,
          mue.model,
          mue.tool,
          mue.operation,
          mue.status,
          mue.billable,
          mue.free_reason,
          mue.provider_cost_usd,
          mue.customer_cost_usd,
          mue.credits_charged,
          mue.settled_ledger_id
        FROM metered_usage_events mue
        LEFT JOIN users u ON u.id = mue.user_id
        WHERE mue.created_at >= NOW() - make_interval(days => ${days})
          AND (${provider ?? null}::text IS NULL OR mue.provider = ${provider ?? null})
          AND (${status ?? null}::text IS NULL OR mue.status = ${status ?? null})
          AND (${userId ?? null}::uuid IS NULL OR mue.user_id = ${userId ?? null})
        ORDER BY mue.created_at DESC
        LIMIT ${limit}
      `);

      return {
        days,
        events: unwrapRows<UsageRow>(rows).map((row) => ({
          id: row.id,
          createdAt: row.created_at,
          userId: row.user_id,
          email: row.email,
          workspaceId: row.workspace_id,
          moeRunId: row.moe_run_id,
          provider: row.provider,
          model: row.model,
          tool: row.tool,
          operation: row.operation,
          status: row.status,
          billable: row.billable,
          freeReason: row.free_reason,
          providerCostUsd: Number(row.provider_cost_usd),
          customerCostUsd: Number(row.customer_cost_usd),
          creditsCharged: Number(row.credits_charged),
          settled: row.settled_ledger_id !== null,
        })),
      };
    }
  );

  fastify.get(
    "/admin/billing/reconciliation",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.billing.reconciliation",
        getMetadata: (req) => ({ days: (req.query as { days?: unknown })?.days ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = windowQuerySchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { days } = parsed.data;

      const rows = await fastify.adminDb.execute<ReconciliationRow>(sql`
        SELECT 'unsettled_billable_events' AS check_name, COUNT(*)::bigint AS count
        FROM metered_usage_events
        WHERE created_at >= NOW() - make_interval(days => ${days})
          AND billable = true
          AND status = 'succeeded'
          AND settled_ledger_id IS NULL
        UNION ALL
        SELECT 'zero_cost_succeeded_events' AS check_name, COUNT(*)::bigint AS count
        FROM metered_usage_events
        WHERE created_at >= NOW() - make_interval(days => ${days})
          AND status = 'succeeded'
          AND provider_cost_usd = 0
        UNION ALL
        SELECT 'negative_credit_balances' AS check_name, COUNT(*)::bigint AS count
        FROM credit_accounts
        WHERE balance_credits < 0
        UNION ALL
        SELECT 'failed_or_aborted_cogs' AS check_name, COUNT(*)::bigint AS count
        FROM metered_usage_events
        WHERE created_at >= NOW() - make_interval(days => ${days})
          AND status IN ('failed', 'aborted')
          AND provider_cost_usd > 0
        UNION ALL
        SELECT 'internal_cogs' AS check_name, COUNT(*)::bigint AS count
        FROM metered_usage_events
        WHERE created_at >= NOW() - make_interval(days => ${days})
          AND free_reason IN ('internal', 'internal_domain')
      `);

      return {
        days,
        checks: unwrapRows<ReconciliationRow>(rows).map((row) => ({
          check: row.check_name,
          count: Number(row.count),
          ok:
            Number(row.count) === 0 ||
            row.check_name === "failed_or_aborted_cogs" ||
            row.check_name === "internal_cogs",
        })),
      };
    }
  );
}

type TotalsRow = {
  provider_cost_usd: string;
  customer_cost_usd: string;
  credits_charged: string;
  nonbillable_cost_usd: string;
  internal_cost_usd: string;
  failed_cost_usd: string;
  events: string;
};

type ProviderRow = {
  provider: string;
  service: string;
  provider_cost_usd: string;
  customer_cost_usd: string;
  credits_charged: string;
  events: string;
};

type UsageRow = {
  id: string;
  created_at: string;
  user_id: string | null;
  email: string | null;
  workspace_id: string | null;
  moe_run_id: string | null;
  provider: string;
  model: string | null;
  tool: string | null;
  operation: string;
  status: string;
  billable: boolean;
  free_reason: string | null;
  provider_cost_usd: string;
  customer_cost_usd: string;
  credits_charged: string;
  settled_ledger_id: string | null;
};

type ReconciliationRow = {
  check_name: string;
  count: string;
};

function emptyTotals(): TotalsRow {
  return {
    provider_cost_usd: "0",
    customer_cost_usd: "0",
    credits_charged: "0",
    nonbillable_cost_usd: "0",
    internal_cost_usd: "0",
    failed_cost_usd: "0",
    events: "0",
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function usdInrRate(): number {
  const value = Number(process.env.USD_INR_RATE);
  return Number.isFinite(value) && value > 0 ? value : 83;
}

function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
