import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { reapStaleRuns, STALE_RUN_REAP_MINUTES } from "../../lib/stale-run-reaper.js";

/**
 * POST /internal/reap-stale-runs
 *
 * Cloud Scheduler entry point for the stale-run reaper (run-lifecycle
 * hardening, PR-2). Flips `moe_runs` rows stranded 'running' longer than
 * `olderThanMinutes` to 'errored', so a run orphaned by a mid-loop crash
 * terminates instead of showing as forever-running.
 *
 * Auth: Google-signed OIDC token from the `blitz-v3-cron` service account
 * (see lib/cron-auth.ts), same posture as the hard-delete-sweep cron.
 * Mounted under /internal (no global Clerk hook), so the OIDC token never
 * collides with Clerk's session verifier.
 *
 * Body: { dryRun?: boolean = false, olderThanMinutes?: number = 15 }
 */
const reapBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
    // Floor of 9 min keeps the cutoff clear of the 8-min loop wall-clock
    // ceiling + grace, so the reaper can never race a healthy run.
    olderThanMinutes: z.number().int().min(9).max(1440).default(STALE_RUN_REAP_MINUTES),
  })
  .strict();

export default async function internalReapStaleRunsRoutes(fastify: FastifyInstance): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "reap-stale-runs cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/reap-stale-runs", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "reap_stale_runs_auth_denied", reason: auth.reason },
        "reap_stale_runs cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = reapBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    const result = await reapStaleRuns(fastify.adminDb, { ...parsed.data, log: request.log });
    if (!result.dryRun && (result.reaped > 0 || result.reapedPlans > 0)) {
      request.log.warn(
        {
          event: "reap_stale_runs",
          source: "cron",
          reaped: result.reaped,
          reapedPlans: result.reapedPlans,
          endedLines: result.endedLines ?? 0,
        },
        "reaped orphaned running moe_runs / wedged scoping plans"
      );
    }
    return reply.send(result);
  });
}
