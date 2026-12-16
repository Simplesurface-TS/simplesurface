/**
 * cm-fb — the admin's Feedback page.
 *
 *   GET  /admin/feedback                 newest first: who, the workspace, the answer it is about (that answer's text
 *                                        only: the rest of a customer's chat stays private), the picture, the reply.
 *   GET  /admin/feedback/:id/picture     the picture's bytes.
 *   POST /admin/feedback/:id/reply       { text }: saves the reply, puts it in the analyst's bell as a personal
 *                                        notice, and emails it to them.
 *   POST /admin/feedback/:id/close       nothing more to do.
 *
 * All on adminDb behind requirePlatformAdmin. Reading the list reads the answers people attached, so it is audited.
 */
import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { feedback, moeMessages, notices, users, workspaces } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { BUCKET_NAME, useGCS } from "../../lib/image-storage.js";
import { sendMail, textToHtml } from "../../lib/mail.js";
import {
  REPLY_MAX_CHARS,
  REPLY_NOTICE_TITLE,
  answerTextOf,
  feedbackReplyEmail,
} from "../../lib/comms.js";

const listSchema = z.object({
  status: z.enum(["new", "replied", "closed", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const replySchema = z.object({ text: z.string().trim().min(1).max(REPLY_MAX_CHARS) });
const idParam = z.object({ id: z.string().uuid() });

interface AdminFeedbackItem {
  id: string;
  createdAt: string;
  status: "new" | "replied" | "closed";
  text: string;
  pagePath: string | null;
  user: { id: string; email: string; name: string | null };
  workspace: { id: string; name: string } | null;
  threadId: string | null;
  messageId: string | null;
  answerText: string | null;
  hasPicture: boolean;
  replyText: string | null;
  repliedAt: string | null;
}

const feedbackTarget = (req: { params: unknown }) => ({
  type: "feedback",
  id: (req.params as { id?: string }).id ?? null,
});

export default async function adminFeedbackRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/feedback",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.feedback.list" }) },
    async (request, reply) => {
      const parsed = listSchema.safeParse(request.query);
      if (!parsed.success) return reply.status(400).send({ error: "invalid_query" });
      const { status, limit, offset } = parsed.data;
      const rows = await fastify.adminDb
        .select({
          f: feedback,
          email: users.email,
          name: users.name,
          workspaceName: workspaces.name,
          segments: moeMessages.segments,
        })
        .from(feedback)
        .innerJoin(users, eq(users.id, feedback.userId))
        .leftJoin(workspaces, eq(workspaces.id, feedback.workspaceId))
        .leftJoin(moeMessages, eq(moeMessages.id, feedback.messageId))
        .where(status === "all" ? undefined : eq(feedback.status, status))
        .orderBy(desc(feedback.createdAt))
        .limit(limit + 1)
        .offset(offset);
      const items: AdminFeedbackItem[] = rows.slice(0, limit).map(({ f, ...r }) => ({
        id: f.id,
        createdAt: f.createdAt.toISOString(),
        status: f.status as AdminFeedbackItem["status"],
        text: f.text,
        pagePath: f.pagePath,
        user: { id: f.userId, email: r.email, name: r.name },
        workspace:
          f.workspaceId && r.workspaceName ? { id: f.workspaceId, name: r.workspaceName } : null,
        threadId: f.threadId,
        messageId: f.messageId,
        answerText: f.messageId ? answerTextOf(r.segments) || null : null,
        hasPicture: Boolean(f.picturePath),
        replyText: f.replyText,
        repliedAt: f.repliedAt?.toISOString() ?? null,
      }));
      return { items, hasMore: rows.length > limit };
    }
  );

  fastify.get(
    "/admin/feedback/:id/picture",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.feedback.picture.view",
        getTarget: feedbackTarget,
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      if (!p.success) return reply.status(400).send({ error: "invalid_request" });
      const [row] = await fastify.adminDb
        .select({ path: feedback.picturePath, mime: feedback.pictureMime })
        .from(feedback)
        .where(eq(feedback.id, p.data.id))
        .limit(1);
      if (!row?.path) return reply.status(404).send({ error: "not_found" });
      if (!useGCS) return reply.status(501).send({ error: "picture_needs_storage" });
      const { Storage } = await import("@google-cloud/storage");
      const file = new Storage().bucket(BUCKET_NAME).file(row.path);
      const [exists] = await file.exists();
      if (!exists) return reply.status(404).send({ error: "not_found" });
      reply.header("Content-Type", row.mime ?? "application/octet-stream");
      reply.header("Cache-Control", "private, max-age=3600");
      return reply.send(file.createReadStream());
    }
  );

  fastify.post(
    "/admin/feedback/:id/reply",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.feedback.reply",
        getTarget: feedbackTarget,
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      const body = replySchema.safeParse(request.body);
      if (!p.success || !body.success) return reply.status(400).send({ error: "invalid_request" });
      const text = body.data.text;
      const adminId = request.authUser!.id;

      const to = await fastify.adminDb.transaction(async (tx) => {
        const [row] = await tx
          .update(feedback)
          .set({ status: "replied", replyText: text, repliedAt: new Date(), repliedBy: adminId })
          .where(eq(feedback.id, p.data.id))
          .returning({ userId: feedback.userId, text: feedback.text });
        if (!row) return null;
        await tx.insert(notices).values({
          kind: "reply",
          title: REPLY_NOTICE_TITLE,
          body: text,
          audienceUserId: row.userId,
          feedbackId: p.data.id,
          createdBy: adminId,
        });
        const [person] = await tx
          .select({ email: users.email, name: users.name, deletedAt: users.deletedAt })
          .from(users)
          .where(eq(users.id, row.userId))
          .limit(1);
        return { feedback: row.text, person: person?.deletedAt ? null : (person ?? null) };
      });
      if (!to) return reply.status(404).send({ error: "not_found" });
      if (!to.person) return reply.send({ mailed: false, reason: "no_account" });

      const mail = feedbackReplyEmail({ name: to.person.name, feedback: to.feedback, reply: text });
      const sent = await sendMail({ to: to.person.email, ...mail, html: textToHtml(mail.text) });
      if (!sent.sent)
        request.log.warn(
          { feedbackId: p.data.id, reason: sent.reason },
          "feedback reply email not sent"
        );
      return reply.send(sent.sent ? { mailed: true } : { mailed: false, reason: sent.reason });
    }
  );

  fastify.post(
    "/admin/feedback/:id/close",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.feedback.close",
        getTarget: feedbackTarget,
      }),
    },
    async (request, reply) => {
      const p = idParam.safeParse(request.params);
      if (!p.success) return reply.status(400).send({ error: "invalid_request" });
      const [row] = await fastify.adminDb
        .update(feedback)
        .set({ status: "closed" })
        .where(eq(feedback.id, p.data.id))
        .returning({ id: feedback.id });
      if (!row) return reply.status(404).send({ error: "not_found" });
      return reply.status(204).send();
    }
  );
}
