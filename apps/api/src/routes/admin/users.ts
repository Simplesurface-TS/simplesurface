/**
 * Admin users endpoints — Sprint 19 (Admin role) PR 2; the person page's actions — A3, 28 Oct.
 *
 * GET  /admin/users                              list every user with tenant context + activity
 * GET  /admin/users/cohort.csv                   the GTM cohort CSV (joined in a date range, with their firsts)
 * GET  /admin/users/:userId                      one person: money (balance, payments, ledger), chats, memberships
 * POST /admin/users/:userId/balance              add dollars to their balance, with a required reason
 * POST /admin/users/:userId/runs/:runId/stop     stop one of their running chats
 * POST /admin/users/:userId/publish-permission   give or take the "can publish Moe content" permission
 *
 * Make/Remove admin (PATCH /admin/users/:id/role) and Erase (POST /admin/users/:id/erase) live in
 * routes/admin/index.ts; See as this user is routes/admin/impersonate.ts. Refunds are done in the Razorpay
 * dashboard: this page only adds balance back.
 *
 * These supersede the legacy GET /admin/users in
 * apps/api/src/routes/admin/index.ts. The legacy endpoint used the
 * pre-Sprint-19 per-handler `requireAdmin()` pattern and returned a
 * narrower shape (no tenant, no last-active). It had no frontend
 * consumers, so we remove it in this PR — the new shape is the only
 * `GET /admin/users` going forward.
 *
 * Every route uses `requirePlatformAdmin` (Sprint 19 PR 1): the writes and the sensitive person read get an audit row
 * before the body runs.
 */

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  creditAccounts,
  creditLedger,
  orgs,
  payments,
  users,
  workspaces,
  workspaceMembers,
  moeRuns,
  userApiKeys,
} from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { grantCredits, provisionAccount } from "../../lib/credits/provisioning.js";
import { DEFAULT_CREDIT_VALUE_USD } from "../../lib/credits/metered-usage-math.js";
import { createRunGrace } from "../../lib/run-grace.js";
import { BENCH_WORKSPACE_PREFIX } from "../../evals/bench/flag.js";
import type { SignupAttribution } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { fetchCohortRows, toCohortCsv } from "../../lib/admin/cohort-csv.js";

const paramsSchema = z.object({
  userId: z.string().uuid(),
});

/** The cohort CSV's date range: whole UTC days, both included; the last 30 days when not given; at most a year. */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((d) => !Number.isNaN(Date.parse(d)));
const cohortQuerySchema = z
  .object({ from: isoDay.optional(), to: isoDay.optional() })
  .transform(({ from, to }) => {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const end = to ?? day(Date.now());
    return { from: from ?? day(Date.parse(end) - 29 * 86_400_000), to: end };
  })
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 366 * 86_400_000);

const runParamsSchema = z.object({
  userId: z.string().uuid(),
  runId: z.string().uuid(),
});

/**
 * Dollars on the balance, the way the person sees them (Settings → Billing shows credits × $0.10; a $10 pack is 100
 * credits). The ledger keeps credits, so an amount must be a whole number of 10¢ steps.
 */
const balanceBodySchema = z
  .object({
    amountUsd: z.number().positive().max(10_000),
    reason: z.string().trim().min(3).max(300),
  })
  .strict();

const publishPermissionBodySchema = z.object({ canPublish: z.boolean() }).strict();

/** Credits for a dollar amount, or null when it is not a whole number of 10¢ steps. */
export function usdToCredits(amountUsd: number): number | null {
  const exact = amountUsd / DEFAULT_CREDIT_VALUE_USD;
  const credits = Math.round(exact);
  return credits >= 1 && Math.abs(exact - credits) < 1e-6 ? credits : null;
}

/** A workspace the Bench made (its conversations and evals): hidden on the person page behind "Show". */
export function isTestWorkspaceName(name: string): boolean {
  return name.startsWith(BENCH_WORKSPACE_PREFIX);
}

const userTarget = (req: FastifyRequest) => ({
  type: "user" as const,
  id: (req.params as { userId: string }).userId,
});

// `type` (not `interface`) — type aliases get an implicit index
// signature, satisfying drizzle's `execute<T extends Record<string,
// unknown>>` constraint; interfaces don't (see user-health.ts).
type AdminUserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  is_admin: boolean;
  created_at: string;
  signup_attribution: SignupAttribution | null;
  workspace_count: number;
  primary_org_id: string | null;
  primary_org_name: string | null;
  last_active_at: string | null;
};

/**
 * One row per LIVE user (`deleted_at IS NULL` — a tombstoned/erased user
 * must not appear in the directory as an active user; plan-label-
 * coherence fix). Exported so this is proved against a real Postgres in
 * a DB-backed test, not just asserted by reading the SQL.
 */
export async function fetchAdminUserRows(adminDb: Database): Promise<AdminUserRow[]> {
  const rows = await adminDb.execute<AdminUserRow>(sql`
    SELECT
      u.id,
      u.email,
      u.name,
      u.role,
      u.is_admin,
      u.created_at,
      u.signup_attribution,
      COALESCE(wm_stats.workspace_count, 0)::int   AS workspace_count,
      primary_org.org_id                            AS primary_org_id,
      primary_org.org_name                          AS primary_org_name,
      last_run.last_active_at                       AS last_active_at
    FROM ${users} u
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS workspace_count
      FROM ${workspaceMembers} wm
      WHERE wm.user_id = u.id
    ) wm_stats ON true
    LEFT JOIN LATERAL (
      SELECT w.org_id, o.name AS org_name
      FROM ${workspaceMembers} wm
      JOIN ${workspaces} w  ON w.id = wm.workspace_id
      JOIN ${orgs} o        ON o.id = w.org_id
      WHERE wm.user_id = u.id
      GROUP BY w.org_id, o.name
      ORDER BY COUNT(*) DESC, MIN(wm.joined_at) ASC
      LIMIT 1
    ) primary_org ON true
    LEFT JOIN LATERAL (
      SELECT MAX(mr.started_at) AS last_active_at
      FROM ${moeRuns} mr
      WHERE mr.user_id = u.id
    ) last_run ON true
    WHERE u.deleted_at IS NULL
    ORDER BY u.created_at DESC
  `);
  return Array.isArray(rows) ? rows : (rows as unknown as { rows: AdminUserRow[] }).rows;
}

export default async function adminUsersRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /admin/users
   *
   * One row per user. `primaryOrgName` is the org the user has the
   * most workspaces in (ties broken by earliest joinedAt) — gives the
   * admin a "which tenant is this user really in?" tag at a glance
   * even when a user spans multiple orgs.
   */
  fastify.get(
    "/admin/users",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.list",
      }),
    },
    async () => {
      // Primary org per user: take the org with the most workspace
      // memberships for the user, tie-break by earliest joinedAt. See
      // fetchAdminUserRows for the query (LATERAL joins in raw SQL —
      // cleaner than chaining three subqueries through Drizzle's API
      // for this shape).
      const list = await fetchAdminUserRows(fastify.adminDb);

      return {
        users: list.map((r) => ({
          id: r.id,
          email: r.email,
          name: r.name,
          role: r.role,
          isAdmin: r.is_admin,
          createdAt: r.created_at,
          signupAttribution: r.signup_attribution,
          workspaceCount: r.workspace_count,
          primaryOrgId: r.primary_org_id,
          primaryOrgName: r.primary_org_name,
          lastActiveAt: r.last_active_at,
        })),
      };
    }
  );

  /**
   * GET /admin/users/cohort.csv?from=YYYY-MM-DD&to=YYYY-MM-DD
   *
   * The GTM cohort: one row per account that joined in the range (lib/admin/cohort-csv.ts). Admin only, and audited
   * (it hands over email addresses). Registered before /admin/users/:userId so the literal path wins.
   */
  fastify.get(
    "/admin/users/cohort.csv",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.users.cohort_csv" }) },
    async (request, reply) => {
      const parsed = cohortQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_range" });
      const { from, to } = parsed.data;
      const rows = await fetchCohortRows(fastify.adminDb, from, to);
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="cohort-${from}-to-${to}.csv"`)
        .header("cache-control", "private, no-store")
        .send(toCohortCsv(rows));
    }
  );

  /**
   * GET /admin/users/:userId
   *
   * One person, read in parallel: the user row, workspace memberships (each marked `isTest` when the Bench made it),
   * BYOK key metadata (never the encrypted key), their last 20 chats with the workspace each ran in, and their money:
   * their own balance, last 10 payments and the last 30 ledger rows (an added amount's reason is its description).
   * A company's shared balance is not theirs and is not shown here.
   */
  fastify.get<{ Params: { userId: string } }>(
    "/admin/users/:userId",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.view",
        getTarget: (req) => ({
          type: "user",
          id: (req.params as { userId: string }).userId,
        }),
      }),
    },
    async (request, reply) => {
      const parsed = paramsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_user_id" });
      }
      const { userId } = parsed.data;
      const ownAccount = and(
        eq(creditAccounts.ownerType, "user"),
        eq(creditAccounts.ownerId, userId)
      );

      const [userRows, memberships, byokKeys, runs, accounts, recentPayments, ledger] =
        await Promise.all([
          fastify.adminDb
            .select({
              id: users.id,
              email: users.email,
              name: users.name,
              role: users.role,
              isAdmin: users.isAdmin,
              canPublishMoeContent: users.canPublishMoeContent,
              createdAt: users.createdAt,
              deletedAt: users.deletedAt,
            })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1),

          fastify.adminDb
            .select({
              workspaceId: workspaces.id,
              workspaceName: workspaces.name,
              role: workspaceMembers.role,
              joinedAt: workspaceMembers.joinedAt,
              orgId: workspaces.orgId,
              orgName: orgs.name,
            })
            .from(workspaceMembers)
            .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
            .innerJoin(orgs, eq(orgs.id, workspaces.orgId))
            .where(eq(workspaceMembers.userId, userId))
            .orderBy(workspaceMembers.joinedAt),

          // BYOK metadata ONLY. `encrypted_key` is intentionally NOT
          // selected — an admin viewing a user's keys must never be a
          // path to decrypt them.
          fastify.adminDb
            .select({
              provider: userApiKeys.provider,
              validatedAt: userApiKeys.validatedAt,
              validationError: userApiKeys.validationError,
              createdAt: userApiKeys.createdAt,
              updatedAt: userApiKeys.updatedAt,
            })
            .from(userApiKeys)
            .where(eq(userApiKeys.userId, userId)),

          // Their chats, with the workspace each ran in (moe_runs joined through workspaces).
          fastify.adminDb
            .select({
              id: moeRuns.id,
              title: moeRuns.title,
              status: moeRuns.status,
              totalInputTokens: moeRuns.totalInputTokens,
              totalOutputTokens: moeRuns.totalOutputTokens,
              errorMessage: moeRuns.errorMessage,
              startedAt: moeRuns.startedAt,
              endedAt: moeRuns.endedAt,
              workspaceId: moeRuns.workspaceId,
              workspaceName: workspaces.name,
            })
            .from(moeRuns)
            .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
            .where(eq(moeRuns.userId, userId))
            .orderBy(desc(moeRuns.startedAt))
            .limit(20),

          fastify.adminDb
            .select({ balanceCredits: creditAccounts.balanceCredits })
            .from(creditAccounts)
            .where(ownAccount)
            .limit(1),

          fastify.adminDb
            .select({
              id: payments.id,
              kind: payments.kind,
              pack: payments.pack,
              credits: payments.credits,
              amountMinor: payments.amountMinor,
              currency: payments.currency,
              status: payments.status,
              createdAt: payments.createdAt,
            })
            .from(payments)
            .where(eq(payments.userId, userId))
            .orderBy(desc(payments.createdAt))
            .limit(10),

          fastify.adminDb
            .select({
              id: creditLedger.id,
              kind: creditLedger.kind,
              credits: creditLedger.credits,
              balanceAfter: creditLedger.balanceAfter,
              description: creditLedger.description,
              createdAt: creditLedger.createdAt,
            })
            .from(creditLedger)
            .innerJoin(creditAccounts, eq(creditAccounts.id, creditLedger.accountId))
            .where(ownAccount)
            .orderBy(desc(creditLedger.createdAt))
            .limit(30),
        ]);

      if (userRows.length === 0) {
        return reply.status(404).send({ error: "user_not_found" });
      }

      return {
        user: userRows[0],
        memberships: memberships.map((m) => ({
          ...m,
          isTest: isTestWorkspaceName(m.workspaceName),
        })),
        byokKeys,
        recentRuns: runs,
        money: {
          balanceCredits: accounts[0]?.balanceCredits ?? null,
          payments: recentPayments,
          ledger,
        },
      };
    }
  );

  /**
   * POST /admin/users/:userId/balance — add dollars to the person's own balance, with a required reason.
   *
   * Refunds happen in the Razorpay dashboard; this only adds balance back. The same ledger write as
   * POST /admin/credits/user/grant (provisionAccount + grantCredits, kind 'admin_grant': the never-expiring bucket), so
   * the amount and its reason show in the ledger; the guard writes the one audit row before the body runs.
   */
  fastify.post<{ Params: { userId: string } }>(
    "/admin/users/:userId/balance",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.balance_add",
        getTarget: userTarget,
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { amountUsd?: unknown; reason?: unknown };
          return {
            amountUsd: b.amountUsd ?? null,
            reason: typeof b.reason === "string" ? b.reason : null,
          };
        },
      }),
    },
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_user_id" });
      const body = balanceBodySchema.safeParse(request.body ?? {});
      if (!body.success) return reply.status(400).send({ error: body.error.flatten() });
      const credits = usdToCredits(body.data.amountUsd);
      if (credits === null) return reply.status(400).send({ error: "amount_not_in_10_cent_steps" });

      const [user] = await fastify.adminDb
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, params.data.userId), isNull(users.deletedAt)))
        .limit(1);
      if (!user) return reply.status(404).send({ error: "user_not_found" });

      const account = await provisionAccount(fastify.adminDb, {
        ownerType: "user",
        ownerId: user.id,
      });
      const { balanceAfter, ledgerId } = await grantCredits(fastify.adminDb, {
        accountId: account.accountId,
        credits,
        kind: "admin_grant",
        description: body.data.reason,
        metadata: {
          grantedByAdminId: request.authUser!.id,
          reason: body.data.reason,
          amountUsd: body.data.amountUsd,
        },
      });
      return reply.send({ balanceAfterCredits: balanceAfter, ledgerId });
    }
  );

  /**
   * POST /admin/users/:userId/runs/:runId/stop — stop one of this person's running chats.
   *
   * The same two layers as the chat's own Stop (routes/moe/cancel.ts): the cross-instance cancel signal for the turn
   * that owns the row, then the guarded flip running → aborted (only that turn, only while still running, so it never
   * clobbers a finished row). The producer's cancel poll sees either. `signalled: false` means only the row was
   * flipped (the signal store is off or failed): a stuck row is closed, but a turn still running elsewhere may finish.
   */
  fastify.post<{ Params: { userId: string; runId: string } }>(
    "/admin/users/:userId/runs/:runId/stop",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.stop_chat",
        getTarget: userTarget,
        getMetadata: (req) => ({ runId: (req.params as { runId?: string }).runId ?? null }),
      }),
    },
    async (request, reply) => {
      const params = runParamsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_request" });
      const { userId, runId } = params.data;

      const [run] = await fastify.adminDb
        .select({ status: moeRuns.status, roundId: moeRuns.roundId })
        .from(moeRuns)
        .where(and(eq(moeRuns.id, runId), eq(moeRuns.userId, userId)))
        .limit(1);
      if (!run) return reply.status(404).send({ error: "run_not_found" });
      if (run.status !== "running") return reply.send({ stopped: false, status: run.status });

      const grace = createRunGrace(fastify.redis, { logger: fastify.log });
      const signalled = run.roundId ? await grace.requestCancel(runId, run.roundId) : false;
      const flipped = await fastify.adminDb
        .update(moeRuns)
        .set({ status: "aborted", endedAt: new Date(), stopReason: "cancelled" })
        .where(
          and(
            eq(moeRuns.id, runId),
            eq(moeRuns.userId, userId),
            eq(moeRuns.status, "running"),
            run.roundId ? eq(moeRuns.roundId, run.roundId) : isNull(moeRuns.roundId)
          )
        )
        .returning({ id: moeRuns.id });
      return reply.send({
        stopped: signalled || flipped.length > 0,
        signalled,
        flipped: flipped.length > 0,
      });
    }
  );

  /**
   * POST /admin/users/:userId/publish-permission — give or take "can publish Moe content" (migration 0129). Anyone
   * with Bench access drafts, tests and runs evals; only a person with this publishes or rolls back (checked by
   * assertCanPublishMoeContent in moe-content/service.ts). Audited by the guard.
   */
  fastify.post<{ Params: { userId: string } }>(
    "/admin/users/:userId/publish-permission",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.publish_permission",
        getTarget: userTarget,
        getMetadata: (req) => ({
          canPublish: (req.body as { canPublish?: unknown } | undefined)?.canPublish ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_user_id" });
      const body = publishPermissionBodySchema.safeParse(request.body ?? {});
      if (!body.success) return reply.status(400).send({ error: body.error.flatten() });

      const [updated] = await fastify.adminDb
        .update(users)
        .set({ canPublishMoeContent: body.data.canPublish, updatedAt: new Date() })
        .where(and(eq(users.id, params.data.userId), isNull(users.deletedAt)))
        .returning({ id: users.id, canPublishMoeContent: users.canPublishMoeContent });
      if (!updated) return reply.status(404).send({ error: "user_not_found" });
      return reply.send(updated);
    }
  );
}
