import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { runRetentionSweep } from "../../lib/retention-sweep.js";

/**
 * POST /internal/retention-sweep
 *
 * The daily Cloud Scheduler entry point for run-record retention: the turn record older than 30 days, and chats the
 * analyst deleted more than 30 days ago (with their bucket files). Auth: the `blitz-v3-cron` OIDC token, like the
 * other /internal sweeps (lib/cron-auth.ts).
 *
 * Body: { dryRun?: boolean = false }
 */
const bodySchema = z.object({ dryRun: z.boolean().default(false) }).strict();

export default async function internalRetentionSweepRoutes(
  fastify: FastifyInstance
): Promise<void> {
  fastify.post("/internal/retention-sweep", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "retention_sweep_auth_denied", reason: auth.reason },
        "retention_sweep cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const result = await runRetentionSweep(fastify.adminDb, parsed.data, { log: fastify.log });
    if (!result.dryRun) {
      request.log.info(
        { event: "retention_sweep", source: "cron", ...result },
        "retention_sweep_completed"
      );
    }
    return reply.send(result);
  });
}
