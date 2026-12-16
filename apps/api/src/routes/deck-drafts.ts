/**
 * GET /deck-drafts/:workspaceId/:draftId?token=… — the Document Server fetches a draft deck here to draw its slides
 * (lib/deck-render.ts). Server-to-server, so there is no user session: a signed token scoped to this one draft, valid
 * for five minutes, is the whole access check.
 *
 * GET /doc-drafts/:workspaceId/:draftId?token=… — the same for a simpledoc's Word file, which DS prints as its PDF
 * download (lib/simpledoc-pdf.ts). Its token's scope is a doc draft's, so neither route serves the other's file.
 */
import type { FastifyInstance } from "fastify";
import { verifyDownloadToken } from "../lib/onlyoffice-config.js";
import { DRAFT_ID, draftObjectKey, draftTokenScope } from "../lib/deck-render.js";
import { docDraftObjectKey, docDraftTokenScope } from "../lib/simpledoc-pdf.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";

const DRAFTS = {
  deck: {
    path: "/deck-drafts/:workspaceId/:draftId",
    key: draftObjectKey,
    scope: draftTokenScope,
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    log: "deck_draft_token_invalid",
  },
  doc: {
    path: "/doc-drafts/:workspaceId/:draftId",
    key: docDraftObjectKey,
    scope: docDraftTokenScope,
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    log: "doc_draft_token_invalid",
  },
} as const;

export default async function deckDraftRoutes(fastify: FastifyInstance) {
  for (const d of Object.values(DRAFTS)) {
    fastify.get<{
      Params: { workspaceId: string; draftId: string };
      Querystring: { token?: string };
    }>(d.path, async (request, reply) => {
      const { workspaceId, draftId } = request.params;
      const token = request.query.token;
      if (!token) return reply.status(403).send({ error: "missing_token" });
      if (!DRAFT_ID.test(draftId) || !DRAFT_ID.test(workspaceId)) {
        return reply.status(404).send({ error: "not_found" });
      }
      try {
        verifyDownloadToken(token, workspaceId, d.scope(draftId));
      } catch (err) {
        request.log.warn({ err }, d.log);
        return reply.status(403).send({ error: "token_invalid" });
      }
      const { Storage } = await import("@google-cloud/storage");
      const file = new Storage().bucket(BUCKET_NAME).file(d.key(workspaceId, draftId));
      const [exists] = await file.exists();
      if (!exists) return reply.status(404).send({ error: "not_found" });
      const [bytes] = await file.download();
      reply.header("Content-Type", d.mime);
      return reply.send(bytes);
    });
  }
}
