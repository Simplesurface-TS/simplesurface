/**
 * Looks S7, "your template becomes a look": a workspace's own looks.
 *
 *   POST   /workspaces/:id/looks/from-template  { documentId }   owner or editor → { look: LookSummary, checks }
 *          documentId: a .pptx/.potx already uploaded to this workspace (MAX_TEMPLATE_BYTES at most). Its look is read
 *          by code (template-reader/template-to-look.ts) and kept as `ws-<uuid>`. `checks` says what was changed to
 *          read (contrast fixes) and which face each of the template's is shown in on screen (fonts mapped from → to).
 *   GET    /workspaces/:id/looks                 any member → { looks: LookSummary[] } (newest first)
 *   DELETE /workspaces/:id/looks/:lookId         owner or editor → 204. A deck made in it keeps drawing: the deck keeps
 *          the look record it was made with (S1 freezes it into the deck).
 *
 * Only members of the workspace read or use its looks (404 otherwise, never 403, as lib/authz.ts does): the queries run
 * under RLS (migration 0149's member policy) and every one is scoped by the workspace id.
 */
import type { FastifyInstance } from "fastify";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole, type WorkspaceRole } from "../../lib/authz.js";
import {
  deleteWorkspaceLook,
  isWorkspaceLookId,
  loadWorkspaceLooks,
  summaryOf,
} from "../../simpleslides/bench/workspace-looks.js";
import { forgetLookPictures } from "../../simpleslides/look-pictures.js";
import { importTemplateLook } from "../../simpleslides/template-import.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const canEdit = (role: WorkspaceRole | null) => role === "owner" || role === "editor";

export default async function workspaceLooksRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/workspaces/:id/looks", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) return reply.status(404).send({ error: "workspace_not_found" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      if (!(await getWorkspaceRole(tx, id, userId))) return null;
      return loadWorkspaceLooks(tx, id);
    });
    if (!out) return reply.status(404).send({ error: "workspace_not_found" });
    return { looks: out.map((l) => ({ ...summaryOf(l.id, l.rec), logo: !!l.logo })) };
  });

  fastify.post("/workspaces/:id/looks/from-template", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { documentId } = (request.body ?? {}) as { documentId?: unknown };
    if (!UUID_RE.test(id)) return reply.status(404).send({ error: "workspace_not_found" });
    if (typeof documentId !== "string" || !UUID_RE.test(documentId))
      return reply.status(400).send({ error: "invalid_document_id" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    // The one import path, shared with a template attached in the chat (simpleslides/template-import.ts).
    const out = await importTemplateLook(
      fastify.db,
      { userId, orgId },
      id,
      documentId,
      request.log
    );
    return reply.status(out.status).send(out.body);
  });

  fastify.delete("/workspaces/:id/looks/:lookId", async (request, reply) => {
    const { id, lookId } = request.params as { id: string; lookId: string };
    if (!UUID_RE.test(id)) return reply.status(404).send({ error: "workspace_not_found" });
    if (!isWorkspaceLookId(lookId)) return reply.status(404).send({ error: "look_not_found" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const role = await getWorkspaceRole(tx, id, userId);
      if (!role) return "workspace_not_found" as const;
      if (!canEdit(role)) return "insufficient_role" as const;
      return (await deleteWorkspaceLook(tx, id, lookId))
        ? ("deleted" as const)
        : ("look_not_found" as const);
    });
    if (out === "insufficient_role") return reply.status(403).send({ error: out });
    if (out !== "deleted") return reply.status(404).send({ error: out });
    // W1-E: its pictures in the Styles picker go with it (best effort: they are never served for a deleted Style).
    await forgetLookPictures(lookId).catch((err: unknown) =>
      request.log.warn({ err, lookId }, "simpleslides.look_pictures: not deleted")
    );
    return reply.status(204).send();
  });
}
