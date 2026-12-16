import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { downgradeLapsedSubscriptions } from "../../lib/credits/subscription.js";

/**
 * POST /internal/reap-lapsed-subscriptions
 *
 * Cloud Scheduler entry point for the lapse-downgrade reaper (M3-E / E1,
 * money recce P1 finding #7 — "no lifecycle exits"). Reverts any account
 * whose subscription is dead (halted / cancelled / completed) AND whose
 * already-paid period has elapsed back to the 'free' plan, clearing any
 * unused bundle allowance. See lib/credits/subscription.ts for the full
 * policy (grace-period reasoning, debt-never-forgiven rule).
 *
 * Auth: same Google-signed OIDC posture as every other /internal cron
 * (lib/cron-auth.ts) — the `blitz-v3-cron` service account, verified by
 * signature + audience + email, no Clerk session involved. Mounted under
 * /internal (no global Clerk hook) like its siblings.
 *
 * Body: { dryRun?: boolean = false }
 */
const reapBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
  })
  .strict();

export default async function internalReapLapsedSubscriptionsRoutes(
  fastify: FastifyInstance
): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "reap-lapsed-subscriptions cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/reap-lapsed-subscriptions", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "reap_lapsed_subscriptions_auth_denied", reason: auth.reason },
        "reap_lapsed_subscriptions cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = reapBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await downgradeLapsedSubscriptions(fastify.adminDb, parsed.data);
    if (!result.dryRun && result.downgraded > 0) {
      request.log.warn(
        { event: "reap_lapsed_subscriptions", source: "cron", downgraded: result.downgraded },
        "downgraded lapsed subscriptions to the free plan"
      );
    }
    return reply.send(result);
  });
}
