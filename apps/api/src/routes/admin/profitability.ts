/**
 * Admin profitability analytics — Phase 7 (longitudinal margin).
 *
 * GET /admin/profitability?days=N
 *
 * The founder's longitudinal view of unit economics: REVENUE (paid
 * payments) − COGS (real inference cost) = gross margin, as a daily
 * series + window totals.
 *
 *   - Revenue: `payments` rows with status='paid'. Realized on the
 *     paid transition, so we bucket by `updated_at` (the webhook flips
 *     status→paid + stamps updated_at). Reported BOTH per-currency
 *     (raw INR + USD, no fabricated FX) AND as a single USD-equivalent
 *     so margin is computable against USD COGS.
 *   - COGS: `metered_usage_events.provider_cost_usd` — the LIVE real
 *     provider cost per tool call, bucketed by `created_at`. This is the
 *     post-cutover source of truth (same table `/admin/inference-costs`
 *     and the billing overview read). The old `skill_runs.cost_usd` rollup
 *     is DEAD — the Studio executor that wrote it was deleted, so every
 *     status stopped writing it and COGS read ~$0 (margin ~100% fiction).
 *     `billable` is NOT filtered: a free/comped call still cost us real
 *     money, and COGS is "what we spent", not "what we billed". `runs` is
 *     DISTINCT run id (moe_run_id ?? legacy_skill_run_id ?? event id) so
 *     cost-per-run stays meaningful across many events per run.
 *   - FX: INR→USD uses a DISCLOSED, configurable rate (env
 *     `USD_INR_RATE`, default 83). The rate is returned in the payload
 *     (`usdInrRate`) so the USD-equivalent is transparent, never a
 *     hidden conversion. RazorPay is INR-primary; most revenue is INR.
 *   - Outstanding credits: SUM(balance_credits) across all accounts —
 *     the unredeemed-credit liability (granted-but-not-yet-spent), a
 *     deferred-COGS overhang the founder watches alongside margin.
 *
 * Same infra posture as usage.ts: `requirePlatformAdmin` gate + audit
 * row, reads via `fastify.adminDb` (BYPASSRLS) because payments +
 * metered_usage_events + credit_accounts are tenant-scoped and an admin
 * observing platform-wide has no per-request user/org scope to bind.
 *
 * Window capped at 365 days: profitability is a quarter/year view, and
 * payments + metered_usage_events are the durable records (no rollup
 * worker yet — at current volumes the aggregates run in single-digit ms).
 */

import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { adminCostInputs } from "../../db/schema.js";

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(90),
});

const COST_INPUTS_ID = "singleton";

const costInputsBodySchema = z
  .object({
    monthlyCloudCostUsd: z.number().min(0).max(10_000_000),
    monthlyFixedCostUsd: z.number().min(0).max(10_000_000),
    variableCostPerUserUsd: z.number().min(0).max(100_000),
  })
  .strict();

/** Disclosed INR→USD rate. Configurable; defaults to a directional 83. */
function usdInrRate(): number {
  const raw = Number(process.env.USD_INR_RATE);
  return Number.isFinite(raw) && raw > 0 ? raw : 83;
}

// `type` (not `interface`) so the row shapes satisfy drizzle's
// `execute<T extends Record<string, unknown>>` constraint — type
// aliases get an implicit index signature, interfaces don't.
type RevenueDayRow = {
  date: string;
  usd_minor: string;
  inr_minor: string;
  payments: string;
};
type CogsDayRow = {
  date: string;
  cost_usd: string;
  runs: string;
};

export default async function adminProfitabilityRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/profitability",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.profitability.view",
        getMetadata: (req) => ({ days: (req.query as { days?: unknown })?.days ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query" });
      }
      const { days } = parsed.data;
      const rate = usdInrRate();

      const [
        revenueRows,
        cogsRows,
        liabilityRows,
        costInputsRows,
        totalUsersRows,
        payingUsersRows,
      ] = await Promise.all([
        // Revenue: paid payments by paid-transition day, split by currency.
        fastify.adminDb.execute<RevenueDayRow>(sql`
          SELECT
            to_char(date_trunc('day', updated_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
            COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount_minor ELSE 0 END), 0)::bigint AS usd_minor,
            COALESCE(SUM(CASE WHEN currency = 'INR' THEN amount_minor ELSE 0 END), 0)::bigint AS inr_minor,
            COUNT(*)::bigint AS payments
          FROM payments
          WHERE status = 'paid'
            AND updated_at >= NOW() - make_interval(days => ${days})
          GROUP BY date
          ORDER BY date DESC
        `),
        // COGS: LIVE real provider spend by event day, all statuses.
        // `runs` = DISTINCT run id so cost-per-run stays meaningful when a
        // single run emits many metered tool-call events.
        fastify.adminDb.execute<CogsDayRow>(sql`
          SELECT
            to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
            COALESCE(SUM(provider_cost_usd), 0)::numeric AS cost_usd,
            COUNT(DISTINCT COALESCE(moe_run_id, legacy_skill_run_id, id))::bigint AS runs
          FROM metered_usage_events
          WHERE created_at >= NOW() - make_interval(days => ${days})
          GROUP BY date
          ORDER BY date DESC
        `),
        // Outstanding (unredeemed) credit liability — current snapshot.
        fastify.adminDb.execute<{ outstanding: string }>(sql`
          SELECT COALESCE(SUM(balance_credits), 0)::bigint AS outstanding
          FROM credit_accounts
        `),
        // Admin-editable cost-by-type inputs (item D). Unseeded → zeros.
        fastify.adminDb
          .select()
          .from(adminCostInputs)
          .where(eq(adminCostInputs.id, COST_INPUTS_ID))
          .limit(1),
        // Total (non-deleted) users — the amortization denominator.
        fastify.adminDb.execute<{ count: string }>(sql`
          SELECT COUNT(*)::bigint AS count FROM users WHERE deleted_at IS NULL
        `),
        // Distinct paying users IN THIS WINDOW — the break-even denominator.
        fastify.adminDb.execute<{ count: string }>(sql`
          SELECT COUNT(DISTINCT user_id)::bigint AS count
          FROM payments
          WHERE status = 'paid' AND updated_at >= NOW() - make_interval(days => ${days})
        `),
      ]);

      const revenue = unwrapRows<RevenueDayRow>(revenueRows);
      const cogs = unwrapRows<CogsDayRow>(cogsRows);
      const liability = unwrapRows<{ outstanding: string }>(liabilityRows)[0];
      const costInputs = costInputsRows[0] ?? null;
      const totalUsers = Number(unwrapRows<{ count: string }>(totalUsersRows)[0]?.count ?? 0);
      const payingUsersInWindow = Number(
        unwrapRows<{ count: string }>(payingUsersRows)[0]?.count ?? 0
      );

      // Merge the two series into a date-keyed map → one point per day.
      const byDate = new Map<string, { revenueUsd: number; cogsUsd: number }>();
      let revenueUsdTotal = 0;
      let revenueInrMajorTotal = 0;
      let revenueUsdMajorTotal = 0;
      let paidPaymentsTotal = 0;
      let cogsUsdTotal = 0;
      let runsTotal = 0;

      for (const r of revenue) {
        const usdMajor = Number(r.usd_minor) / 100;
        const inrMajor = Number(r.inr_minor) / 100;
        const usdEquiv = usdMajor + inrMajor / rate;
        revenueUsdMajorTotal += usdMajor;
        revenueInrMajorTotal += inrMajor;
        revenueUsdTotal += usdEquiv;
        paidPaymentsTotal += Number(r.payments);
        const point = byDate.get(r.date) ?? { revenueUsd: 0, cogsUsd: 0 };
        point.revenueUsd += usdEquiv;
        byDate.set(r.date, point);
      }
      for (const c of cogs) {
        const cost = Number(c.cost_usd);
        cogsUsdTotal += cost;
        runsTotal += Number(c.runs);
        const point = byDate.get(c.date) ?? { revenueUsd: 0, cogsUsd: 0 };
        point.cogsUsd += cost;
        byDate.set(c.date, point);
      }

      const dailySeries = [...byDate.entries()]
        .map(([date, p]) => ({
          date,
          revenueUsd: round2(p.revenueUsd),
          cogsUsd: round2(p.cogsUsd),
          marginUsd: round2(p.revenueUsd - p.cogsUsd),
        }))
        .sort((a, b) => (a.date < b.date ? 1 : -1)); // newest first

      const grossMarginUsd = revenueUsdTotal - cogsUsdTotal;
      const marginPct = revenueUsdTotal > 0 ? (grossMarginUsd / revenueUsdTotal) * 100 : null;

      // Cost-by-type, amortized per user (item D, Admin.pdf Goal 2 p3).
      // `variableCostPerUserUsd` is already a per-user figure — no
      // division needed; cloud/fixed are monthly totals spread over
      // every current user. totalUsers=0 (empty platform) → null per-user
      // figures rather than a division-by-zero fake number.
      const monthlyCloudCostUsd = costInputs ? Number(costInputs.monthlyCloudCostUsd) : 0;
      const monthlyFixedCostUsd = costInputs ? Number(costInputs.monthlyFixedCostUsd) : 0;
      const variableCostPerUserUsd = costInputs ? Number(costInputs.variableCostPerUserUsd) : 0;
      const monthlyOverheadUsd = monthlyCloudCostUsd + monthlyFixedCostUsd;
      const costByType = {
        cloudUsd: monthlyCloudCostUsd,
        fixedUsd: monthlyFixedCostUsd,
        variableUsd: round2(variableCostPerUserUsd * totalUsers),
        perUser:
          totalUsers > 0
            ? {
                cloudUsd: round2(monthlyCloudCostUsd / totalUsers),
                fixedUsd: round2(monthlyFixedCostUsd / totalUsers),
                variableUsd: round2(variableCostPerUserUsd),
              }
            : null,
      };

      // Break-even (item D). Two distinct, honestly-labeled figures:
      //   - avgRevenuePerSale × N sales needed to cover monthly overhead
      //   - avgRevenuePerPayingUser × N NEW paying users needed
      // Both null when there's no revenue signal yet in this window
      // (fail honest, never a divide-by-zero fake number).
      const monthlyCostsUsd = monthlyOverheadUsd + variableCostPerUserUsd * totalUsers;
      const avgRevenuePerSaleUsd =
        paidPaymentsTotal > 0 ? revenueUsdTotal / paidPaymentsTotal : null;
      const avgRevenuePerPayingUserUsd =
        payingUsersInWindow > 0 ? revenueUsdTotal / payingUsersInWindow : null;
      const breakEven = {
        monthlyCostsUsd: round2(monthlyCostsUsd),
        avgRevenuePerSaleUsd: avgRevenuePerSaleUsd === null ? null : round2(avgRevenuePerSaleUsd),
        avgRevenuePerPayingUserUsd:
          avgRevenuePerPayingUserUsd === null ? null : round2(avgRevenuePerPayingUserUsd),
        salesNeeded:
          avgRevenuePerSaleUsd && avgRevenuePerSaleUsd > 0
            ? Math.ceil(monthlyCostsUsd / avgRevenuePerSaleUsd)
            : null,
        usersNeeded:
          avgRevenuePerPayingUserUsd && avgRevenuePerPayingUserUsd > 0
            ? Math.ceil(monthlyCostsUsd / avgRevenuePerPayingUserUsd)
            : null,
      };

      return {
        days,
        usdInrRate: rate,
        totals: {
          revenueUsd: round2(revenueUsdTotal),
          revenueByCurrency: {
            USD: round2(revenueUsdMajorTotal),
            INR: round2(revenueInrMajorTotal),
          },
          cogsUsd: round2(cogsUsdTotal),
          grossMarginUsd: round2(grossMarginUsd),
          marginPct: marginPct === null ? null : round2(marginPct),
          paidPayments: paidPaymentsTotal,
          runs: runsTotal,
          outstandingCredits: liability ? Number(liability.outstanding) : 0,
        },
        dailySeries,
        totalUsers,
        costInputs: {
          monthlyCloudCostUsd,
          monthlyFixedCostUsd,
          variableCostPerUserUsd,
          seeded: costInputs !== null,
        },
        costByType,
        breakEven,
      };
    }
  );

  // PUT /admin/profitability/cost-inputs — admin-editable break-even
  // inputs (item D). Upserts the singleton row.
  fastify.put(
    "/admin/profitability/cost-inputs",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.profitability.cost_inputs.update",
        getMetadata: (req) => ({ body: req.body }),
      }),
    },
    async (request, reply) => {
      const parsed = costInputsBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_body", detail: parsed.error.flatten() });
      }
      const adminId = request.authUser!.id;
      const { monthlyCloudCostUsd, monthlyFixedCostUsd, variableCostPerUserUsd } = parsed.data;

      const [row] = await fastify.adminDb
        .insert(adminCostInputs)
        .values({
          id: COST_INPUTS_ID,
          monthlyCloudCostUsd: monthlyCloudCostUsd.toFixed(2),
          monthlyFixedCostUsd: monthlyFixedCostUsd.toFixed(2),
          variableCostPerUserUsd: variableCostPerUserUsd.toFixed(2),
          updatedByUserId: adminId,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: adminCostInputs.id,
          set: {
            monthlyCloudCostUsd: monthlyCloudCostUsd.toFixed(2),
            monthlyFixedCostUsd: monthlyFixedCostUsd.toFixed(2),
            variableCostPerUserUsd: variableCostPerUserUsd.toFixed(2),
            updatedByUserId: adminId,
            updatedAt: new Date(),
          },
        })
        .returning();

      return reply.send({
        monthlyCloudCostUsd: Number(row.monthlyCloudCostUsd),
        monthlyFixedCostUsd: Number(row.monthlyFixedCostUsd),
        variableCostPerUserUsd: Number(row.variableCostPerUserUsd),
        seeded: true,
      });
    }
  );
}

/* ── helpers ───────────────────────────────────────────────── */

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * postgres-js returns an array-like; newer drizzle wraps it in `.rows`.
 * Normalise so callers read a plain `T[]` regardless of driver version.
 * (Mirrors the helper in usage.ts.)
 */
function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
