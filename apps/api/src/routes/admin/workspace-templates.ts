import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import {
  createWorkspaceTemplateSchema,
  updateWorkspaceTemplateSchema,
  type WorkspaceTemplateCandidateListResponse,
  type WorkspaceTemplateListResponse,
} from "@simplesurface/shared";
import { documents, moeRuns, workspaceTemplates, workspaces } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

async function countDocuments(fastify: FastifyInstance, workspaceId: string) {
  const [row] = await fastify.adminDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)));
  return row?.count ?? 0;
}

async function countChats(fastify: FastifyInstance, workspaceId: string) {
  const [row] = await fastify.adminDb
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(moeRuns)
    .where(and(eq(moeRuns.workspaceId, workspaceId), isNull(moeRuns.deletedAt)));
  return row?.count ?? 0;
}

function cleanNullable(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function adminWorkspaceTemplatesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/workspace-templates",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.workspace_templates.list",
      }),
    },
    async () => {
      const rows = await fastify.adminDb
        .select({
          id: workspaceTemplates.id,
          name: workspaceTemplates.name,
          description: workspaceTemplates.description,
          category: workspaceTemplates.category,
          sortOrder: workspaceTemplates.sortOrder,
          isActive: workspaceTemplates.isActive,
          sourceWorkspaceId: workspaceTemplates.sourceWorkspaceId,
          sourceWorkspaceName: workspaces.name,
          publishedAt: workspaceTemplates.publishedAt,
          updatedAt: workspaceTemplates.updatedAt,
        })
        .from(workspaceTemplates)
        .innerJoin(workspaces, eq(workspaces.id, workspaceTemplates.sourceWorkspaceId))
        .orderBy(asc(workspaceTemplates.sortOrder), asc(workspaceTemplates.name));

      const templates = await Promise.all(
        rows.map(async (row) => ({
          ...row,
          sourceWorkspaceName: row.sourceWorkspaceName ?? null,
          documentCount: await countDocuments(fastify, row.sourceWorkspaceId),
          chatCount: await countChats(fastify, row.sourceWorkspaceId),
          publishedAt: row.publishedAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }))
      );

      const response: WorkspaceTemplateListResponse = { templates };
      return response;
    }
  );

  fastify.get(
    "/admin/workspace-template-candidates",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.workspace_templates.candidates",
        getMetadata: (req) => req.query as Record<string, unknown>,
      }),
    },
    async (request, reply) => {
      const query = (request.query as { q?: string }).q?.trim();
      const where = query
        ? or(ilike(workspaces.name, `%${query}%`), ilike(workspaces.description, `%${query}%`))
        : undefined;

      const workspaceRows = await fastify.adminDb
        .select({
          id: workspaces.id,
          name: workspaces.name,
          description: workspaces.description,
          updatedAt: workspaces.updatedAt,
        })
        .from(workspaces)
        .where(where)
        .orderBy(desc(workspaces.updatedAt))
        .limit(100);

      const existingTemplates = await fastify.adminDb
        .select({
          id: workspaceTemplates.id,
          sourceWorkspaceId: workspaceTemplates.sourceWorkspaceId,
        })
        .from(workspaceTemplates);
      const templateIdBySource = new Map(
        existingTemplates.map((template) => [template.sourceWorkspaceId, template.id])
      );

      const workspacesResponse = await Promise.all(
        workspaceRows.map(async (workspace) => ({
          id: workspace.id,
          name: workspace.name,
          description: workspace.description,
          updatedAt: workspace.updatedAt.toISOString(),
          documentCount: await countDocuments(fastify, workspace.id),
          chatCount: await countChats(fastify, workspace.id),
          existingTemplateId: templateIdBySource.get(workspace.id) ?? null,
        }))
      );

      const response: WorkspaceTemplateCandidateListResponse = { workspaces: workspacesResponse };
      return reply.send(response);
    }
  );

  fastify.post(
    "/admin/workspace-templates",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.workspace_templates.publish",
        getTarget: (req) => {
          const body = req.body as { sourceWorkspaceId?: unknown } | undefined;
          return typeof body?.sourceWorkspaceId === "string"
            ? { type: "workspace", id: body.sourceWorkspaceId }
            : null;
        },
        getMetadata: (req) => req.body as Record<string, unknown>,
      }),
    },
    async (request, reply) => {
      const parsed = createWorkspaceTemplateSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

      const [source] = await fastify.adminDb
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, parsed.data.sourceWorkspaceId))
        .limit(1);
      if (!source) return reply.status(404).send({ error: "source_workspace_not_found" });

      const [row] = await fastify.adminDb
        .insert(workspaceTemplates)
        .values({
          sourceWorkspaceId: parsed.data.sourceWorkspaceId,
          name: parsed.data.name,
          description: cleanNullable(parsed.data.description),
          category: cleanNullable(parsed.data.category),
          sortOrder: parsed.data.sortOrder ?? 0,
          isActive: parsed.data.isActive ?? true,
          createdBy: request.authUser!.id,
        })
        .returning();

      return reply.status(201).send(row);
    }
  );

  fastify.patch<{ Params: { id: string } }>(
    "/admin/workspace-templates/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.workspace_templates.update",
        getTarget: (req) => ({ type: "workspace_template", id: (req.params as { id: string }).id }),
        getMetadata: (req) => req.body as Record<string, unknown>,
      }),
    },
    async (request, reply) => {
      const parsed = updateWorkspaceTemplateSchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

      if (parsed.data.sourceWorkspaceId) {
        const [source] = await fastify.adminDb
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, parsed.data.sourceWorkspaceId))
          .limit(1);
        if (!source) return reply.status(404).send({ error: "source_workspace_not_found" });
      }

      const [row] = await fastify.adminDb
        .update(workspaceTemplates)
        .set({
          ...(parsed.data.sourceWorkspaceId
            ? { sourceWorkspaceId: parsed.data.sourceWorkspaceId }
            : {}),
          ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
          ...(parsed.data.description !== undefined
            ? { description: cleanNullable(parsed.data.description) }
            : {}),
          ...(parsed.data.category !== undefined
            ? { category: cleanNullable(parsed.data.category) }
            : {}),
          ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
          ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(eq(workspaceTemplates.id, request.params.id))
        .returning();

      if (!row) return reply.status(404).send({ error: "template_not_found" });
      return reply.send(row);
    }
  );

  fastify.delete<{ Params: { id: string } }>(
    "/admin/workspace-templates/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.workspace_templates.unpublish",
        getTarget: (req) => ({ type: "workspace_template", id: (req.params as { id: string }).id }),
      }),
    },
    async (request, reply) => {
      const [row] = await fastify.adminDb
        .update(workspaceTemplates)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(workspaceTemplates.id, request.params.id))
        .returning({ id: workspaceTemplates.id });
      if (!row) return reply.status(404).send({ error: "template_not_found" });
      return reply.status(204).send();
    }
  );
}
