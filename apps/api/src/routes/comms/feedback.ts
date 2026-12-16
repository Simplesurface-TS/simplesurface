/**
 * cm-fb — POST /feedback: what is wrong or missing, from inside the app.
 *
 * Multipart: `text` (a sentence or more), and optionally `workspaceId`, `threadId` (the chat: moe_runs.id),
 * `messageId` (the answer: moe_messages.id), `pagePath`, and one `picture` (PNG, JPEG or WebP, at most 5 MB). The
 * picture goes to the files bucket at feedback/{id}.{ext}, the same way uploaded images are stored; only the admin
 * reads it back (routes/admin/feedback.ts).
 *
 * An answer ("Something wrong?") must be one the sender can see: it belongs to the chat, the chat to the workspace, and
 * the sender is a member of it; anything else is refused as not found, so nobody can attach someone else's answer.
 * From the menu, a workspace or chat the sender cannot see (a chat not saved yet, one since deleted) is left off and
 * the feedback is still taken.
 */
import type { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { feedback, moeMessages, moeRuns } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { probeImageDimensions, type ImageMimeType } from "../../lib/image-probe.js";
import { extForMime, uploadImageBytesToGCS } from "../../lib/image-storage.js";
import { FEEDBACK_MAX_CHARS, FEEDBACK_PICTURE_MAX_BYTES } from "../../lib/comms.js";
import { alertFounder } from "../../lib/founder-alerts.js";

const PICTURE_MIMES = new Set<ImageMimeType>(["image/png", "image/jpeg", "image/webp"]);

const fieldsSchema = z.object({
  text: z.string().trim().min(1).max(FEEDBACK_MAX_CHARS),
  workspaceId: z.string().uuid().optional(),
  threadId: z.string().uuid().optional(),
  messageId: z.string().uuid().optional(),
  pagePath: z.string().max(500).optional(),
});

export default async function feedbackRoutes(fastify: FastifyInstance) {
  await fastify.register(multipart, {
    limits: { fileSize: FEEDBACK_PICTURE_MAX_BYTES, files: 1, fields: 10 },
  });

  fastify.post("/feedback", { onRequest: [fastify.authenticate] }, async (request, reply) => {
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    if (!request.isMultipart()) return reply.status(400).send({ error: "invalid_request" });

    const fields: Record<string, string> = {};
    let picture: { buffer: Buffer; mime: ImageMimeType } | null = null;
    try {
      for await (const part of request.parts()) {
        if (part.type === "file") {
          const buffer = await part.toBuffer();
          if (!buffer.length) continue;
          if (!PICTURE_MIMES.has(part.mimetype as ImageMimeType))
            return reply.status(400).send({ error: "picture_not_an_image" });
          picture = { buffer, mime: part.mimetype as ImageMimeType };
        } else if (typeof part.value === "string" && part.value !== "") {
          fields[part.fieldname] = part.value;
        }
      }
    } catch (err) {
      if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE")
        return reply.status(400).send({ error: "picture_too_big" });
      throw err;
    }

    const parsed = fieldsSchema.safeParse(fields);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
    const { text, messageId, pagePath } = parsed.data;
    let { workspaceId, threadId } = parsed.data;
    if (messageId && !threadId) return reply.status(400).send({ error: "invalid_request" });
    if (picture && !probeImageDimensions(picture.buffer, picture.mime))
      return reply.status(400).send({ error: "picture_not_an_image" });

    const id = crypto.randomUUID();
    const picturePath = picture ? `feedback/${id}.${extForMime(picture.mime)}` : null;

    const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      if (threadId) {
        const [run] = await tx
          .select({ workspaceId: moeRuns.workspaceId })
          .from(moeRuns)
          .where(eq(moeRuns.id, threadId))
          .limit(1);
        const seen =
          run &&
          (!workspaceId || workspaceId === run.workspaceId) &&
          (await getWorkspaceRole(tx, run.workspaceId, userId));
        if (seen) workspaceId = run.workspaceId;
        else if (messageId) return false;
        else threadId = undefined;
        if (messageId) {
          const [msg] = await tx
            .select({ id: moeMessages.id })
            .from(moeMessages)
            .where(
              and(
                eq(moeMessages.id, messageId),
                eq(moeMessages.runId, threadId!),
                // An answer the analyst can see: a rolled-back one is not in their chat.
                isNull(moeMessages.hiddenAt)
              )
            )
            .limit(1);
          if (!msg) return false;
        }
      }
      if (workspaceId && !(await getWorkspaceRole(tx, workspaceId, userId))) {
        if (messageId) return false;
        workspaceId = undefined;
      }
      if (picture && picturePath)
        await uploadImageBytesToGCS({
          gcsPath: picturePath,
          buffer: picture.buffer,
          mimeType: picture.mime,
        });
      await tx.insert(feedback).values({
        id,
        userId,
        workspaceId: workspaceId ?? null,
        threadId: threadId ?? null,
        messageId: messageId ?? null,
        text,
        picturePath,
        pictureMime: picture?.mime ?? null,
        pagePath: pagePath ?? null,
      });
      return true;
    });
    if (!saved) return reply.status(404).send({ error: "not_found" });
    // Founder alerts: every piece of feedback as it arrives (sent after this reply).
    alertFounder("feedback", { feedbackId: id });
    return reply.status(201).send({ id });
  });
}
