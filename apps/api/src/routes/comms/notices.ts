/**
 * cm-alert — the notices a person sees in the app.
 *
 *   GET  /notices              the active problem line (if any, and not dismissed since it last changed) and the
 *                              list for the bell (news and personal replies), each marked unread or not.
 *   POST /notices/read         { ids }: the bell was opened on these.
 *   POST /notices/:id/dismiss  the problem line was closed. It comes back if the admin edits the notice.
 *
 * Everything runs under the person's RLS: they see notices for everyone or for them, and only their own states.
 */
import type { FastifyInstance } from "fastify";
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { noticeStates, notices } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";

const BELL_LIMIT = 20;

interface NoticeItem {
  id: string;
  kind: "news" | "problem" | "reply";
  title: string;
  body: string;
  severity: "normal" | "serious";
  startsAt: string;
  unread: boolean;
}

interface NoticesResponse {
  problem: NoticeItem | null;
  items: NoticeItem[];
}

const readSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) });

export default async function noticeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/notices", async (request) => {
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const rows = await withRLS(fastify.db, { userId, orgId }, (tx) =>
      tx
        .select({
          id: notices.id,
          kind: notices.kind,
          title: notices.title,
          body: notices.body,
          severity: notices.severity,
          startsAt: notices.startsAt,
          updatedAt: notices.updatedAt,
          readAt: noticeStates.readAt,
          dismissedAt: noticeStates.dismissedAt,
        })
        .from(notices)
        .leftJoin(
          noticeStates,
          and(eq(noticeStates.noticeId, notices.id), eq(noticeStates.userId, userId))
        )
        .where(
          and(
            lte(notices.startsAt, sql`now()`),
            or(isNull(notices.endsAt), gt(notices.endsAt, sql`now()`)),
            or(isNull(notices.audienceUserId), eq(notices.audienceUserId, userId))
          )
        )
        .orderBy(desc(notices.startsAt))
        .limit(BELL_LIMIT * 2)
    );
    const item = (r: (typeof rows)[number]): NoticeItem => ({
      id: r.id,
      kind: r.kind as NoticeItem["kind"],
      title: r.title,
      body: r.body,
      severity: r.severity as NoticeItem["severity"],
      startsAt: r.startsAt.toISOString(),
      unread: !r.readAt || r.readAt < r.updatedAt,
    });
    const problem = rows.find(
      (r) => r.kind === "problem" && (!r.dismissedAt || r.dismissedAt < r.updatedAt)
    );
    const body: NoticesResponse = {
      problem: problem ? item(problem) : null,
      items: rows
        .filter((r) => r.kind !== "problem")
        .slice(0, BELL_LIMIT)
        .map(item),
    };
    return body;
  });

  /** Writes a state for each id the person can see (RLS on notices filters the rest). */
  async function mark(
    userId: string,
    orgId: string | null,
    ids: string[],
    field: "read" | "dismissed"
  ) {
    await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const visible = await tx
        .select({ id: notices.id })
        .from(notices)
        .where(inArray(notices.id, ids));
      if (!visible.length) return;
      const now = new Date();
      const set = field === "read" ? { readAt: now } : { dismissedAt: now };
      await tx
        .insert(noticeStates)
        .values(visible.map((v) => ({ noticeId: v.id, userId, ...set })))
        .onConflictDoUpdate({ target: [noticeStates.noticeId, noticeStates.userId], set });
    });
  }

  fastify.post("/notices/read", async (request, reply) => {
    const parsed = readSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    await mark(userId, orgId, parsed.data.ids, "read");
    return reply.status(204).send();
  });

  fastify.post<{ Params: { id: string } }>("/notices/:id/dismiss", async (request, reply) => {
    if (!z.string().uuid().safeParse(request.params.id).success)
      return reply.status(400).send({ error: "invalid_request" });
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    await mark(userId, orgId, [request.params.id], "dismissed");
    return reply.status(204).send();
  });
}
