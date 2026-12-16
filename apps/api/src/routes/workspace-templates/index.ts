import type { FastifyInstance } from "fastify";
import type {
  WorkspaceTemplateInstantiationResponse,
  WorkspaceTemplateListResponse,
} from "@simplesurface/shared";
import { instantiateWorkspaceTemplate } from "../../lib/workspace-template-clone.js";
import { listWorkspaceTemplateSummaries } from "../../lib/public-catalog.js";

export default async function workspaceTemplateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/workspace-templates", async (_request, reply) => {
    const response: WorkspaceTemplateListResponse = {
      templates: await listWorkspaceTemplateSummaries(fastify),
    };
    return reply.send(response);
  });

  fastify.post<{ Params: { templateId: string } }>(
    "/workspace-templates/:templateId/instantiate",
    async (request, reply) => {
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;
      if (!orgId) return reply.status(400).send({ error: "active_org_required" });

      const result = await instantiateWorkspaceTemplate(fastify.adminDb, {
        templateId: request.params.templateId,
        userId,
        orgId,
      });

      if (!result) return reply.status(404).send({ error: "template_not_found" });
      const response: WorkspaceTemplateInstantiationResponse = result;
      return reply.status(201).send(response);
    }
  );
}
