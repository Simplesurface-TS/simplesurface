/**
 * GET /admin/audit-log — Sprint 19 (Admin role) PR 2.
 *
 * Paginated read of the admin_audit_log table (migration 0039) joined
 * to users so each row carries the actor's email + name without a
 * second round-trip from the frontend.
 *
 * Filters (all optional, AND-combined):
 *   - actorUserId  — narrow to one admin
 *   - action       — exact-match on the dotted action key
 *   - targetType   — 'org' | 'user' | ...
 *   - targetId     — pinpoints an audit row's target (UUID or other)
 *   - sinceIso     — only entries created at or after this ISO timestamp
 *   - changesOnly  — "true" hides read rows (`*.view`, `*.list`, …) except the
 *                    sensitive reads that are still audited
 *
 * Pagination:
 *   - limit  (1..200, default 50) — kept modest because each row carries
 *     JSONB metadata and we don't want a 10k-row admin page to OOM the
 *     web worker.
 *   - offset (>= 0, default 0)
 *
 * Response shape:
 *   {
 *     entries: AuditEntry[],   // page rows, newest first
 *     limit: number,
 *     offset: number,
 *     hasMore: boolean,        // true if a peek-ahead row was found
 *     actors: {id,email,name}[] // everyone in the log (first page only)
 *   }
 *
 * The `hasMore` flag is derived without a separate COUNT(*) — we
 * select `limit + 1` rows and pop the tail. COUNT(*) on a growing
 * audit table is wasteful for "next-page?" UX; an explicit total
 * stays cheap as a follow-up if a real "page 47 of 280" affordance
 * lands later.
 *
 * Note: this route writes its OWN audit row (action `admin.audit.list`)
 * before the body runs. Yes, that means viewing the audit log shows up
 * in the audit log — that's exactly the discipline the surface needs.
 * Filter payloads (the query string) get echoed into the audit row's
 * metadata so we can see who searched for what.
 */

import { and, desc, eq, gte, inArray, notLike, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { adminAuditLog, users } from "../../db/schema.js";
import {
  requirePlatformAdmin,
  SENSITIVE_READ_ACTIONS,
} from "../../lib/admin/require-platform-admin.js";

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  actorUserId: z.string().uuid().optional(),
  action: z.string().min(1).max(120).optional(),
  targetType: z.string().min(1).max(40).optional(),
  targetId: z.string().min(1).max(120).optional(),
  sinceIso: z.string().datetime().optional(),
  changesOnly: z.enum(["true", "false"]).optional(),
});

/** Action-name endings that mark a read: old rows written before reads were skipped. */
const READ_ACTION_PATTERNS = ["%.view", "%.list", "%.overview", "%.health", "%.current"];

/** Hides old read rows (page views), keeping the sensitive reads that are still audited. */
export function changesOnlyPredicate() {
  const keep = Object.keys(SENSITIVE_READ_ACTIONS);
  return or(
    inArray(adminAuditLog.action, keep),
    and(...READ_ACTION_PATTERNS.map((pattern) => notLike(adminAuditLog.action, pattern)))
  )!;
}

export default async function adminAuditLogRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/audit-log",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.audit.list",
        // Echo the filter payload into the audit metadata so a later
        // analyst can see "who queried what" — useful when a Platform
        // Owner is investigating a specific user's history and we want
        // to know which admin pulled the report.
        getMetadata: (req) => {
          const q = (req.query ?? {}) as Record<string, unknown>;
          return {
            filter: {
              actorUserId: q.actorUserId ?? null,
              action: q.action ?? null,
              targetType: q.targetType ?? null,
              targetId: q.targetId ?? null,
              sinceIso: q.sinceIso ?? null,
              changesOnly: q.changesOnly ?? null,
            },
            page: { limit: q.limit ?? 50, offset: q.offset ?? 0 },
          };
        },
      }),
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({
          error: "invalid_query",
          details: parsed.error.flatten(),
        });
      }
      const { limit, offset, actorUserId, action, targetType, targetId, sinceIso, changesOnly } =
        parsed.data;

      // Build the WHERE clause from the optional filters. `and()` with
      // no predicates is undefined; the .where() call only happens
      // when at least one filter is present.
      const predicates = [];
      if (actorUserId) predicates.push(eq(adminAuditLog.actorUserId, actorUserId));
      if (action) predicates.push(eq(adminAuditLog.action, action));
      if (targetType) predicates.push(eq(adminAuditLog.targetType, targetType));
      if (targetId) predicates.push(eq(adminAuditLog.targetId, targetId));
      if (sinceIso) predicates.push(gte(adminAuditLog.createdAt, new Date(sinceIso)));

      if (changesOnly === "true") predicates.push(changesOnlyPredicate());

      // Select limit+1 to derive hasMore without a separate COUNT(*).
      const baseQuery = fastify.adminDb
        .select({
          id: adminAuditLog.id,
          createdAt: adminAuditLog.createdAt,
          actorUserId: adminAuditLog.actorUserId,
          actorRole: adminAuditLog.actorRole,
          actorEmail: users.email,
          actorName: users.name,
          action: adminAuditLog.action,
          targetType: adminAuditLog.targetType,
          targetId: adminAuditLog.targetId,
          requestId: adminAuditLog.requestId,
          ip: adminAuditLog.ip,
          metadata: adminAuditLog.metadata,
        })
        .from(adminAuditLog)
        .leftJoin(users, eq(users.id, adminAuditLog.actorUserId))
        .orderBy(desc(adminAuditLog.createdAt))
        .limit(limit + 1)
        .offset(offset);

      const rows =
        predicates.length === 0
          ? await baseQuery
          : await baseQuery.where(predicates.length === 1 ? predicates[0] : and(...predicates));

      const hasMore = rows.length > limit;
      const entries = hasMore ? rows.slice(0, limit) : rows;

      // Belt-and-braces: keep the SQL planner happy with a sentinel
      // reference to `sql` so this import isn't elided by tsc if the
      // route ever drops the only sql`` usage. (No-op at runtime.)
      void sql;

      // People who appear in the log, for the page's person filter (first page only).
      const actors =
        offset > 0
          ? []
          : await fastify.adminDb
              .select({ id: adminAuditLog.actorUserId, email: users.email, name: users.name })
              .from(adminAuditLog)
              .leftJoin(users, eq(users.id, adminAuditLog.actorUserId))
              .groupBy(adminAuditLog.actorUserId, users.email, users.name)
              .orderBy(users.email);

      return { entries, limit, offset, hasMore, actors };
    }
  );
}
