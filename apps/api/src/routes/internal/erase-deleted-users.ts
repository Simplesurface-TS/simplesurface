import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { runErasureSweep } from "../../lib/erase-user.js";
import { sweepExpiredTrialRefarmGuards } from "../../lib/credits/trial-refarm-guard.js";

/**
 * POST /internal/erase-deleted-users
 *
 * Daily Cloud Scheduler entry point — the FAILURE BACKSTOP for account
 * erasure. The `user.deleted` webhook erases synchronously the instant
 * Clerk fires it; this sweep exists only to finish any account that was
 * marked deleted but whose webhook erasure never completed (DB blip,
 * deploy in-flight, a brief CLERK_WEBHOOK_SECRET misconfig, …). It is
 * NOT a grace window: it erases everything already flagged
 * (`deleted_at IS NOT NULL AND erased_at IS NULL`), immediately.
 *
 * Auth: Google-signed OIDC token from the dedicated `blitz-v3-cron`
 * service account (see lib/cron-auth.ts). Mounted under /internal,
 * which carries NO global Clerk `authenticate` hook, so the Google OIDC
 * token never collides with Clerk's session-token verifier. Same model
 * as POST /internal/hard-delete-sweep.
 *
 * The on-demand human twin is POST /admin/users/:id/erase (Clerk +
 * requireAdmin), which erases one explicitly-named account. Both paths
 * share the SAME eraseUser engine so they cannot drift on what gets
 * destroyed.
 *
 * Body:
 *   { dryRun?: boolean = false, limit?: number = 100 }
 */
const sweepBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
    limit: z.number().int().min(1).max(1000).default(100),
  })
  .strict();

export default async function internalEraseDeletedUsersRoutes(
  fastify: FastifyInstance
): Promise<void> {
  // Boot-time visibility if cron auth config is missing in production.
  // The route still fails closed at request time (missing_config → 401);
  // this just surfaces the gap in deploy logs before the first cron run.
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "erase-deleted-users cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/erase-deleted-users", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "erase_deleted_users_auth_denied", reason: auth.reason },
        "erase_deleted_users cron auth denied"
      );
      // Uniform 401 so the route never distinguishes "misconfigured"
      // from "unauthenticated" to an unauthenticated caller. Operators
      // see the real reason in the warn log above.
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = sweepBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await runErasureSweep(fastify.adminDb, parsed.data);
    if (!result.dryRun) {
      request.log.info(
        {
          event: "erase_deleted_users_sweep",
          source: "cron",
          pending: result.pending,
          erased: result.erased,
        },
        "erase_deleted_users_sweep_completed"
      );
    }

    // #24 — same cron schedule/auth, a separate concern (expired trial
    // re-farming guard markers, not erasure completion). "Provably
    // deleting": logged/countable exactly like the erasure sweep above,
    // so a sweep that silently stopped running shows up as a stuck
    // count rather than nothing.
    const refarmResult = await sweepExpiredTrialRefarmGuards(fastify.adminDb, {
      dryRun: parsed.data.dryRun,
    });
    if (!refarmResult.dryRun) {
      request.log.info(
        {
          event: "trial_refarm_guard_sweep",
          source: "cron",
          expired: refarmResult.expired,
          deleted: refarmResult.deleted,
        },
        "trial_refarm_guard_sweep_completed"
      );
    }

    return reply.send({ erasure: result, trialRefarmGuard: refarmResult });
  });
}
