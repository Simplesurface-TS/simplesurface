import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { creditAccounts, users } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { grantCredits, provisionAccount } from "../../lib/credits/provisioning.js";
import { activateOrgPool } from "../../lib/credits/org-billing.js";
import { setSeatCap } from "../../lib/credits/org.js";
import { runHardDeleteSweep } from "../../lib/hard-delete-sweep.js";
import { eraseUser } from "../../lib/erase-user.js";
import { createClerkClient } from "@clerk/backend";

/**
 * Admin routes that read/write across every tenant — promoting roles,
 * the document-retention sweep, and the
 * org credit-pool controls. There is no per-request user/org scope to
 * set RLS vars from; an admin acting on behalf of the system is, by
 * definition, not scoped to a single org. They run under
 * `fastify.adminDb` (BYPASSRLS role) so cross-tenant reads/writes
 * succeed; `users` itself is RLS-free per Sprint 7.1.
 *
 * Every route here is gated by the `requirePlatformAdmin` preHandler
 * (lib/admin/require-platform-admin.ts), which verifies admin status
 * AND writes an `admin_audit_log` row before the body runs — so these
 * privileged mutations are all audited. (They were migrated off the
 * legacy in-handler `requireAdmin()` pattern, which wrote no audit
 * row, in the admin audit-gap closure.)
 *
 * Note: the audit row is written in the preHandler, BEFORE the body's
 * zod-validation, so a malformed/404 request still records the attempt
 * — consistent with the other audited admin routes, and the behaviour
 * we want (we audit who tried what, not only what succeeded).
 */
export default async function adminRoutes(fastify: FastifyInstance) {
  // All admin routes require authentication (populates request.authUser
  // before the requirePlatformAdmin preHandler runs).
  fastify.addHook("onRequest", fastify.authenticate);

  // Sprint 19 PR 2 — the legacy GET /admin/users was here. Removed in
  // favour of the audited + richer-shape replacement in
  // `routes/admin/users.ts` (mounted from server.ts).

  /**
   * PATCH /admin/users/:id/role — promote or demote a user.
   * Accepts { role: "member" | "admin" }. Blocks self-demotion so the
   * last admin can't lock themselves out.
   */
  fastify.patch<{
    Params: { id: string };
    Body: { role: string };
  }>(
    "/admin/users/:id/role",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.role.update",
        getTarget: (req) => ({ type: "user", id: (req.params as { id: string }).id }),
        getMetadata: (req) => ({
          role: (req.body as { role?: unknown } | undefined)?.role ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const { id } = request.params;
      const { role } = request.body;

      if (!role || !["member", "admin"].includes(role)) {
        return reply.status(400).send({ error: "invalid_role", allowed: ["member", "admin"] });
      }

      // Prevent self-demotion — avoids the last admin locking
      // themselves out of the system.
      if (id === request.authUser!.id && role !== "admin") {
        return reply.status(400).send({ error: "cannot_demote_self" });
      }

      // Platform admin is `role = 'admin' OR is_admin` (require-platform-admin.ts), so both columns move together:
      // setting only `role` could never remove an `is_admin` admin (A3). Removing admin also takes the publish
      // permission, so making them admin again later does not quietly bring it back.
      const makeAdmin = role === "admin";
      const [updated] = await fastify.adminDb
        .update(users)
        .set({
          role,
          isAdmin: makeAdmin,
          ...(makeAdmin ? {} : { canPublishMoeContent: false }),
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, id), isNull(users.deletedAt)))
        .returning({
          id: users.id,
          email: users.email,
          role: users.role,
          isAdmin: users.isAdmin,
        });

      if (!updated) {
        return reply.status(404).send({ error: "user_not_found" });
      }

      return updated;
    }
  );

  /**
   * POST /admin/hard-delete-sweep — permanently remove documents
   * soft-deleted longer than `olderThanDays`. The human (Clerk-authed,
   * audited) twin of the daily cron at POST /internal/hard-delete-sweep
   * — both share `runHardDeleteSweep` so they can't drift on what they
   * delete. adminDb (BYPASSRLS) crosses the documents RLS policy.
   *
   * Body: { dryRun?: boolean = false, olderThanDays?: number = 30 }
   */
  const sweepBodySchema = z
    .object({
      dryRun: z.boolean().default(false),
      olderThanDays: z.number().int().min(1).max(3650).default(30),
    })
    .strict();

  fastify.post(
    "/admin/hard-delete-sweep",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.documents.hard_delete_sweep",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { dryRun?: unknown; olderThanDays?: unknown };
          return { dryRun: b.dryRun ?? false, olderThanDays: b.olderThanDays ?? 30 };
        },
      }),
    },
    async (request, reply) => {
      const parsed = sweepBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }

      const result = await runHardDeleteSweep(fastify.adminDb, parsed.data);
      if (!result.dryRun) {
        request.log.info(
          {
            event: "hard_delete_sweep",
            source: "admin",
            olderThanDays: result.olderThanDays,
            deletedCount: result.deleted,
          },
          "hard_delete_sweep_completed"
        );
      }
      return reply.send(result);
    }
  );

  /* ── Phase 5 (org pool) — platform-admin controls ──────────────────
   *
   * The $5K/yr org plan shares one pooled credit account
   * (owner_type='org', plan='org'). These routes provision it, top it
   * up, and set per-analyst seat caps. adminDb (BYPASSRLS): grants +
   * caps are privileged writes the runtime role cannot perform.
   * (Org-admin self-serve UI is a later tier; this is the platform-ops
   * surface.)
   */
  const orgProvisionSchema = z
    .object({
      orgId: z.string().uuid(),
      initialCredits: z.number().int().min(0).default(0),
    })
    .strict();

  fastify.post(
    "/admin/credits/org/provision",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.credits.org.provision",
        getTarget: (req) => {
          const orgId = (req.body as { orgId?: unknown } | undefined)?.orgId;
          return typeof orgId === "string" ? { type: "org", id: orgId } : null;
        },
        getMetadata: (req) => ({
          initialCredits:
            (req.body as { initialCredits?: unknown } | undefined)?.initialCredits ?? 0,
        }),
      }),
    },
    async (request, reply) => {
      const parsed = orgProvisionSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { orgId, initialCredits } = parsed.data;

      const result = await provisionAccount(fastify.adminDb, {
        ownerType: "org",
        ownerId: orgId,
        plan: "org",
      });
      // An org whose admin started a company top-up but never paid has a PENDING account (launch A-N5, review S4):
      // provisioning returns it, so make it the pool, or the grant below would land where nothing reads it.
      await activateOrgPool(fastify.adminDb, result.accountId);
      let granted = 0;
      if (initialCredits > 0) {
        await grantCredits(fastify.adminDb, {
          accountId: result.accountId,
          credits: initialCredits,
          kind: "grant",
          description: "Org pool allocation",
        });
        granted = initialCredits;
      }
      return reply.send({ accountId: result.accountId, created: result.created, granted });
    }
  );

  const orgGrantSchema = z
    .object({
      orgId: z.string().uuid(),
      credits: z.number().int(),
      description: z.string().max(200).optional(),
    })
    .strict();

  fastify.post(
    "/admin/credits/org/grant",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.credits.org.grant",
        getTarget: (req) => {
          const orgId = (req.body as { orgId?: unknown } | undefined)?.orgId;
          return typeof orgId === "string" ? { type: "org", id: orgId } : null;
        },
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { credits?: unknown; description?: unknown };
          return {
            credits: b.credits ?? null,
            description: typeof b.description === "string" ? b.description : null,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = orgGrantSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { orgId, credits, description } = parsed.data;

      const [account] = await fastify.adminDb
        .select({ id: creditAccounts.id })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "org"), eq(creditAccounts.ownerId, orgId)))
        .limit(1);
      if (!account) return reply.status(404).send({ error: "org_account_not_found" });
      // A pending company account becomes the pool when money is put in (launch A-N5, review S4).
      await activateOrgPool(fastify.adminDb, account.id);

      const { balanceAfter } = await grantCredits(fastify.adminDb, {
        accountId: account.id,
        credits,
        kind: "grant",
        description: description ?? "Org pool adjustment",
      });
      return reply.send({ balanceAfter });
    }
  );

  /**
   * POST /admin/credits/user/grant — per-user admin credit grant
   * (M3-E / E2, money recce Decision 1). The support remedy that was
   * missing during the paid-but-blocked incident: an expired-trial
   * account that bought credits had no path back to a usable account
   * except DB surgery. Identify the target by `userId` OR `email` (a
   * support agent usually only has the email on hand), a positive
   * credit amount, and a mandatory `reason` — every grant is audited
   * (requirePlatformAdmin) AND lands in the ledger under its own
   * 'admin_grant' kind (migration 0098) so it's never confused with a
   * real RazorPay top-up or a routine ops 'adjustment'.
   *
   * Self-heals a missing credit-account row via `provisionAccount`
   * (same lazy-provision the runtime already does elsewhere) so a
   * brand-new user with no account yet doesn't need a second ops step.
   * `grantCredits(kind:"admin_grant")` routes the credits into the
   * never-expiring top-up bucket and sets `hasPurchased` — see the
   * rationale on `grantCredits` in lib/credits/provisioning.ts.
   */
  const userGrantSchema = z
    .object({
      userId: z.string().uuid().optional(),
      email: z.string().trim().toLowerCase().email().optional(),
      credits: z.number().int().positive().max(100_000),
      reason: z.string().trim().min(3).max(300),
    })
    .strict()
    .refine((v) => Boolean(v.userId) !== Boolean(v.email), {
      message: "provide exactly one of userId or email",
    });

  fastify.post(
    "/admin/credits/user/grant",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.credits.user.grant",
        getTarget: (req) => {
          const b = (req.body ?? {}) as { userId?: unknown; email?: unknown };
          const id =
            typeof b.userId === "string" ? b.userId : typeof b.email === "string" ? b.email : null;
          return id ? { type: "user", id } : null;
        },
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { credits?: unknown; reason?: unknown };
          return {
            credits: b.credits ?? null,
            reason: typeof b.reason === "string" ? b.reason : null,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = userGrantSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { userId, email, credits, reason } = parsed.data;

      const [user] = await fastify.adminDb
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(userId ? eq(users.id, userId) : eq(users.email, email!))
        .limit(1);
      if (!user) return reply.status(404).send({ error: "user_not_found" });

      const provisioned = await provisionAccount(fastify.adminDb, {
        ownerType: "user",
        ownerId: user.id,
      });

      const { balanceAfter, ledgerId } = await grantCredits(fastify.adminDb, {
        accountId: provisioned.accountId,
        credits,
        kind: "admin_grant",
        description: reason,
        metadata: { grantedByAdminId: request.authUser!.id, reason },
      });

      return reply.send({
        accountId: provisioned.accountId,
        userId: user.id,
        email: user.email,
        accountCreated: provisioned.created,
        balanceAfter,
        ledgerId,
      });
    }
  );

  const seatCapSchema = z
    .object({
      orgId: z.string().uuid(),
      userId: z.string().uuid(),
      monthlyCap: z.number().int().min(0),
    })
    .strict();

  fastify.post(
    "/admin/credits/org/seat-cap",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.credits.org.seat_cap",
        getTarget: (req) => {
          const orgId = (req.body as { orgId?: unknown } | undefined)?.orgId;
          return typeof orgId === "string" ? { type: "org", id: orgId } : null;
        },
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { userId?: unknown; monthlyCap?: unknown };
          return {
            userId: typeof b.userId === "string" ? b.userId : null,
            monthlyCap: b.monthlyCap ?? null,
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = seatCapSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
      const { orgId, userId, monthlyCap } = parsed.data;
      await setSeatCap(fastify.adminDb, { orgId, userId, monthlyCap });
      return reply.send({ ok: true, orgId, userId, monthlyCap });
    }
  );

  /* ── POST /admin/users/:id/erase — on-demand account erasure ──────
   *
   * The human/DPDP twin of the user.deleted webhook + the daily
   * reconciliation cron. Permanently destroys the named account's
   * personal data + content and anonymises the row to a PII-free
   * tombstone (financial + audit records retained, de-identified — see
   * lib/erase-user.ts). Use for explicit data-principal erasure
   * requests and ops cleanup. All three paths share the SAME eraseUser
   * engine so they cannot drift.
   *
   * The requirePlatformAdmin preHandler audits the attempt before the
   * body runs (action `admin.users.erase`).
   */
  fastify.post<{ Params: { id: string } }>(
    "/admin/users/:id/erase",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.users.erase",
        getTarget: (req) => ({ type: "user", id: (req.params as { id: string }).id }),
      }),
    },
    async (request, reply) => {
      const { id } = request.params;

      // Block self-erase: an admin destroying their own account through
      // the ops path is almost always a mistake. Self-service deletion
      // goes through Clerk (which fires the webhook) instead.
      if (id === request.authUser!.id) {
        return reply.status(400).send({ error: "cannot_erase_self" });
      }

      const result = await eraseUser(fastify.adminDb, id);
      if (!result.found) {
        return reply.status(404).send({ error: "user_not_found" });
      }
      if (result.isProtected) {
        return reply.status(400).send({ error: "cannot_erase_system_user" });
      }

      // Best-effort: remove the Clerk-side identity too, so an
      // admin/DPDP-initiated erasure is complete (the webhook path is
      // triggered BY Clerk deletion; this path must do it itself).
      // Non-fatal — the sensitive DB data is already destroyed, and
      // deleting the Clerk user merely re-fires user.deleted, which is
      // an idempotent no-op against the now-unmatchable tombstone.
      let clerkIdentityDeleted = false;
      const clerkId = result.originalClerkUserId;
      const secretKey = process.env.CLERK_SECRET_KEY;
      if (secretKey && clerkId && clerkId.startsWith("user_")) {
        try {
          await createClerkClient({ secretKey }).users.deleteUser(clerkId);
          clerkIdentityDeleted = true;
        } catch (err) {
          request.log.warn(
            { err, userId: id },
            "admin erase: Clerk identity deletion failed (DB data already erased)"
          );
        }
      }

      request.log.info(
        {
          event: "user_erased",
          source: "admin",
          userId: id,
          workspacesDeleted: result.workspacesDeleted,
          workspacesReassigned: result.workspacesReassigned,
          personalOrgsDeleted: result.personalOrgsDeleted,
          tombstoned: result.tombstoned,
          alreadyErased: result.alreadyErased,
          clerkIdentityDeleted,
        },
        "user_erasure_completed"
      );

      // Explicit shape — never echo the original Clerk id back.
      return reply.send({
        found: result.found,
        alreadyErased: result.alreadyErased,
        workspacesDeleted: result.workspacesDeleted,
        workspacesReassigned: result.workspacesReassigned,
        personalOrgsDeleted: result.personalOrgsDeleted,
        tombstoned: result.tombstoned,
        clerkIdentityDeleted,
      });
    }
  );
}
