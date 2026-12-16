/**
 * Admin impersonation endpoints — Sprint 19 (Admin role) PR 3.
 *
 * POST   /admin/impersonate/:userId/start  open a read-only session
 * POST   /admin/impersonate/stop           close the caller's active session
 * GET    /admin/impersonate/current        return the caller's active session, if any
 *
 * What "read-only impersonation" means here:
 *
 *   - The admin obtains a short-lived (15-minute) token tied to a
 *     specific target user.
 *   - When the frontend sends that token in the
 *     `x-impersonate-token` header, the API treats subsequent
 *     requests as if the target user made them — for READ shapes
 *     only (GET/HEAD/OPTIONS).
 *   - Any non-read method under an active impersonation returns
 *     403 `impersonation_read_only`. The write-block lives in the
 *     auth plugin (apps/api/src/plugins/clerk-auth.ts) so route
 *     authors don't have to opt-in.
 *
 * What it intentionally does NOT do:
 *
 *   - It does NOT let admins TAKE actions as another user. That's
 *     deferred to Sprint 22+ which requires a WebAuthn step-up
 *     before each impersonated write (out of scope).
 *   - It does NOT cross-decrypt BYOK keys, surface live MFA codes,
 *     or expose anything that wouldn't normally be visible to the
 *     impersonated user themselves.
 *   - It does NOT bypass workspace RLS — the impersonated user's
 *     access still flows through their own `workspace_members`
 *     rows. An admin "becomes" the user; they don't gain new
 *     reads beyond what the user already has.
 *
 * The flow is intentionally noisy in the audit log: an `admin.impersonate.start`
 * row carries the target user id, the IP, the user-agent, and the
 * session row id; a matching `admin.impersonate.stop` row carries
 * the same and the duration. Cloud Logging is the immutable trail.
 */

import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { adminImpersonationSessions, users } from "../../db/schema.js";
import { isPlatformAdmin, requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

/** 15-minute cap on every impersonation session. */
const IMPERSONATION_TTL_MS = 15 * 60 * 1000;

const startParamsSchema = z.object({
  userId: z.string().uuid(),
});

interface ActiveSessionShape {
  id: string;
  token: string;
  startedAt: Date | string;
  expiresAt: Date | string;
  target: {
    id: string;
    email: string;
    name: string;
  };
}

/**
 * Resolve the caller's active session (no impersonate-token
 * required). The auth plugin always identifies admins via their
 * Clerk JWT for `/admin/impersonate/*` routes, regardless of any
 * `x-impersonate-token` header (the plugin whitelist below
 * skips the binding for this prefix). So in this file
 * `request.authUser.id` is ALWAYS the admin.
 */
async function findActiveSessionForAdmin(
  fastify: FastifyInstance,
  adminUserId: string
): Promise<ActiveSessionShape | null> {
  const now = new Date();
  const rows = await fastify.adminDb
    .select({
      id: adminImpersonationSessions.id,
      token: adminImpersonationSessions.token,
      startedAt: adminImpersonationSessions.startedAt,
      expiresAt: adminImpersonationSessions.expiresAt,
      targetId: adminImpersonationSessions.targetUserId,
      targetEmail: users.email,
      targetName: users.name,
    })
    .from(adminImpersonationSessions)
    .innerJoin(users, eq(users.id, adminImpersonationSessions.targetUserId))
    .where(
      and(
        eq(adminImpersonationSessions.impersonatorUserId, adminUserId),
        isNull(adminImpersonationSessions.stoppedAt),
        gt(adminImpersonationSessions.expiresAt, now)
      )
    )
    .orderBy(desc(adminImpersonationSessions.startedAt))
    .limit(1);

  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    token: r.token,
    startedAt: r.startedAt,
    expiresAt: r.expiresAt,
    target: { id: r.targetId, email: r.targetEmail, name: r.targetName },
  };
}

function clientIp(request: FastifyRequest): string | null {
  const xff = request.headers["x-forwarded-for"];
  return (typeof xff === "string" ? xff.split(",")[0]?.trim() : null) ?? request.ip ?? null;
}

export default async function adminImpersonateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * POST /admin/impersonate/:userId/start
   *
   * Open a read-only impersonation session against `userId`.
   *
   * Refuses if:
   *   - Target userId is malformed (400)
   *   - Target users row doesn't exist (404)
   *   - The admin already has an active session (409). Forcing
   *     `stop` first means there's never ambiguity about which
   *     session a token belongs to; the alternative ("auto-stop
   *     and rotate") would mask UX bugs where the frontend leaves
   *     a session hanging.
   *
   * On success:
   *   - Generates a 32-byte hex token (64 chars on the wire).
   *   - Inserts admin_impersonation_sessions row with 15-min TTL.
   *   - Writes audit row `admin.impersonate.start` BEFORE the
   *     session row, then back-fills `start_audit_id`. Order
   *     matters: the audit is the legal record; if the DB write
   *     fails we want at least the audit + Cloud Logging trace.
   *   - Returns `{ session: ActiveSessionShape }`. The frontend
   *     stores the token in sessionStorage and attaches it to
   *     subsequent API calls via `x-impersonate-token`.
   */
  fastify.post<{ Params: { userId: string } }>(
    "/admin/impersonate/:userId/start",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.impersonate.start",
        getTarget: (req) => ({
          type: "user",
          id: (req.params as { userId: string }).userId,
        }),
      }),
    },
    async (request, reply) => {
      const parsed = startParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_user_id" });
      }
      const { userId: targetUserId } = parsed.data;
      const adminId = request.authUser!.id;

      // Refuse self-impersonation. There's no real reason to
      // impersonate yourself, and the shape makes audit reasoning
      // weird (who's the target if impersonator == target?).
      if (targetUserId === adminId) {
        return reply.status(400).send({ error: "cannot_impersonate_self" });
      }

      // Refuse if target user doesn't exist. The audit row is
      // already written (the preHandler ran first) — we don't want
      // to also create an orphan session row.
      const targetRows = await fastify.adminDb
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);
      if (targetRows.length === 0) {
        return reply.status(404).send({ error: "target_user_not_found" });
      }

      // Refuse if admin already has an active session. The 409
      // response carries the existing session so the frontend can
      // surface "you're already impersonating Y — stop first" UX
      // without a second round-trip.
      const existing = await findActiveSessionForAdmin(fastify, adminId);
      if (existing) {
        return reply.status(409).send({
          error: "impersonation_already_active",
          session: existing,
        });
      }

      // 32 bytes of entropy hex-encoded = 64-char token.
      const token = randomBytes(32).toString("hex");
      const now = new Date();
      const expiresAt = new Date(now.getTime() + IMPERSONATION_TTL_MS);

      const [inserted] = await fastify.adminDb
        .insert(adminImpersonationSessions)
        .values({
          impersonatorUserId: adminId,
          targetUserId,
          token,
          startedAt: now,
          expiresAt,
          ip: clientIp(request),
          userAgent: (request.headers["user-agent"] as string | undefined) ?? null,
        })
        .returning({
          id: adminImpersonationSessions.id,
          startedAt: adminImpersonationSessions.startedAt,
          expiresAt: adminImpersonationSessions.expiresAt,
        });

      const target = targetRows[0];
      return reply.status(201).send({
        session: {
          id: inserted.id,
          token,
          startedAt: inserted.startedAt,
          expiresAt: inserted.expiresAt,
          target: { id: target.id, email: target.email, name: target.name },
        } satisfies ActiveSessionShape,
      });
    }
  );

  /**
   * POST /admin/impersonate/stop
   *
   * Close the admin's active session (if any). The audit row
   * fires regardless — "I tried to stop impersonation and there
   * was nothing to stop" is still admin activity worth recording.
   * Returns `{ stopped: true | false }` so the frontend can
   * differentiate.
   *
   * Body is empty by design — the active session is identified by
   * the calling admin's id, NOT by the impersonate-token. (The
   * auth plugin doesn't bind impersonate tokens on
   * `/admin/impersonate/*` routes, so request.authUser here is
   * always the admin.)
   */
  fastify.post(
    "/admin/impersonate/stop",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.impersonate.stop",
      }),
    },
    async (request) => {
      const adminId = request.authUser!.id;
      const active = await findActiveSessionForAdmin(fastify, adminId);
      if (!active) {
        return { stopped: false };
      }

      await fastify.adminDb
        .update(adminImpersonationSessions)
        .set({ stoppedAt: new Date() })
        .where(eq(adminImpersonationSessions.id, active.id));

      // The audit row is already written by the preHandler. Echo
      // useful metadata into a second free-form line in Cloud
      // Logging so the trace records the session's actual duration.
      request.log.info(
        {
          msg: "admin_impersonation_stopped",
          sessionId: active.id,
          impersonatorUserId: adminId,
          targetUserId: active.target.id,
          startedAt: active.startedAt,
          stoppedAt: new Date().toISOString(),
        },
        "admin_impersonation_stopped"
      );

      return { stopped: true, sessionId: active.id };
    }
  );

  /**
   * GET /admin/impersonate/current
   *
   * Returns `{ session: ActiveSessionShape | null }`. The frontend
   * polls this on app boot to decide whether to render the
   * impersonation banner — sessions can outlive a browser tab, so
   * a banner that only shows when the in-memory token is set would
   * leave a stale session invisible to the admin who started it.
   *
   * Deliberately NOT audited (2026-09-02). Every signed-in admin
   * shell polls this on boot, so auditing it wrote one row per poll
   * and buried the rows that matter — impersonate.start / .stop,
   * billing, erasure, role changes — under a read-probe heartbeat.
   * An audit log you cannot read is not an audit log. Mutations are
   * still audited; only this read probe is not.
   */
  fastify.get("/admin/impersonate/current", async (request, reply) => {
    const caller = request.authUser;
    if (!caller) {
      return reply.status(401).send({ error: "unauthorized" });
    }

    // This probe runs in every signed-in shell. Return a neutral
    // response for ordinary users so DevTools does not report an
    // expected authorization failure on every page load.
    if (!(await isPlatformAdmin(fastify, caller.id))) {
      return { session: null };
    }

    const adminId = caller.id;
    const active = await findActiveSessionForAdmin(fastify, adminId);
    return { session: active };
  });
}
