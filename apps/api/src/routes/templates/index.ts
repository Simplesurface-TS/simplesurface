import type { FastifyInstance } from "fastify";
import { and, eq, isNull, or } from "drizzle-orm";
import { canvasTemplates } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { createTemplateSchema } from "@simplesurface/shared";

/**
 * Sprint 12.6 (D1.3) — every endpoint here runs inside `withRLS`
 * so the policy added in migration 0018 is the canonical access
 * gate. Pre-12.6 these used `fastify.db` directly (no session
 * vars), which meant the policy fell back to "no rows visible"
 * once it was enabled — every list query would have silently
 * returned empty. Wrapping in withRLS sets app.current_user_id
 * + app.current_org_id so the `org_id IS NULL OR org_id =
 * current_org` predicate evaluates correctly.
 *
 * Inserts always set `org_id` from the caller's active org. The
 * "publish a global template" admin path is left as a TODO —
 * when it ships it should set org_id = NULL explicitly through
 * an admin-only route.
 */
export default async function templateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  // GET /templates — RLS scopes to (global OR caller's org).
  fastify.get("/templates", async (request) => {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, (tx) =>
      tx
        .select()
        .from(canvasTemplates)
        .where(
          orgId
            ? or(isNull(canvasTemplates.orgId), eq(canvasTemplates.orgId, orgId))
            : isNull(canvasTemplates.orgId)
        )
        .orderBy(canvasTemplates.name)
    );
  });

  // GET /templates/:id
  fastify.get("/templates/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [template] = await tx
        .select()
        .from(canvasTemplates)
        .where(
          and(
            eq(canvasTemplates.id, id),
            orgId
              ? or(isNull(canvasTemplates.orgId), eq(canvasTemplates.orgId, orgId))
              : isNull(canvasTemplates.orgId)
          )
        )
        .limit(1);

      if (!template) {
        return reply.status(404).send({ error: "Template not found" });
      }

      return template;
    });
  });

  // POST /templates — every new template is tenant-scoped.
  fastify.post("/templates", async (request, reply) => {
    const parsed = createTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    const { name, description, category, blocks } = parsed.data;

    const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [template] = await tx
        .insert(canvasTemplates)
        .values({
          // Sprint 12.6 (D1.3): orgId always non-null on user-created
          // templates. The "publish global" path doesn't exist yet
          // (TODO: admin-only route that explicitly sets orgId=null).
          orgId,
          name,
          description: description ?? null,
          category: category ?? null,
          blocks,
          createdBy: userId,
        })
        .returning();

      return template;
    });
    return reply.status(201).send(created);
  });

  // DELETE /templates/:id
  fastify.delete("/templates/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // Flush the response AFTER the RLS tx commits (#641/#655 pattern):
    // interim 404/403 reply + `return null`; the 204 waits for the commit.
    const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [template] = await tx
        .select()
        .from(canvasTemplates)
        .where(
          and(
            eq(canvasTemplates.id, id),
            orgId
              ? or(isNull(canvasTemplates.orgId), eq(canvasTemplates.orgId, orgId))
              : isNull(canvasTemplates.orgId)
          )
        )
        .limit(1);

      if (!template) {
        reply.status(404).send({ error: "Template not found" });
        return false;
      }

      if (template.isBuiltin) {
        reply.status(403).send({ error: "Cannot delete builtin templates" });
        return false;
      }

      if (template.createdBy !== userId) {
        reply.status(403).send({ error: "Not authorized" });
        return false;
      }

      await tx.delete(canvasTemplates).where(eq(canvasTemplates.id, id));

      return true;
    });
    if (!ok) return;
    return reply.status(204).send();
  });
}
