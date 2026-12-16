import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { sweepExpiredShares } from "../../lib/document-shares/sweep.js";

/**
 * POST /internal/sweep-expired-shares
 *
 * Cloud Scheduler entry point for the 30-day share expiry sweep
 * (reader-polish brief §2.4), modelled on the sibling
 * sweep-expired-bundle-grants.ts. The actual expiry logic lives in
 * `lib/document-shares/sweep.ts` (DB-tested directly there) — this
 * route is just the OIDC gate + body parsing, same split as its
 * sibling delegates to `sweepAllExpiredBundleGrants`.
 *
 * Auth: same Google-signed OIDC posture as every other /internal cron
 * (lib/cron-auth.ts) — the `blitz-v3-cron` service account, verified
 * by signature + audience + email, no Clerk session involved. Mounted
 * under /internal (no global Clerk hook), same as its siblings.
 *
 * ⚠️ Merging this route does NOT schedule it. `deploy/cloud-
 * scheduler.yaml` is a checked-in record only — Cloud Build does not
 * apply it. Someone must run `./deploy/apply-cloud-scheduler.sh
 * <env>` before this job ever actually runs.
 *
 * Body: { dryRun?: boolean = false }
 */
const sweepBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
  })
  .strict();

export default async function internalSweepExpiredSharesRoutes(
  fastify: FastifyInstance
): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "sweep-expired-shares cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/sweep-expired-shares", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "sweep_expired_shares_auth_denied", reason: auth.reason },
        "sweep_expired_shares cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = sweepBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await sweepExpiredShares(fastify.adminDb, parsed.data);
    if (!result.dryRun && result.sharesExpired > 0) {
      request.log.info(
        { event: "sweep_expired_shares", source: "cron", sharesExpired: result.sharesExpired },
        "expired stale document shares"
      );
    }
    return reply.send(result);
  });
}
