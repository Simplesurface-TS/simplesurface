/**
 * Studio entitlement — server-side truth for "has this user unlocked
 * Studio?" (Sprint 4 / item A). Never trust the client's gate state:
 * every route that lets a user set up a NEW Studio capability (create
 * an agent / connector / BYOK key) runs `requireStudioEntitlement` as
 * a preHandler, exactly like `requirePlatformAdmin` gates admin routes.
 *
 * `studio_unlock_requests.status = 'paid'` IS the entitlement — no
 * separate boolean column, no cache. Platform admins always pass (the
 * founder building/dogfooding Studio is never locked out of it).
 *
 * The whole check is a no-op (always passes) while
 * `STUDIO_UNLOCK_ENFORCED` is unset — see flag.ts.
 */
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { preHandlerAsyncHookHandler } from "fastify";
import { studioUnlockRequests, users } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { isStudioUnlockEnforced } from "./flag.js";
import type { StudioUnlockRequestStatus } from "../../db/schema.js";

export interface StudioEntitlementStatus {
  entitled: boolean;
  isAdmin: boolean;
  requestStatus: StudioUnlockRequestStatus | "none";
  requestedAt: string | null;
  decidedAt: string | null;
  adminNote: string | null;
}

async function isPlatformAdminUser(fastify: FastifyInstance, userId: string): Promise<boolean> {
  const rows = await fastify.adminDb
    .select({ role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (rows.length === 0) return false;
  return rows[0].role === "admin" || rows[0].isAdmin === true;
}

/**
 * Full entitlement status for the caller — backs both GET
 * /studio-unlock/status (the UI's source of truth for which gate
 * state to render) and the preHandler below. RLS-scoped: a user can
 * only ever read their OWN latest request row.
 */
export async function getStudioEntitlementStatus(
  fastify: FastifyInstance,
  request: FastifyRequest
): Promise<StudioEntitlementStatus> {
  const userId = request.authUser!.id;
  const isAdmin = await isPlatformAdminUser(fastify, userId);

  const latest = await withRLS(
    fastify.db,
    { userId, orgId: request.authUser!.activeOrgId ?? null },
    async (db) => {
      const [row] = await db
        .select({
          status: studioUnlockRequests.status,
          requestedAt: studioUnlockRequests.requestedAt,
          decidedAt: studioUnlockRequests.decidedAt,
          adminNote: studioUnlockRequests.adminNote,
        })
        .from(studioUnlockRequests)
        .where(eq(studioUnlockRequests.userId, userId))
        .orderBy(desc(studioUnlockRequests.createdAt))
        .limit(1);
      return row ?? null;
    }
  );

  const requestStatus = (latest?.status as StudioUnlockRequestStatus | undefined) ?? "none";
  return {
    entitled: isAdmin || requestStatus === "paid",
    isAdmin,
    requestStatus,
    requestedAt: latest?.requestedAt?.toISOString() ?? null,
    decidedAt: latest?.decidedAt?.toISOString() ?? null,
    adminNote: latest?.adminNote ?? null,
  };
}

/**
 * preHandler for routes that create a new Studio capability (agent /
 * connector / BYOK key). No-ops while STUDIO_UNLOCK_ENFORCED is unset.
 * 402 (payment required) reads better than 403 here — the caller isn't
 * forbidden, they just haven't paid.
 */
export function requireStudioEntitlement(fastify: FastifyInstance): preHandlerAsyncHookHandler {
  return async function studioEntitlementGuard(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    if (!isStudioUnlockEnforced()) return;
    if (!request.authUser) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }

    const status = await getStudioEntitlementStatus(fastify, request);
    if (!status.entitled) {
      reply.status(402).send({ error: "studio_locked", requestStatus: status.requestStatus });
      return;
    }
  };
}
