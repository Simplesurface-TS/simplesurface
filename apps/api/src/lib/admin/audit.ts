/**
 * Admin audit emission.
 *
 * Sprint 19 (Admin role for the App Owner) PR 1 — every successful
 * platform-admin action lands in two places:
 *
 *   1. A structured Cloud Logging line (JSON object with a stable
 *      `msg: "admin_audit"` key). This is the immutable source of
 *      truth — Cloud Logging is append-only, replicated, and out of
 *      reach of any in-app compromise.
 *
 *   2. A row in `admin_audit_log` (migration 0039). This is the
 *      queryable index that powers the in-app "Audit Log" tab (PR
 *      2) — read paths can `WHERE actor_user_id = …` cheaply, which
 *      Cloud Logging cannot.
 *
 * If Cloud Logging and the DB ever disagree, Cloud Logging wins by
 * construction. The DB write happens through `adminDb` (BYPASSRLS)
 * since the runtime role has no INSERT policy on this table — see
 * the write-boundary rationale at the top of migration 0039.
 *
 * Failure model: the helper THROWS on DB-write failure. Admin
 * actions are intentionally low-volume and audit integrity is part
 * of their contract — silently dropping audit rows would turn an
 * accountability surface into a liability. Callers that need
 * "best-effort" audit (we have none today) must handle the throw
 * themselves; the default is fail-loud.
 *
 * The Cloud Logging emit happens BEFORE the DB write so we get a
 * paper trail even when the DB call fails. If the log call itself
 * throws (pino misconfiguration), it propagates — we'd rather a
 * 500 than a silent audit loss.
 */

import type { FastifyRequest } from "fastify";
import { adminAuditLog, type AdminAuditActorRole } from "../../db/schema.js";
import type { Database } from "../../db/index.js";

export interface AdminAuditInput {
  /**
   * Dotted-namespace action key, e.g. "admin.tenants.list",
   * "admin.user.view", "admin.impersonate.start". Stable across
   * the lifetime of the action — used by Cloud Logging filters
   * and the in-app filter dropdown alike.
   */
  action: string;

  /**
   * Who's acting. PR 1 only ever writes "platform" (Joshua's tier).
   * Reserved for V4 Org Admin and beyond — kept on the call surface
   * now so we don't have to add it later.
   */
  actorRole?: AdminAuditActorRole;

  /** Optional pointer to the thing being acted on. */
  targetType?: "org" | "user" | "workspace" | "skill_run" | "audit_log" | (string & {});
  targetId?: string | null;

  /**
   * Free-form payload. Use for diffs ({ before, after }) on write
   * actions and for the filter/page context on list reads
   * ({ limit, offset, filter }). Stored as JSONB; keep it small —
   * this is an index, not a blob store.
   */
  metadata?: Record<string, unknown>;
}

/**
 * Emit a platform-admin audit event. Throws on DB-write failure.
 *
 * Caller-supplied actor info is read from `request.authUser`; the
 * caller MUST have already run `requirePlatformAdmin` (or
 * equivalent) so `authUser` is populated and the admin gate has
 * already been crossed. This helper does NOT re-check admin
 * status — its job is to record the action, not to authorize it.
 */
export async function adminAudit(
  adminDb: Database,
  request: FastifyRequest,
  input: AdminAuditInput
): Promise<void> {
  const authUser = request.authUser;
  if (!authUser) {
    // Should be unreachable — `requirePlatformAdmin` runs first.
    // The throw is louder than a silent skip so a misuse during
    // route refactoring shows up in tests rather than in
    // production gaps.
    throw new Error(
      "adminAudit: request.authUser is not populated — did the route forget requirePlatformAdmin?"
    );
  }

  const actorRole = input.actorRole ?? "platform";
  const requestId = typeof request.id === "string" ? request.id : null;
  // x-forwarded-for first (Cloud Run sets it from the LB);
  // socket.remoteAddress is the in-cluster fallback for dev.
  const xff = request.headers["x-forwarded-for"];
  const ip = (typeof xff === "string" ? xff.split(",")[0]?.trim() : null) ?? request.ip ?? null;
  const userAgent = (request.headers["user-agent"] as string | undefined) ?? null;
  const metadata = input.metadata ?? {};
  const targetType = input.targetType ?? null;
  const targetId = input.targetId ?? null;

  // 1. Cloud Logging FIRST — survives a DB failure.
  //    request.log is pino; one structured line per audit.
  request.log.info(
    {
      msg: "admin_audit",
      action: input.action,
      actorUserId: authUser.id,
      actorRole,
      targetType,
      targetId,
      requestId,
      ip,
      metadata,
    },
    "admin_audit"
  );

  // 2. DB row — the queryable index. Append-only.
  await adminDb.insert(adminAuditLog).values({
    actorUserId: authUser.id,
    actorRole,
    action: input.action,
    targetType,
    targetId,
    requestId,
    ip,
    userAgent,
    metadata,
  });
}
