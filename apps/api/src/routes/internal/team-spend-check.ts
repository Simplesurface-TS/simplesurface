import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { checkTeamDailySpend } from "../../lib/team-spend-alert.js";

/**
 * POST /internal/team-spend-check
 *
 * The hourly Cloud Scheduler entry point for the team-account spend alert (lib/team-spend-alert.ts): logs one
 * `moe.team.daily_spend_over` line per team account whose spend since 00:00 UTC is over the line ($25 by default). It
 * alerts only; nothing is blocked. Auth: the `blitz-v3-cron` OIDC token (lib/cron-auth.ts).
 *
 * Body: { dryRun?: boolean = false }
 */
const bodySchema = z.object({ dryRun: z.boolean().default(false) }).strict();

export default async function internalTeamSpendCheckRoutes(
  fastify: FastifyInstance
): Promise<void> {
  fastify.post("/internal/team-spend-check", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "team_spend_check_auth_denied", reason: auth.reason },
        "team_spend_check cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    return reply.send(
      await checkTeamDailySpend(fastify.adminDb, { dryRun: parsed.data.dryRun, log: fastify.log })
    );
  });
}
