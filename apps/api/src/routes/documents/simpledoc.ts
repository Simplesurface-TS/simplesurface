/**
 * simple.docs — agent read.
 *
 *   GET  /documents/:id/simpledoc          → { markdown, json, version, wordCount }
 *
 * RLS-scoped; requires workspace membership. (Moe's writes go through the in-process write path,
 * routes/documents/simpledoc-sections.ts.)
 */
import type { FastifyPluginAsync } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { docToMarkdown, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { documents, simpleDocs } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";

const simpledocAgentRoutes: FastifyPluginAsync = async (fastify) => {
  const auth = { onRequest: [fastify.authenticate] };

  // ── GET /documents/:id/simpledoc ─────────────────────────────────
  fastify.get<{ Params: { id: string } }>(
    "/documents/:id/simpledoc",
    auth,
    async (request, reply) => {
      const { id } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [doc] = await tx
          .select({ workspaceId: documents.workspaceId, format: documents.format })
          .from(documents)
          .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
          .limit(1);
        if (!doc) return reply.status(404).send({ error: "document_not_found" });
        if (doc.format !== "simpledoc") {
          return reply.status(400).send({ error: "not_a_simpledoc" });
        }
        const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId);
        if (!access) return;

        const [row] = await tx
          .select({
            contentJson: simpleDocs.contentJson,
            wordCount: simpleDocs.wordCount,
            version: simpleDocs.version,
          })
          .from(simpleDocs)
          .where(eq(simpleDocs.documentId, id))
          .limit(1);
        if (!row) return reply.status(404).send({ error: "document_not_found" });

        const json = row.contentJson as SimpleDocJSON;
        return reply.send({
          markdown: docToMarkdown(json),
          json,
          version: row.version,
          wordCount: row.wordCount,
        });
      });
    }
  );
};

export default simpledocAgentRoutes;
