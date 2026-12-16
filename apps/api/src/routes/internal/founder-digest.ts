import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { sendFounderDigest } from "../../lib/founder-alerts.js";

/**
 * POST /internal/founder-digest
 *
 * The daily Cloud Scheduler entry point for the founder's digest (lib/founder-alerts.ts): yesterday's numbers, India
 * time, emailed once to FOUNDER_ALERT_EMAIL. Scheduled at 08:00 Asia/Kolkata (deploy/cloud-scheduler.yaml
 * blitz-v3-founder-digest). A retry the same day sends nothing more. Auth: the `blitz-v3-cron` OIDC token
 * (lib/cron-auth.ts).
 *
 * Body: { dryRun?: boolean = false } — dryRun computes and returns the numbers without sending.
 */
const bodySchema = z.object({ dryRun: z.boolean().default(false) }).strict();

export default async function internalFounderDigestRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post("/internal/founder-digest", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "founder_digest_auth_denied", reason: auth.reason },
        "founder_digest cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const r = await sendFounderDigest(fastify.adminDb, { dryRun: parsed.data.dryRun });
    request.log.info(
      { event: "founder_digest", sent: r.sent, reason: r.reason ?? null },
      "founder digest"
    );
    // A mail that failed gave its claim back: a 503 makes Cloud Scheduler retry, and the retry sends the day once.
    return reply.status(r.reason === "mail_failed" ? 503 : 200).send(r);
  });
}
