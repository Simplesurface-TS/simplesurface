/**
 * First-step guides (Comms): which of the three small cards a person should no longer see.
 *
 *   GET  /user/guides               { hidden }: closed with "Got it", or already done
 *   POST /user/guides/:id/dismiss   "Got it": gone for good, on every device
 *
 * "Already done" is read from the person's own record, so a guide never shows to someone who did the thing before
 * guides existed: first-question once they have sent Moe a message; simpledoc once an answer of theirs has gone into a
 * simpledoc (a filing is stored on the chat as a `moe_file` tool call, routes/moe/file-store.ts); invite once they
 * have invited someone or share a workspace with someone. Everything runs under the person's RLS.
 */
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { GUIDE_IDS, isGuideId, type GuideId, type GuidesReply } from "@simplesurface/shared";
import { userGuides } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";

type DoneRow = {
  asked: boolean;
  filed: boolean;
  invited: boolean;
};

export default async function userGuidesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/user/guides", async (request) => {
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const { dismissed, done } = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const dismissed = await tx.select({ guide: userGuides.guide }).from(userGuides);
      const res = await tx.execute<DoneRow>(sql`
        SELECT
          EXISTS (SELECT 1 FROM moe_runs r JOIN moe_messages m ON m.run_id = r.id
                  WHERE r.user_id = ${userId} AND m.role = 'user') AS asked,
          EXISTS (SELECT 1 FROM moe_runs r JOIN moe_messages m ON m.run_id = r.id
                  WHERE r.user_id = ${userId} AND m.tool_calls @> '[{"name":"moe_file"}]'::jsonb) AS filed,
          (EXISTS (SELECT 1 FROM workspace_invites i WHERE i.invited_by = ${userId})
           OR EXISTS (SELECT 1 FROM workspace_members a
                      JOIN workspace_members b ON b.workspace_id = a.workspace_id AND b.user_id <> a.user_id
                      WHERE a.user_id = ${userId})) AS invited`);
      const rows = Array.isArray(res) ? res : (res as unknown as { rows: DoneRow[] }).rows;
      return { dismissed, done: rows[0] };
    });
    const doneIds: Record<GuideId, boolean> = {
      "first-question": Boolean(done?.asked),
      simpledoc: Boolean(done?.filed),
      invite: Boolean(done?.invited),
    };
    const closed = new Set(dismissed.map((d) => d.guide));
    const body: GuidesReply = { hidden: GUIDE_IDS.filter((id) => closed.has(id) || doneIds[id]) };
    return body;
  });

  fastify.post<{ Params: { id: string } }>("/user/guides/:id/dismiss", async (request, reply) => {
    const guide = request.params.id;
    if (!isGuideId(guide)) return reply.status(400).send({ error: "invalid_request" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    await withRLS(fastify.db, { userId, orgId }, (tx) =>
      tx.insert(userGuides).values({ userId, guide }).onConflictDoNothing()
    );
    return reply.status(204).send();
  });
}
