/**
 * Admin tenants endpoints — Sprint 19 (Admin role) PR 2.
 *
 * GET /admin/tenants            list every org with rollup metrics
 * GET /admin/tenants/:orgId     drill-in: same row + workspaces + members
 *
 * Both routes are gated by `requirePlatformAdmin` and emit an audit
 * row before the body runs. Reads use `fastify.adminDb` (BYPASSRLS)
 * — orgs / workspace_members reads must span every tenant by
 * definition, which is the case the ESLint allowlist for adminDb
 * exists to admit.
 */

import { eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { orgs, users, workspaces, workspaceMembers, moeRuns } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

/**
 * Shape returned per row of GET /admin/tenants. `createdAt` /
 * `lastActiveAt` are JS `Date` objects on the server side; Fastify
 * serialises them to ISO strings on the wire. The wire-shape type
 * for frontend consumers lives in `apps/web/app/(admin)/admin/
 * tenants/page.tsx` and uses `string`.
 */
export interface AdminTenantRow {
  id: string;
  clerkOrgId: string;
  name: string;
  plan: string;
  isPersonal: boolean;
  memberCount: number;
  workspaceCount: number;
  lastActiveAt: Date | string | null;
  createdAt: Date | string;
}

const paramsSchema = z.object({
  orgId: z.string().uuid(),
});

export default async function adminTenantsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /admin/tenants
   *
   * Single GROUP BY query — joins orgs to workspaces, workspace_members,
   * and skill_runs to derive the rollup metrics in one round-trip. With
   * ~hundreds of orgs we're not paginating yet; revisit when we cross
   * the page-fold threshold (~500+ tenants).
   *
   * Soft-deleted orgs (orgs.deleted_at IS NOT NULL) are filtered out —
   * an admin looking at "all tenants" doesn't want the Clerk-side
   * deletion noise. A future "show deleted" toggle can flip the filter
   * via query param.
   */
  fastify.get(
    "/admin/tenants",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.tenants.list",
      }),
    },
    async () => {
      // COUNT(DISTINCT) inside one aggregate query is correct here:
      // an org has 1..N workspaces, each with 1..N members, so a naive
      // COUNT() would multiply rows. DISTINCT collapses the cartesian.
      const rows = await fastify.adminDb
        .select({
          id: orgs.id,
          clerkOrgId: orgs.clerkOrgId,
          name: orgs.name,
          plan: orgs.plan,
          isPersonal: orgs.isPersonal,
          createdAt: orgs.createdAt,
          workspaceCount: sql<number>`COUNT(DISTINCT ${workspaces.id})::int`,
          memberCount: sql<number>`COUNT(DISTINCT ${workspaceMembers.userId})::int`,
          lastActiveAt: sql<string | null>`MAX(${moeRuns.startedAt})`,
        })
        .from(orgs)
        .leftJoin(workspaces, eq(workspaces.orgId, orgs.id))
        .leftJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
        .leftJoin(moeRuns, eq(moeRuns.workspaceId, workspaces.id))
        .where(isNull(orgs.deletedAt))
        .groupBy(orgs.id)
        .orderBy(sql`${orgs.createdAt} DESC`);

      return { tenants: rows satisfies AdminTenantRow[] };
    }
  );

  /**
   * GET /admin/tenants/:orgId
   *
   * Drill-in. Three queries (kept separate so each is index-served):
   *   1. The org row + its rollup metrics (same shape as the list).
   *   2. Workspaces in this org, each with owner email + last-active.
   *   3. Distinct members across all workspaces in this org, with
   *      their email + name + best role across memberships.
   *
   * The audit row's target is the org id — the audit-log filter can
   * pivot off `target_type='org' AND target_id=:orgId` to surface
   * "every admin action against this tenant".
   */
  fastify.get<{ Params: { orgId: string } }>(
    "/admin/tenants/:orgId",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.tenants.view",
        getTarget: (req) => ({
          type: "org",
          id: (req.params as { orgId: string }).orgId,
        }),
      }),
    },
    async (request, reply) => {
      const parsed = paramsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_org_id" });
      }
      const { orgId } = parsed.data;

      const orgRows = await fastify.adminDb
        .select({
          id: orgs.id,
          clerkOrgId: orgs.clerkOrgId,
          name: orgs.name,
          plan: orgs.plan,
          isPersonal: orgs.isPersonal,
          createdAt: orgs.createdAt,
          workspaceCount: sql<number>`COUNT(DISTINCT ${workspaces.id})::int`,
          memberCount: sql<number>`COUNT(DISTINCT ${workspaceMembers.userId})::int`,
          lastActiveAt: sql<string | null>`MAX(${moeRuns.startedAt})`,
        })
        .from(orgs)
        .leftJoin(workspaces, eq(workspaces.orgId, orgs.id))
        .leftJoin(workspaceMembers, eq(workspaceMembers.workspaceId, workspaces.id))
        .leftJoin(moeRuns, eq(moeRuns.workspaceId, workspaces.id))
        .where(eq(orgs.id, orgId))
        .groupBy(orgs.id)
        .limit(1);

      if (orgRows.length === 0) {
        return reply.status(404).send({ error: "tenant_not_found" });
      }

      // Workspaces in this org with owner + last-active.
      const workspaceRows = await fastify.adminDb
        .select({
          id: workspaces.id,
          name: workspaces.name,
          ownerId: workspaces.ownerId,
          ownerEmail: users.email,
          ownerName: users.name,
          createdAt: workspaces.createdAt,
          lastActiveAt: sql<string | null>`MAX(${moeRuns.startedAt})`,
        })
        .from(workspaces)
        .innerJoin(users, eq(users.id, workspaces.ownerId))
        .leftJoin(moeRuns, eq(moeRuns.workspaceId, workspaces.id))
        .where(eq(workspaces.orgId, orgId))
        .groupBy(workspaces.id, users.email, users.name)
        .orderBy(sql`${workspaces.createdAt} DESC`);

      // Distinct members across this org's workspaces. A user can be
      // in multiple workspaces with different roles; we surface the
      // highest-rank role (owner > editor > viewer) per user via
      // MIN(CASE …) on a synthetic ordinal. Keeping the role ladder
      // here rather than reaching into authz.ts because the ladder is
      // a display concern, not an authorization one.
      const memberRows = await fastify.adminDb
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          highestRole: sql<string>`MIN(CASE ${workspaceMembers.role}
            WHEN 'owner' THEN 1
            WHEN 'editor' THEN 2
            WHEN 'viewer' THEN 3
            ELSE 4
          END)`,
          firstJoinedAt: sql<string>`MIN(${workspaceMembers.joinedAt})`,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaces.orgId, orgId))
        .groupBy(users.id, users.email, users.name)
        .orderBy(sql`MIN(${workspaceMembers.joinedAt}) ASC`);

      // Map the highest-role ordinal back to a string for the client.
      const ROLE_BY_RANK: Record<string, string> = {
        "1": "owner",
        "2": "editor",
        "3": "viewer",
        "4": "unknown",
      };
      const members = memberRows.map((r) => ({
        userId: r.userId,
        email: r.email,
        name: r.name,
        role: ROLE_BY_RANK[String(r.highestRole)] ?? "unknown",
        firstJoinedAt: r.firstJoinedAt,
      }));

      return {
        tenant: orgRows[0],
        workspaces: workspaceRows,
        members,
      };
    }
  );
}
