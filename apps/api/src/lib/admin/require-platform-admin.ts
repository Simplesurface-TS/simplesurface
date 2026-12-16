/**
 * `requirePlatformAdmin` — preHandler factory for every Sprint-19+
 * admin route.
 *
 * Sprint 19 PR 1 — bundles three things every admin handler must
 * do, so handlers can't forget any of them:
 *
 *   1. Verify the caller is an authenticated platform admin
 *      (users.is_admin = true OR users.role = 'admin' — same
 *      signal as `lib/authz.ts`'s `requireAdmin`).
 *   2. Emit an audit event via `adminAudit()` BEFORE the route
 *      body runs. The audit row is the "this admin attempted X"
 *      record; route-level success/failure can be correlated via
 *      the request_id in Cloud Logging.
 *   3. Reject denials with a stable 403 shape so the frontend
 *      gate can branch cleanly.
 *
 * Why a preHandler and not in-handler `requireAdmin()` calls
 * (the legacy pattern in `routes/admin/index.ts`):
 *   - Forgetting the call silently grants access. The preHandler
 *     wires it via the route's options object; "no admin check
 *     wired up" surfaces as a literal config gap.
 *   - The audit emit lives next to the auth gate — one is never
 *     done without the other.
 *
 * Usage:
 *
 *   fastify.get(
 *     "/admin/tenants",
 *     { preHandler: requirePlatformAdmin(fastify, { action: "admin.tenants.list" }) },
 *     async (request) => {
 *       // request.authUser is populated; admin status verified;
 *       // audit row already written.
 *       return tenantsRepo.list(fastify.adminDb);
 *     }
 *   );
 *
 * The privileged mutation routes in `apps/api/src/routes/admin/index.ts`
 * have all been migrated onto this preHandler (the audit-gap closure),
 * so they now write an audit row like every other admin route. The only
 * remaining in-handler `requireAdmin(...)` caller is the ops
 * smoke-test route `skill-smokes.ts` (trigger-smokes was removed with
 * the mothballed Trigger.dev stack), which also self-gates on a shared
 * secret and is lower-stakes; it can migrate in a follow-up.
 */

import { eq } from "drizzle-orm";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from "fastify";
import { users } from "../../db/schema.js";
import { adminAudit, type AdminAuditInput } from "./audit.js";

/**
 * Read-only methods. Admin requests with these methods are NOT audited
 * unless their action is in `SENSITIVE_READ_ACTIONS`: page views and the
 * Bench's polling would otherwise bury the real changes.
 */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Reads that still get an audit row, each with the reason it matters. */
export const SENSITIVE_READ_ACTIONS: Record<string, string> = {
  "admin.users.view": "opens one person's account detail",
  "admin.billing.user.view": "opens one person's billing detail",
  "admin.usage.user.view": "opens one person's usage detail",
  "admin.moe.run.view": "reads one person's Moe conversation and run",
  // LEG1 (30 Oct 2026): a turn box can be any analyst's turn, live included; the Privacy Policy says every such read
  // is recorded. Opened on click, never polled.
  "admin.moe_bench.turn_box.view": "reads one turn's record of any person's Moe chat",
  "admin.moe_bench.turn_box.list": "lists the turn records of any person's Moe chat",
  "admin.feedback.list": "reads the answers people attached to their feedback",
  "admin.users.cohort_csv":
    "downloads the email addresses of every account that joined in a date range",
};

export interface RequirePlatformAdminOptions {
  /**
   * The audit action key (dotted-namespace) emitted before the
   * route body runs. Required so every admin route is explicit
   * about what it's recording — there's no default.
   */
  action: string;

  /**
   * Optional resolver for the audit row's `target_type` /
   * `target_id`. Called once after admin verification passes,
   * before audit emission. Use for routes that act on a specific
   * resource:
   *
   *   getTarget: (req) => ({ type: "user", id: (req.params as any).userId })
   *
   * List endpoints (no single target) omit this; the audit row's
   * target columns stay NULL.
   */
  getTarget?: (request: FastifyRequest) => {
    type: AdminAuditInput["targetType"];
    id: string | null;
  } | null;

  /**
   * Optional metadata factory. Called once before audit emission.
   * Use for query-string echoing on list reads
   * ({ limit, offset, filter }) or before-snapshots on writes.
   */
  getMetadata?: (request: FastifyRequest) => Record<string, unknown>;
}

/**
 * Resolve whether a user id maps to a platform admin. Pulls the
 * exact same shape as `lib/authz.ts:requireAdmin` so any change
 * to the admin signal (e.g. retiring the legacy `role` column)
 * happens in one place via shared schema and is picked up here.
 */
export async function isPlatformAdmin(fastify: FastifyInstance, userId: string): Promise<boolean> {
  const rows = await fastify.adminDb
    .select({ role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (rows.length === 0) return false;
  return rows[0].role === "admin" || rows[0].isAdmin === true;
}

export function requirePlatformAdmin(
  fastify: FastifyInstance,
  opts: RequirePlatformAdminOptions
): preHandlerAsyncHookHandler {
  return async function platformAdminGuard(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    // Authentication must have already run — `fastify.authenticate`
    // (the existing clerk-auth hook) populates request.authUser.
    // We don't run it here because mounting order keeps it in
    // the route's onRequest chain.
    if (!request.authUser) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }

    const ok = await isPlatformAdmin(fastify, request.authUser.id);
    if (!ok) {
      // Intentionally use the same string as `lib/authz.ts:requireAdmin`
      // so callers / frontends that already branch on
      // `error === "admin_required"` keep working without a special
      // case for the new preHandler.
      reply.status(403).send({ error: "admin_required" });
      return;
    }

    // Reads are not audited unless listed as sensitive.
    if (READ_METHODS.has(request.method) && !(opts.action in SENSITIVE_READ_ACTIONS)) {
      return;
    }

    // Gate passed. Emit audit BEFORE the route body — if audit
    // emission fails (DB down), the throw propagates and the route
    // returns 500 without running. Better to surface a 500 than to
    // leak an unaudited admin action.
    const target = opts.getTarget?.(request) ?? null;
    const metadata = opts.getMetadata?.(request);

    await adminAudit(fastify.adminDb, request, {
      action: opts.action,
      actorRole: "platform",
      targetType: target?.type,
      targetId: target?.id ?? null,
      metadata,
    });
  };
}
