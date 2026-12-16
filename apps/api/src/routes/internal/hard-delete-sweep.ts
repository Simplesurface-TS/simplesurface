import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { runHardDeleteSweep } from "../../lib/hard-delete-sweep.js";

/**
 * POST /internal/hard-delete-sweep
 *
 * The daily Cloud Scheduler entry point for the soft-delete retention
 * sweep. Permanently removes `documents` rows soft-deleted longer than
 * `olderThanDays`.
 *
 * Auth: Google-signed OIDC token from the dedicated `blitz-v3-cron`
 * service account (see lib/cron-auth.ts). This route is mounted under
 * /internal, which carries NO global Clerk `authenticate` hook — so the
 * Google OIDC token on the Authorization header never collides with
 * Clerk's session-token verifier.
 *
 * The human-facing twin POST /admin/hard-delete-sweep (Clerk +
 * requirePlatformAdmin, audited) shares the SAME runHardDeleteSweep
 * helper, so the two paths can't drift on what they delete.
 *
 * Body (same contract as the admin route):
 *   { dryRun?: boolean = false, olderThanDays?: number = 30 }
 */
const sweepBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
    olderThanDays: z.number().int().min(1).max(3650).default(30),
  })
  .strict();

export default async function internalHardDeleteSweepRoutes(
  fastify: FastifyInstance
): Promise<void> {
  // Boot-time visibility if the cron auth config is missing in
  // production. The route still fails closed at request time
  // (authenticateCronRequest returns missing_config → 401); this
  // warning just surfaces the misconfiguration in deploy logs before
  // the first cron fires.
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "hard-delete-sweep cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/hard-delete-sweep", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "hard_delete_sweep_auth_denied", reason: auth.reason },
        "hard_delete_sweep cron auth denied"
      );
      // missing_config is a server-side problem (500-class), but we
      // answer 401 uniformly so the route never distinguishes
      // "misconfigured" from "unauthenticated" to an unauthenticated
      // caller. Operators see the real reason in the warn log above.
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = sweepBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await runHardDeleteSweep(fastify.adminDb, parsed.data);
    if (!result.dryRun) {
      request.log.info(
        {
          event: "hard_delete_sweep",
          source: "cron",
          olderThanDays: result.olderThanDays,
          deletedCount: result.deleted,
        },
        "hard_delete_sweep_completed"
      );
    }
    return reply.send(result);
  });
}
