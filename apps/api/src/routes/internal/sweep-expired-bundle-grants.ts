import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { sweepAllExpiredBundleGrants } from "../../lib/credits/bundle-grants.js";

/**
 * POST /internal/sweep-expired-bundle-grants
 *
 * Cloud Scheduler entry point for the carry-over expiry sweep backstop
 * (Sprint M5 / $-3). The inline sweep in debitAccountCredits /
 * getAccountGateState already claws back an account's lapsed carry-over
 * credits the moment it next transacts or is gate-checked; this job only
 * matters for accounts that go quiet (never spend) so their displayed
 * balance still reflects reality within a bounded window — same
 * "daily is enough, no extra grace needed" posture as the sibling
 * lapse-downgrade reaper (lib/credits/subscription.ts
 * downgradeLapsedSubscriptions / routes/internal/reap-lapsed-subscriptions.ts).
 *
 * Auth: same Google-signed OIDC posture as every other /internal cron
 * (lib/cron-auth.ts) — the `blitz-v3-cron` service account, verified by
 * signature + audience + email, no Clerk session involved. Mounted under
 * /internal (no global Clerk hook) like its siblings.
 *
 * Body: { dryRun?: boolean = false }
 */
const sweepBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
  })
  .strict();

export default async function internalSweepExpiredBundleGrantsRoutes(
  fastify: FastifyInstance
): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "sweep-expired-bundle-grants cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/sweep-expired-bundle-grants", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "sweep_expired_bundle_grants_auth_denied", reason: auth.reason },
        "sweep_expired_bundle_grants cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = sweepBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await sweepAllExpiredBundleGrants(fastify.adminDb, parsed.data);
    if (!result.dryRun && result.accountsSwept > 0) {
      request.log.info(
        {
          event: "sweep_expired_bundle_grants",
          source: "cron",
          accountsSwept: result.accountsSwept,
          creditsClawedBack: result.creditsClawedBack,
        },
        "swept expired carry-over bundle grants"
      );
    }
    return reply.send(result);
  });
}
