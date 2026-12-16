/**
 * `GET /shares/:token/viewer-context` — PR D (doc-reader-share), §4.3.
 *
 * Authenticated. Resolves what the CALLER's relationship to a share
 * is so the reader can pick the right CTA per the sprinter brief §2's
 * table: `owner` (member of the sharer's workspace — "Open in
 * workspace"), `already_copied` (claimed it before — "Open your
 * copy"), or `stranger` (neither — "Open in Simplesurface").
 *
 * Deliberately its OWN route, not folded into `routes/public/shares.ts`
 * or `routes/documents/shares.ts`:
 *   - it needs a session (unlike every route in the public family
 *     except `.../copy`), so it can't share that plugin's blanket
 *     no-auth posture;
 *   - the caller is very often NOT a member of the sharer's workspace
 *     (the whole "stranger" case), so it can't run inside `withRLS`
 *     against the sharer's tenant — it needs `adminDb` (BYPASSRLS) to
 *     even ask the question. See `eslint.config.mjs`'s adminDb
 *     allowlist for the justification recorded there.
 *
 * `GET /public/shares/:token` itself stays anonymous and cacheable —
 * this is a separate, additive call the reader makes only when a
 * session exists. A missing/revoked share 404s here too, identically
 * to the public route, for the same anti-enumeration reason.
 */

import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { documents, documentShares, workspaces, workspaceMembers } from "../../db/schema.js";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export default async function shareViewerContextRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Params: { token: string } }>(
    "/shares/:token/viewer-context",
    async (request, reply) => {
      const [share] = await fastify.adminDb
        .select({ id: documentShares.id, documentId: documentShares.documentId })
        .from(documentShares)
        .where(
          and(
            eq(documentShares.tokenHash, hashToken(request.params.token)),
            // Revoked reads identically to nonexistent — same
            // anti-enumeration rule as every public share route.
            isNull(documentShares.revokedAt)
          )
        )
        .limit(1);
      if (!share) return reply.status(404).send({ error: "share_not_found" });

      const [doc] = await fastify.adminDb
        .select({ workspaceId: documents.workspaceId })
        .from(documents)
        .where(eq(documents.id, share.documentId))
        .limit(1);
      if (!doc) return reply.status(404).send({ error: "share_not_found" });

      const userId = request.authUser!.id;

      const [membership] = await fastify.adminDb
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, doc.workspaceId),
            eq(workspaceMembers.userId, userId)
          )
        )
        .limit(1);
      if (membership) {
        return reply.send({ relationship: "owner" as const, workspaceId: doc.workspaceId });
      }

      const [copy] = await fastify.adminDb
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(eq(workspaces.createdFromShareId, share.id), eq(workspaces.ownerId, userId)))
        .limit(1);
      if (copy) {
        return reply.send({ relationship: "already_copied" as const, workspaceId: copy.id });
      }

      return reply.send({ relationship: "stranger" as const });
    }
  );
}
