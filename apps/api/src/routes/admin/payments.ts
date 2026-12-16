/**
 * Admin payments analytics — the cockpit "Payments" tile.
 *
 * GET /admin/payments?days=N
 *
 * Read-only view of RazorPay top-up activity from the `payments` table
 * (the durable record of every top-up attempt). Distinct from the
 * Profitability tile (revenue − inference COGS = margin): this is the
 * payments operator's view — conversion, who's buying, and the gateway
 * config state.
 *
 *   - Revenue: `payments` rows with status='paid', bucketed by
 *     `updated_at` (the webhook flips status→paid + stamps updated_at).
 *     Reported per-currency (raw INR + USD, no fabricated FX) AND as a
 *     single USD-equivalent using a DISCLOSED rate (env `USD_INR_RATE`,
 *     default 83, returned as `usdInrRate`) — same honesty posture as
 *     profitability.ts.
 *   - Conversion: of top-ups INITIATED in the window (a created_at
 *     cohort), how many reached status='paid'. Computed entirely from the
 *     created_at status breakdown so numerator and denominator share one
 *     basis (can never exceed 100%). NOT mixed with the updated_at paid
 *     count used for the revenue KPIs.
 *   - Top buyers: paid top-ups grouped by user, ranked by credits bought
 *     (currency-agnostic, so no FX needed for the ranking).
 *   - Gateway: config state only — whether RAZORPAY_KEY_ID/SECRET and the
 *     webhook secret are present (booleans, NEVER the values) + the
 *     top-up pack catalogue.
 *
 * Every query filters `kind='topup'` so the metrics stay accurate to the
 * tile's "top-ups" label even if a `kind='subscription'` row is ever
 * written (subscriptions aren't fulfilled today — this keeps the claim
 * self-enforcing rather than dependent on no subscription path shipping).
 *
 * Infra posture mirrors profitability.ts/usage.ts: `requirePlatformAdmin`
 * gate + audit row; reads via `fastify.adminDb` (BYPASSRLS) because
 * payments are tenant-scoped and a platform admin has no per-request
 * user/org scope to bind RLS to.
 */

import { z } from "zod";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { getRazorpayConfig, TOPUP_PRICING } from "../../lib/payments/razorpay.js";

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(90),
});

/** Disclosed INR→USD rate. Configurable; defaults to a directional 83. Also used by overview.ts. */
export function usdInrRate(): number {
  const raw = Number(process.env.USD_INR_RATE);
  return Number.isFinite(raw) && raw > 0 ? raw : 83;
}

// `type` (not `interface`) so the row shapes satisfy drizzle's
// `execute<T extends Record<string, unknown>>` index-signature constraint.
type PaidTotalsRow = {
  usd_minor: string;
  inr_minor: string;
  credits: string;
  paid: string;
};
type StatusRow = { status: string; n: string };
type PaidDayRow = {
  date: string;
  payments: string;
  credits: string;
  usd_minor: string;
  inr_minor: string;
};
type BuyerRow = {
  user_id: string;
  email: string;
  name: string | null;
  payments: string;
  credits: string;
  usd_minor: string;
  inr_minor: string;
};

export default async function adminPaymentsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/payments",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.payments.view",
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

      const [totalsRows, statusRows, dayRows, buyerRows] = await Promise.all([
        // Paid revenue + credits, split by currency. The currency CASE only
        // buckets INR/USD — safe because the order path constrains currency
        // to z.enum(['INR','USD']) at write time (routes/payments/index.ts).
        fastify.adminDb.execute<PaidTotalsRow>(sql`
          SELECT
            COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount_minor ELSE 0 END), 0)::bigint AS usd_minor,
            COALESCE(SUM(CASE WHEN currency = 'INR' THEN amount_minor ELSE 0 END), 0)::bigint AS inr_minor,
            COALESCE(SUM(credits), 0)::bigint AS credits,
            COUNT(*)::bigint AS paid
          FROM payments
          WHERE status = 'paid'
            AND kind = 'topup'
            AND updated_at >= NOW() - make_interval(days => ${days})
        `),
        // Conversion cohort: status breakdown over top-ups INITIATED in the
        // window (created_at basis).
        fastify.adminDb.execute<StatusRow>(sql`
          SELECT status, COUNT(*)::bigint AS n
          FROM payments
          WHERE kind = 'topup'
            AND created_at >= NOW() - make_interval(days => ${days})
          GROUP BY status
        `),
        // Daily paid series, newest first.
        fastify.adminDb.execute<PaidDayRow>(sql`
          SELECT
            to_char(date_trunc('day', updated_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS date,
            COUNT(*)::bigint AS payments,
            COALESCE(SUM(credits), 0)::bigint AS credits,
            COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount_minor ELSE 0 END), 0)::bigint AS usd_minor,
            COALESCE(SUM(CASE WHEN currency = 'INR' THEN amount_minor ELSE 0 END), 0)::bigint AS inr_minor
          FROM payments
          WHERE status = 'paid'
            AND kind = 'topup'
            AND updated_at >= NOW() - make_interval(days => ${days})
          GROUP BY date
          ORDER BY date DESC
        `),
        // Top buyers by credits purchased (currency-agnostic ranking).
        fastify.adminDb.execute<BuyerRow>(sql`
          SELECT
            u.id AS user_id, u.email, u.name,
            COUNT(*)::bigint AS payments,
            COALESCE(SUM(p.credits), 0)::bigint AS credits,
            COALESCE(SUM(CASE WHEN p.currency = 'USD' THEN p.amount_minor ELSE 0 END), 0)::bigint AS usd_minor,
            COALESCE(SUM(CASE WHEN p.currency = 'INR' THEN p.amount_minor ELSE 0 END), 0)::bigint AS inr_minor
          FROM payments p
          JOIN users u ON u.id = p.user_id
          WHERE p.status = 'paid'
            AND p.kind = 'topup'
            AND p.updated_at >= NOW() - make_interval(days => ${days})
          GROUP BY u.id, u.email, u.name
          ORDER BY credits DESC
          LIMIT 10
        `),
      ]);

      const totals = unwrapRows<PaidTotalsRow>(totalsRows)[0];
      const usdMajor = totals ? Number(totals.usd_minor) / 100 : 0;
      const inrMajor = totals ? Number(totals.inr_minor) / 100 : 0;

      const statusCounts = { created: 0, paid: 0, failed: 0 };
      let initiatedTotal = 0;
      for (const r of unwrapRows<StatusRow>(statusRows)) {
        const n = Number(r.n);
        initiatedTotal += n;
        if (r.status === "created" || r.status === "paid" || r.status === "failed") {
          statusCounts[r.status] = n;
        }
      }
      // Conversion: cohort rate over in-window initiations (created_at basis,
      // both operands from the same query) — internally consistent, ≤ 100%.
      const conversionPct =
        initiatedTotal > 0 ? round2((statusCounts.paid / initiatedTotal) * 100) : null;

      const dailySeries = unwrapRows<PaidDayRow>(dayRows).map((d) => ({
        date: d.date,
        payments: Number(d.payments),
        credits: Number(d.credits),
        usd: round2(Number(d.usd_minor) / 100),
        inr: round2(Number(d.inr_minor) / 100),
      }));

      const topBuyers = unwrapRows<BuyerRow>(buyerRows).map((b) => ({
        userId: b.user_id,
        email: b.email,
        name: b.name,
        payments: Number(b.payments),
        credits: Number(b.credits),
        usd: round2(Number(b.usd_minor) / 100),
        inr: round2(Number(b.inr_minor) / 100),
      }));

      const cfg = getRazorpayConfig();

      return {
        days,
        usdInrRate: rate,
        gateway: {
          configured: cfg !== null,
          webhookConfigured: cfg?.webhookSecret != null,
          packs: Object.entries(TOPUP_PRICING).map(([id, p]) => ({
            id,
            credits: p.credits,
            inrMinor: p.amountMinor.INR,
            usdMinor: p.amountMinor.USD,
          })),
        },
        totals: {
          revenueByCurrency: { USD: round2(usdMajor), INR: round2(inrMajor) },
          revenueUsdEquiv: round2(usdMajor + inrMajor / rate),
          creditsSold: totals ? Number(totals.credits) : 0,
          // Paid IN this window (updated_at) — pairs with revenue/credits.
          paidPayments: totals ? Number(totals.paid) : 0,
          // Initiated IN this window (created_at) — the conversion cohort.
          initiatedPayments: initiatedTotal,
          statusCounts,
          conversionPct,
        },
        dailySeries,
        topBuyers,
      };
    }
  );
}

/* ── helpers (mirror profitability.ts/usage.ts) ─────────────────── */

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}
