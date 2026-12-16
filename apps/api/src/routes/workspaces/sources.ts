/**
 * Moe sources + citations endpoints.
 *
 * Sprint 5 companion to the `moe_sources` + `moe_citations` tables.
 * Three routes:
 *
 *   GET  /workspaces/:workspaceId/sessions/:sessionId/sources
 *        → Source[]   (sorted by numeric part of source_id ASC)
 *
 *   GET  /workspaces/:workspaceId/sessions/:sessionId/citations
 *        [?artifact_type=block&artifact_id=<id>]
 *        → Citation[]
 *
 *   POST /workspaces/:workspaceId/citations
 *        body { session_id, artifact_type, artifact_id, source_ids[] }
 *        → { created: number }
 *
 * All routes:
 *  - JWT-auth via `fastify.authenticate`
 *  - Entire handler runs inside `withRLS(..., { userId, orgId }, ...)`
 *    so both the authz workspace_members lookup and the subsequent
 *    tenant reads share session vars. Sprint 7.2 change: authz moved
 *    inside the tx so it works under the runtime role.
 */

import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { moeCitations, moeSources, type CitationArtifactType } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { sourceSite } from "@simplesurface/shared";

const postCitationsBodySchema = z.object({
  session_id: z.string().uuid(),
  artifact_type: z.enum(["block", "document", "sheet", "slide", "chat"]),
  artifact_id: z.string().min(1).max(256),
  source_ids: z
    .array(z.string().regex(/^s\d+$/))
    .min(1)
    .max(200),
});

const citationsQuerySchema = z.object({
  artifact_type: z.enum(["block", "document", "sheet", "slide", "chat"]).optional(),
  artifact_id: z.string().min(1).max(256).optional(),
});

/**
 * Sort source rows by the numeric suffix of `source_id` (s1, s2,
 * s10, s11 …). Raw DB text ordering puts "s10" before "s2", which
 * would break the sources panel's display order.
 */
function sortBySourceIdNumeric<T extends { sourceId: string }>(rows: T[]): T[] {
  const parseSuffix = (sid: string) => {
    const m = /^s(\d+)$/.exec(sid);
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };
  return [...rows].sort((a, b) => parseSuffix(a.sourceId) - parseSuffix(b.sourceId));
}

export default async function sourcesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * List the sources Moe surfaced during the given run.
   * Viewer role is sufficient — reading provenance is a read-only
   * concern.
   */
  fastify.get<{ Params: { workspaceId: string; sessionId: string } }>(
    "/workspaces/:workspaceId/sessions/:sessionId/sources",
    async (request, reply) => {
      const { workspaceId, sessionId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsedSessionId = z.string().uuid().safeParse(sessionId);
      if (!parsedSessionId.success) {
        return reply.status(400).send({ error: "invalid_session_id" });
      }

      const rows = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;
        return tx
          .select({
            id: moeSources.id,
            sourceId: moeSources.sourceId,
            url: moeSources.url,
            title: moeSources.title,
            publishedAt: moeSources.publishedAt,
            excerpt: moeSources.excerpt,
            createdAt: moeSources.createdAt,
          })
          .from(moeSources)
          .where(
            and(
              eq(moeSources.workspaceId, workspaceId),
              eq(moeSources.sessionId, parsedSessionId.data)
            )
          );
      });

      if (rows === null) return;

      return sortBySourceIdNumeric(rows).map((r) => ({
        id: r.id,
        source_id: r.sourceId,
        url: r.url,
        title: r.title,
        published_at: r.publishedAt ? r.publishedAt.toISOString() : null,
        excerpt: r.excerpt,
        // The publisher, as the chat's chips name it (Source.site, LEAD-CONTRACT.md §8.3): the host of the page.
        site: sourceSite(r.url),
        created_at: r.createdAt.toISOString(),
      }));
    }
  );

  /**
   * List citations for the session, optionally filtered by
   * (artifact_type, artifact_id). Both filters optional: if
   * `artifact_id` is set without `artifact_type`, we still apply
   * just the id filter (the id shape disambiguates).
   */
  fastify.get<{
    Params: { workspaceId: string; sessionId: string };
    Querystring: { artifact_type?: string; artifact_id?: string };
  }>("/workspaces/:workspaceId/sessions/:sessionId/citations", async (request, reply) => {
    const { workspaceId, sessionId } = request.params;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    const parsedSessionId = z.string().uuid().safeParse(sessionId);
    if (!parsedSessionId.success) {
      return reply.status(400).send({ error: "invalid_session_id" });
    }
    const parsedQuery = citationsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.status(400).send({ error: parsedQuery.error.flatten() });
    }
    const { artifact_type, artifact_id } = parsedQuery.data;

    const rows = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;

      const predicates = [
        eq(moeCitations.workspaceId, workspaceId),
        eq(moeCitations.sessionId, parsedSessionId.data),
      ];
      if (artifact_type) predicates.push(eq(moeCitations.artifactType, artifact_type));
      if (artifact_id) predicates.push(eq(moeCitations.artifactId, artifact_id));
      return tx
        .select({
          id: moeCitations.id,
          sourceId: moeCitations.sourceId,
          artifactType: moeCitations.artifactType,
          artifactId: moeCitations.artifactId,
          createdAt: moeCitations.createdAt,
        })
        .from(moeCitations)
        .where(and(...predicates));
    });

    if (rows === null) return;

    return rows.map((r) => ({
      id: r.id,
      source_id: r.sourceId,
      artifact_type: r.artifactType as CitationArtifactType,
      artifact_id: r.artifactId,
      created_at: r.createdAt.toISOString(),
    }));
  });

  /**
   * Write citation edges for a freshly applied mutation tool. The
   * frontend calls this AFTER it has applied a canvas / doc / sheet
   * / slide mutation locally — the tool execute is a server-validate-
   * only no-op (per Sprint 3), so the server doesn't know the edge
   * exists unless the frontend tells it. Idempotent on the unique
   * index: a replayed POST returns `{ created: 0 }`.
   */
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/citations",
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsed = postCitationsBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { session_id, artifact_type, artifact_id, source_ids } = parsed.data;

      // Dedupe client-side in case the caller sent s1, s1 (would
      // hit the unique index on row 2 and waste a roundtrip).
      const uniqueSourceIds = Array.from(new Set(source_ids));

      const inserted = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        return tx
          .insert(moeCitations)
          .values(
            uniqueSourceIds.map((sid) => ({
              workspaceId,
              sessionId: session_id,
              sourceId: sid,
              artifactType: artifact_type,
              artifactId: artifact_id,
            }))
          )
          .onConflictDoNothing({
            target: [
              moeCitations.workspaceId,
              moeCitations.sessionId,
              moeCitations.sourceId,
              moeCitations.artifactType,
              moeCitations.artifactId,
            ],
          })
          .returning({ id: moeCitations.id });
      });

      if (inserted === null) return;
      return { created: inserted.length };
    }
  );
}
