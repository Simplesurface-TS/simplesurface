/**
 * Org Console API — PR2 (enterprise-readiness, client-facing org
 * management). Routes under `/org/*` for the customer-facing
 * organization admin surface (`/organization` in the web app).
 *
 * Authorization model (do not "improve" this by gating on
 * `org_memberships` — see the note in `routes/webhooks/clerk.ts`):
 *   - Org context + membership come from the verified Clerk JWT via
 *     `request.authUser.activeOrgId` / `activeOrgRole` — never from a
 *     client-supplied org id, and never from the `org_memberships`
 *     mirror (that table is an enumeration convenience only).
 *   - `requireOrgContext` below is the single gate: 404s (never 403,
 *     so a personal-org user or a stranger org id can't learn an org
 *     exists) unless the caller's active org is a real, non-personal
 *     org they belong to.
 *   - `requireAdmin` layers an additional 403 for admin-only actions
 *     once org membership itself is established.
 *
 * Data-access note: every org-wide read here (the member roster, the
 * org-wide spend series) spans EVERY member of the org, not just the
 * caller — per-user RLS cannot scope that, so these handlers use
 * `fastify.adminDb` (BYPASSRLS), scoped in code by the org id taken
 * from the verified JWT. See the eslint.config.mjs allowlist entry
 * for this directory for the same justification.
 *
 * Pooled-by-default: a member with no `org_seat_caps` row draws freely
 * from the org pool (`monthlyCap: null`). A cap is something an admin
 * deliberately sets; clearing one (`PUT .../cap` with `monthlyCap:
 * null`) deletes the row and returns the member to pooled — see
 * `lib/credits/org.ts`'s `clearSeatCap` doc comment for why that's a
 * DELETE and not a null value (the column is NOT NULL).
 */
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { creditAccounts, orgMemberships, orgSeatCaps, orgs, users } from "../../db/schema.js";
import { resolveBillingAccountId } from "../../lib/credits/ledger.js";
import { listOrgAdminNames, loadRealCompany } from "../../lib/credits/org-billing.js";
import {
  clearSeatCap,
  currentCycleStart,
  getOrgCycleSpend,
  getSeatCap,
  setSeatCap,
} from "../../lib/credits/org.js";

/**
 * postgres-js returns `Result<T>` (array-like); newer drizzle wraps it
 * in `.rows`. Normalise so route code reads a plain `T[]` regardless
 * of driver version — same helper as every admin route in this repo
 * (kept file-local rather than shared, matching that convention).
 */
function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as T[];
  }
  return [];
}

interface OrgContext {
  orgId: string;
  role: "admin" | "member";
}

/**
 * The single visibility gate for the whole console. 404s (never a
 * disabled/empty page, never a 403 that would confirm an org exists)
 * unless the caller's active org is a real, non-personal org.
 */
async function requireOrgContext(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply
): Promise<OrgContext | null> {
  const orgId = request.authUser!.activeOrgId;
  if (!orgId) {
    reply.status(404).send({ error: "no_organization" });
    return null;
  }
  const [orgRow] = await fastify.adminDb
    .select({ isPersonal: orgs.isPersonal })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1);
  if (!orgRow || orgRow.isPersonal) {
    reply.status(404).send({ error: "no_organization" });
    return null;
  }
  // 11 Nov: a solo analyst whose workspace org was never marked personal has no company to manage, and the console
  // would offer them "Set up your company's balance". Shown only for a real company (two or more people,
  // org-billing.ts `loadRealCompany`) or an org that already has its shared pool, so a firm always sees its own
  // balance. This only ever hides the console; membership itself still comes from the verified sign-in.
  if (
    !(await resolveOrgAccountId(fastify, request.authUser!.id, orgId)) &&
    !(await loadRealCompany(fastify.adminDb, orgId, request.authUser!.id))
  ) {
    reply.status(404).send({ error: "no_organization" });
    return null;
  }
  const role: "admin" | "member" = request.authUser!.activeOrgRole === "admin" ? "admin" : "member";
  return { orgId, role };
}

function requireAdmin(ctx: OrgContext, reply: FastifyReply): boolean {
  if (ctx.role !== "admin") {
    reply.status(403).send({ error: "admin_required" });
    return false;
  }
  return true;
}

/** The org's credit account id, or null if it doesn't have an org-plan account yet. */
async function resolveOrgAccountId(
  fastify: FastifyInstance,
  userId: string,
  orgId: string
): Promise<string | null> {
  const billingAccount = await resolveBillingAccountId(fastify.adminDb, { userId, orgId });
  return billingAccount && billingAccount.ownerType === "org" ? billingAccount.accountId : null;
}

const MEMBER_SORT_KEYS = ["name", "email", "role", "creditsUsedThisMonth", "monthlyCap"] as const;
type MemberSortKey = (typeof MEMBER_SORT_KEYS)[number];

export default async function orgRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /org/summary — the Overview tab. Pool balance, plan,
   * month-to-date spend, seat count, 30-day spend series. Visible to
   * ANY org member (admin or plain member) — these are aggregate,
   * org-wide totals, not another member's individually attributed
   * figures, so they don't cross the "not other people's numbers" line.
   */
  fastify.get("/org/summary", async (request, reply) => {
    const ctx = await requireOrgContext(fastify, request, reply);
    if (!ctx) return;
    const { orgId, role } = ctx;
    const userId = request.authUser!.id;

    const [orgRow] = await fastify.adminDb
      .select({ name: orgs.name, plan: orgs.plan, clerkOrgId: orgs.clerkOrgId })
      .from(orgs)
      .where(eq(orgs.id, orgId))
      .limit(1);

    const accountId = await resolveOrgAccountId(fastify, userId, orgId);

    let poolBalance = 0;
    let monthToDateSpend = 0;
    let spendSeries: Array<{ date: string; credits: number }> = [];

    if (accountId) {
      const cycleStart = currentCycleStart();
      const [acctRows, mtdRows, seriesRows] = await Promise.all([
        fastify.adminDb
          .select({ balance: creditAccounts.balanceCredits })
          .from(creditAccounts)
          .where(eq(creditAccounts.id, accountId))
          .limit(1),
        // Fix-round §0 — the actual root cause of the two real 500s
        // (confirmed via `gh run view --job <id> --log` on the failed
        // CI run once the §0 error-surfacing fix made it visible). A
        // raw JS `Date` interpolated straight into a drizzle `sql`
        // template that goes through `.execute()` crashes postgres-js's
        // parameter binder: `TypeError: The "string" argument must be
        // of type string or an instance of Buffer or ArrayBuffer.
        // Received an instance of Date` (drizzle's query BUILDER, e.g.
        // `.where(gte(col, cycleStart))`, handles this fine — it knows
        // the column's type; a hand-written template doesn't). Always
        // `.toISOString()` a Date before interpolating it here.
        fastify.adminDb.execute<{ spent: string }>(sql`
          SELECT COALESCE(-SUM(credits), 0) AS spent
          FROM credit_ledger
          WHERE account_id = ${accountId} AND kind = 'debit' AND created_at >= ${cycleStart.toISOString()}
        `),
        fastify.adminDb.execute<{ date: string; credits: string }>(sql`
          SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date,
                 COALESCE(-SUM(credits), 0) AS credits
          FROM credit_ledger
          WHERE account_id = ${accountId} AND kind = 'debit'
            AND created_at >= NOW() - make_interval(days => 30)
          GROUP BY date
          ORDER BY date ASC
        `),
      ]);
      poolBalance = acctRows[0]?.balance ?? 0;
      monthToDateSpend = Number(unwrapRows<{ spent: string }>(mtdRows)[0]?.spent ?? 0);
      spendSeries = unwrapRows<{ date: string; credits: string }>(seriesRows).map((r) => ({
        date: r.date,
        credits: Number(r.credits),
      }));
    }

    // Seats in use = the org's members. They come from the webhook-fed membership mirror, which can miss people (a
    // webhook that never arrived, or an org made before the mirror existed): staging showed "0" to the admin looking
    // at it (smoke P5). The caller is a member by definition (verified sign-in), so they always count.
    const [seatCountRow] = await fastify.adminDb
      .select({
        count: sql<string>`COUNT(*)::bigint`,
        callerListed: sql<boolean>`COALESCE(BOOL_OR(${orgMemberships.userId} = ${userId}), false)`,
      })
      .from(orgMemberships)
      .where(eq(orgMemberships.orgId, orgId));

    return {
      role,
      // An org whose name never arrived (the auth plugin's placeholder carries the Clerk id as its name) has no
      // name to show: "" and the page says "Your company", never "org_2abc…".
      orgName: orgRow && orgRow.name !== orgRow.clerkOrgId ? orgRow.name : "",
      plan: orgRow?.plan ?? "org",
      poolBalance,
      monthToDateSpend,
      seatsUsed: Number(seatCountRow?.count ?? 0) + (seatCountRow?.callerListed ? 0 : 1),
      // Launch A-N5: whether the company's shared balance exists yet (a $0 pool and no pool both read 0 above), so
      // an admin is offered "Set up your company's balance" rather than a dead $0.00; and, for a member, which
      // admin to ask. Display names only; authorization stays on the JWT role.
      poolSetUp: accountId !== null,
      admins: role === "admin" ? [] : await listOrgAdminNames(fastify.adminDb, orgId),
      // PR3 fills this in from the storage rollup; the slot is left
      // here so Overview doesn't need a response-shape change later.
      storageUsedBytes: null as number | null,
      spendSeries,
    };
  });

  /**
   * GET /org/members — the Members tab. Admin only: this is exactly
   * "other members' figures", which a plain member must not read.
   * Sortable + searchable (name/email) — required at the ~100-row
   * scale this customer sits at.
   */
  fastify.get<{ Querystring: { sort?: string; dir?: string; q?: string } }>(
    "/org/members",
    async (request, reply) => {
      const ctx = await requireOrgContext(fastify, request, reply);
      if (!ctx) return;
      if (!requireAdmin(ctx, reply)) return;
      const { orgId } = ctx;
      const userId = request.authUser!.id;

      const accountId = await resolveOrgAccountId(fastify, userId, orgId);
      const cycleStart = currentCycleStart();

      const [memberRows, capRows, spendResult] = await Promise.all([
        fastify.adminDb
          .select({
            userId: orgMemberships.userId,
            role: orgMemberships.role,
            name: users.name,
            email: users.email,
          })
          .from(orgMemberships)
          .innerJoin(users, eq(users.id, orgMemberships.userId))
          .where(eq(orgMemberships.orgId, orgId)),
        fastify.adminDb
          .select({ userId: orgSeatCaps.userId, cap: orgSeatCaps.monthlyCapCredits })
          .from(orgSeatCaps)
          .where(eq(orgSeatCaps.orgId, orgId)),
        accountId
          ? // Fix-round §0 — see GET /org/summary's identical fix above
            // for why `cycleStart` must be `.toISOString()`'d here.
            fastify.adminDb.execute<{ spent_by_user_id: string; spent: string }>(sql`
              SELECT spent_by_user_id, COALESCE(-SUM(credits), 0) AS spent
              FROM credit_ledger
              WHERE account_id = ${accountId} AND kind = 'debit'
                AND created_at >= ${cycleStart.toISOString()} AND spent_by_user_id IS NOT NULL
              GROUP BY spent_by_user_id
            `)
          : Promise.resolve([]),
      ]);

      const capByUser = new Map(capRows.map((r) => [r.userId, r.cap]));
      const spendByUser = new Map(
        unwrapRows<{ spent_by_user_id: string; spent: string }>(spendResult).map((r) => [
          r.spent_by_user_id,
          Number(r.spent),
        ])
      );

      const needle = request.query.q?.trim().toLowerCase();
      let members = memberRows
        .filter((m) => {
          if (!needle) return true;
          return m.name.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle);
        })
        .map((m) => ({
          userId: m.userId,
          name: m.name,
          email: m.email,
          role: m.role,
          creditsUsedThisMonth: spendByUser.get(m.userId) ?? 0,
          monthlyCap: capByUser.get(m.userId) ?? null,
        }));

      const sortKey: MemberSortKey = (MEMBER_SORT_KEYS as readonly string[]).includes(
        request.query.sort ?? ""
      )
        ? (request.query.sort as MemberSortKey)
        : "name";
      const dir = request.query.dir === "desc" ? -1 : 1;

      members = [...members].sort((a, b) => {
        const av = a[sortKey];
        const bv = b[sortKey];
        if (av === null || bv === null) {
          // Nulls (no cap set) sort last regardless of direction — an
          // admin scanning caps wants set values grouped together.
          if (av === bv) return 0;
          return av === null ? 1 : -1;
        }
        if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
        return String(av).localeCompare(String(bv)) * dir;
      });

      return { members };
    }
  );

  /**
   * GET /org/me — a member's own pool balance, cap, and consumption.
   * Safe for a non-admin: every figure is the caller's own.
   */
  fastify.get("/org/me", async (request, reply) => {
    const ctx = await requireOrgContext(fastify, request, reply);
    if (!ctx) return;
    const { orgId } = ctx;
    const userId = request.authUser!.id;

    const accountId = await resolveOrgAccountId(fastify, userId, orgId);
    const [cap, creditsUsedThisMonth, poolBalanceRows] = await Promise.all([
      getSeatCap(fastify.adminDb, { orgId, userId }),
      accountId ? getOrgCycleSpend(fastify.adminDb, { accountId, userId }) : Promise.resolve(0),
      accountId
        ? fastify.adminDb
            .select({ balance: creditAccounts.balanceCredits })
            .from(creditAccounts)
            .where(eq(creditAccounts.id, accountId))
            .limit(1)
        : Promise.resolve([]),
    ]);

    return {
      poolBalance: poolBalanceRows[0]?.balance ?? 0,
      monthlyCap: cap,
      creditsUsedThisMonth,
    };
  });

  const capBodySchema = z.object({ monthlyCap: z.number().int().min(0).nullable() }).strict();

  /**
   * PUT /org/members/:userId/cap — admin only. A thin, authorized
   * wrapper over `setSeatCap`/`clearSeatCap` (`lib/credits/org.ts`),
   * the exact tables/columns the enforcement pre-check already reads —
   * this route does not touch `enforcement.ts`. `monthlyCap: null`
   * clears the cap (back to pooled); `0` blocks the member entirely —
   * the two must never be conflated.
   */
  fastify.put<{ Params: { userId: string } }>(
    "/org/members/:userId/cap",
    async (request, reply) => {
      const ctx = await requireOrgContext(fastify, request, reply);
      if (!ctx) return;
      if (!requireAdmin(ctx, reply)) return;
      const { orgId } = ctx;
      const targetUserId = request.params.userId;

      const parsed = capBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        reply.status(400).send({ error: "invalid_body" });
        return;
      }
      const { monthlyCap } = parsed.data;

      // Confirm the target is actually a member of THIS org before
      // writing anything — never let a cap land on an arbitrary userId
      // just because the caller is an admin of some org.
      const [membership] = await fastify.adminDb
        .select({ userId: orgMemberships.userId })
        .from(orgMemberships)
        .where(and(eq(orgMemberships.orgId, orgId), eq(orgMemberships.userId, targetUserId)))
        .limit(1);
      if (!membership) {
        reply.status(404).send({ error: "member_not_found" });
        return;
      }

      if (monthlyCap === null) {
        await clearSeatCap(fastify.adminDb, { orgId, userId: targetUserId });
      } else {
        await setSeatCap(fastify.adminDb, { orgId, userId: targetUserId, monthlyCap });
      }
      const cap = await getSeatCap(fastify.adminDb, { orgId, userId: targetUserId });
      return { userId: targetUserId, monthlyCap: cap };
    }
  );

  /**
   * GET /org/usage — the Usage tab. Org-wide spend series over a
   * requested window (default 30, max 90 days). Aggregate only (no
   * per-member breakdown — that's the Members table), so it's safe
   * for any org member, not just admins.
   */
  fastify.get<{ Querystring: { days?: string } }>("/org/usage", async (request, reply) => {
    const ctx = await requireOrgContext(fastify, request, reply);
    if (!ctx) return;
    const { orgId } = ctx;
    const userId = request.authUser!.id;

    const accountId = await resolveOrgAccountId(fastify, userId, orgId);
    if (!accountId) return { series: [] };

    const rawDays = Number(request.query.days);
    const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, Math.trunc(rawDays))) : 30;

    const rows = await fastify.adminDb.execute<{ date: string; credits: string }>(sql`
      SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date,
             COALESCE(-SUM(credits), 0) AS credits
      FROM credit_ledger
      WHERE account_id = ${accountId} AND kind = 'debit'
        AND created_at >= NOW() - make_interval(days => ${days})
      GROUP BY date
      ORDER BY date ASC
    `);

    return {
      series: unwrapRows<{ date: string; credits: string }>(rows).map((r) => ({
        date: r.date,
        credits: Number(r.credits),
      })),
    };
  });
}
