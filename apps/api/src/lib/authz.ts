/**
 * Authorization primitives for Blitz.
 *
 * Two scopes:
 *
 *  - App-level: `users.role` gates cross-tenant admin endpoints.
 *  - Workspace-level: `workspace_members.role` gates every
 *    workspace-scoped resource (canvas, docs, files, moe).
 *
 * Every route that reads or mutates a workspace's data MUST call
 * `requireWorkspaceAccess(...)` BEFORE touching the DB. Skipping
 * the check means a logged-in user who knows a workspaceId can
 * read anyone's data — the exact class of bug RLS would also
 * catch, but authz in code gives us clearer error messages and
 * lets us respond with the right HTTP code.
 *
 * Sprint 7.2 shape: every helper takes a `db: Database` handle
 * rather than the FastifyInstance. The runtime role now has no
 * BYPASSRLS, so `getWorkspaceRole`'s underlying `workspace_members`
 * query MUST run inside a `withRLS(...)` transaction with the
 * caller's session variables set. Callers therefore pass the
 * transaction handle (`tx`) they already opened for the rest of
 * the handler's work:
 *
 *   return withRLS(fastify.db, { userId, orgId }, async (tx) => {
 *     const access = await requireWorkspaceAccess(tx, reply, wsId, userId);
 *     if (!access) return;
 *     // …tenant queries on the same `tx`
 *   });
 *
 * The admin-only helper (`requireAdmin`) reads `users` which is
 * intentionally RLS-free; it can safely be called with either
 * `fastify.db` / `fastify.adminDb` or inside a withRLS tx.
 */

import type { FastifyReply } from "fastify";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { documents, moeRuns, users, workspaceMembers, workspaces } from "../db/schema.js";
import type { UserRole, WorkspaceRole, WorkspaceStatus } from "../db/schema.js";
import type { Database } from "../db/index.js";

/**
 * Numeric weight per workspace role so comparisons like
 * "this route needs editor or higher" are a single integer check.
 */
const WORKSPACE_ROLE_WEIGHT: Record<WorkspaceRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

/**
 * Resolved workspace access. Returned by `requireWorkspaceAccess`
 * on success — callers can branch on `role` for finer-grained
 * checks inside a route handler.
 */
export interface WorkspaceAccess {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
}

/**
 * Look up the caller's role in the given workspace. Returns `null`
 * if the user has no membership row.
 *
 * Kept exported for reuse in admin routes where we want to know
 * access without rejecting.
 */
export async function getWorkspaceRole(
  db: Database,
  workspaceId: string,
  userId: string
): Promise<WorkspaceRole | null> {
  const rows = await db
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);

  if (rows.length === 0) return null;
  const role = rows[0].role as WorkspaceRole;
  if (!(role in WORKSPACE_ROLE_WEIGHT)) {
    // Defensive: the CHECK constraint in migration 0004 should
    // make this unreachable. Treat as no-access.
    return null;
  }
  return role;
}

/**
 * Guard a workspace-scoped route. On access, returns the user's
 * role. On denial, sends a 404 (never 403) and returns null so
 * the caller can early-exit. 404 beats 403 because it doesn't
 * leak that the workspace exists at all.
 */
export async function requireWorkspaceAccess(
  db: Database,
  reply: FastifyReply,
  workspaceId: string,
  userId: string,
  options: { minRole?: WorkspaceRole } = {}
): Promise<WorkspaceAccess | null> {
  const role = await getWorkspaceRole(db, workspaceId, userId);
  if (!role) {
    reply.status(404).send({ error: "workspace_not_found" });
    return null;
  }
  if (options.minRole) {
    const needed = WORKSPACE_ROLE_WEIGHT[options.minRole];
    const have = WORKSPACE_ROLE_WEIGHT[role];
    if (have < needed) {
      // Role exists but is insufficient — this IS a real 403,
      // because denying with 404 would be misleading (the user
      // knows the workspace exists since they're a member).
      reply.status(403).send({
        error: "insufficient_role",
        requiredRole: options.minRole,
        currentRole: role,
      });
      return null;
    }
  }
  return { workspaceId, userId, role };
}

/**
 * Guard an app-level admin route. Returns true on access, or
 * sends 403 and returns false on denial. Reads `users` (RLS-free),
 * so either `fastify.db` or `fastify.adminDb` is valid — admin
 * routes pass `adminDb` for consistency with the rest of the
 * admin handler's elevated reads.
 */
export async function requireAdmin(
  db: Database,
  reply: FastifyReply,
  userId: string
): Promise<boolean> {
  const rows = await db
    .select({ role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  // Sprint 13 (C5): accept either signal — the legacy `role` string
  // column OR the BOOLEAN `is_admin` (migration 0021). Both this
  // helper (used by the ops smoke-test routes) and
  // `requirePlatformAdmin` (every audited admin route) read this same
  // two-signal shape, so the admin gate is defined in one place. A
  // user promoted via PATCH /admin/users/:id/role flips `role` to
  // 'admin'.
  const ok = rows.length > 0 && (rows[0].role === "admin" || rows[0].isAdmin === true);
  if (!ok) {
    reply.status(403).send({ error: "admin_required" });
    return false;
  }
  return true;
}

/**
 * List all workspaces a user has any role in. Used by
 * GET /workspaces so invited members (not just owners) see the
 * workspaces they belong to.
 *
 * Must be called inside a `withRLS(..., { userId, orgId }, ...)`
 * block — the `workspace_members` read is RLS-gated.
 *
 * Sprint 17.4.1: results are ordered by `workspace_members.position`
 * ASC — the per-user sort order set by the dnd-kit sidebar via
 * POST /workspaces/reorder. Tie-breaker on `joined_at` so two rows
 * with the same position (only happens for fresh post-migration
 * memberships before any reorder) come back deterministically.
 *
 * Sprint 3 (G-1): `status` defaults to `"active"` so the sidebar tree
 * and dashboard cards never see archived workspaces unless a caller
 * explicitly asks for `"archived"` (the dashboard's Archived filter)
 * or `"all"` (not currently used by any client, kept for completeness /
 * future admin tooling).
 */
export async function listUserWorkspaces(
  db: Database,
  userId: string,
  status: WorkspaceStatus | "all" = "active",
  /**
   * K3 (collaboration on): each row also carries `people` (how many are in it, as the caller can see them: members,
   * plus open invites for the owner, whom RLS alone lets read them) and the owner's name, for the people marker and
   * the "Priya's" by-line; and joining counts as activity, so a workspace someone just added you to is at the top of
   * Recent. Off, the rows are exactly as before.
   */
  opts: { people?: boolean } = {}
) {
  // Home v3 — the caller's latest Moe run and the latest live document save
  // per workspace, as one LIMIT 1 lateral each: moe_runs off
  // moe_runs_workspace_last_message_idx (newest rows first, stopping at the
  // caller's), documents off the
  // partial documents_workspace_format_idx (live documents only, top-N sort
  // of ~30 rows). Real cost is small (about 35 ms at 500 workspaces), but the
  // RLS policy's subplan is priced at ~1,100 per row, so the plan's estimate
  // crosses Postgres's JIT thresholds above ~85 workspaces and JIT compiling
  // then costs ~1 s. JIT is switched off for this one transaction (SET LOCAL
  // only lasts until the withRLS transaction ends). Measured on a scratch DB:
  // see the Home v3 hand-back, "Review fixes".
  await db.execute(sql`SET LOCAL jit = off`);
  const latestRun = db
    .select({ status: moeRuns.status, lastMessageAt: moeRuns.lastMessageAt })
    .from(moeRuns)
    // The caller's own latest chat: chats are private (K2), so a colleague's run neither marks live work nor moves
    // the workspace up the list.
    .where(
      and(
        eq(moeRuns.workspaceId, workspaces.id),
        eq(moeRuns.userId, userId),
        isNull(moeRuns.deletedAt)
      )
    )
    .orderBy(desc(moeRuns.lastMessageAt))
    .limit(1)
    .as("latest_run");
  const latestDoc = db
    .select({ updatedAt: documents.updatedAt })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaces.id), isNull(documents.deletedAt)))
    .orderBy(desc(documents.updatedAt))
    .limit(1)
    .as("latest_doc");

  const query = db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      description: workspaces.description,
      ownerId: workspaces.ownerId,
      createdAt: workspaces.createdAt,
      updatedAt: workspaces.updatedAt,
      role: workspaceMembers.role,
      position: workspaceMembers.position,
      // Sprint 17.4.2 — per-user folder assignment from
      // workspace_members.folder_id (null = loose top level).
      folderId: workspaceMembers.folderId,
      status: workspaces.status,
      latestRunStatus: latestRun.status,
      latestRunAt: latestRun.lastMessageAt,
      latestDocAt: latestDoc.updatedAt,
      joinedAt: workspaceMembers.joinedAt,
      // Off, two constants: the list costs what it did.
      peopleCount: opts.people
        ? sql<number>`(
            (SELECT count(*) FROM workspace_members pm WHERE pm.workspace_id = ${workspaces.id})
            + (SELECT count(*) FROM workspace_invites pi
                WHERE pi.workspace_id = ${workspaces.id}
                  AND pi.claimed_at IS NULL AND pi.cancelled_at IS NULL AND pi.expires_at > now())
          )::int`
        : sql<number>`0`,
      ownerName: opts.people
        ? sql<string | null>`(SELECT ou.name FROM users ou WHERE ou.id = ${workspaces.ownerId})`
        : sql<string | null>`NULL`,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .leftJoinLateral(latestRun, sql`true`)
    .leftJoinLateral(latestDoc, sql`true`);

  const whereClause =
    status === "all"
      ? eq(workspaceMembers.userId, userId)
      : and(eq(workspaceMembers.userId, userId), eq(workspaces.status, status));

  const rows = await query
    .where(whereClause)
    .orderBy(workspaceMembers.position, workspaceMembers.joinedAt);

  return rows.map(
    ({ latestRunStatus, latestRunAt, latestDocAt, joinedAt, peopleCount, ownerName, ...w }) => ({
      ...w,
      ...(opts.people ? { people: { count: Number(peopleCount), ownerName } } : {}),
      // The latest real activity: the caller's latest Moe message there (chats
      // are private), or the latest save of a document not in the bin by
      // anyone; a workspace with neither counts from its creation. Not
      // `updated_at`: archive/unarchive and renames bump it, and they are not
      // work (Home v3 walk P8: an unarchived workspace jumped to the top).
      lastActivityAt: latestActivity([
        w.createdAt,
        latestRunAt,
        latestDocAt,
        opts.people ? joinedAt : null,
      ]),
      // The caller's latest Moe run, so the switcher can mark live work without a
      // request per workspace (the client applies the stale-run window).
      latestRun:
        latestRunStatus && latestRunAt
          ? { status: latestRunStatus, lastMessageAt: latestRunAt.toISOString() }
          : null,
    })
  );
}

/** The latest of some timestamps, as ISO; nulls are skipped. */
export function latestActivity(times: (Date | null | undefined)[]): string {
  const ms = Math.max(...times.map((t) => (t ? t.getTime() : 0)));
  return new Date(ms).toISOString();
}

/**
 * Role-weight comparator for places that need to check rank
 * outside a route handler (e.g. eval fixtures, tests).
 */
export function workspaceRoleAtLeast(actual: WorkspaceRole, minimum: WorkspaceRole): boolean {
  return WORKSPACE_ROLE_WEIGHT[actual] >= WORKSPACE_ROLE_WEIGHT[minimum];
}

/** Re-export for callers that just need the types. */
export type { UserRole, WorkspaceRole };
