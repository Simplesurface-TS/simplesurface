import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import { reconcileOrphanedUsage } from "../../lib/settlement-reconciler.js";

/**
 * POST /internal/settle-orphaned-usage
 *
 * Cloud Scheduler entry point for the settlement reconciler (issue #9
 * remediation). Sweeps `metered_usage_events` rows stuck
 * `billable=true, status='succeeded', settled_ledger_id IS NULL` and settles
 * them via the same idempotent, per-run `settleUsageForRun` claim the live
 * orchestrator uses — see lib/settlement-reconciler.ts for the full design
 * (historic/forward split, missing-account skip-and-log, forgive mode).
 *
 * `scope` is REQUIRED, with no default — a bare `{}` body 400s rather than
 * silently choosing a scope. This is deliberate: the armed Cloud Scheduler
 * job's body hardcodes `scope: "forward"` (see deploy/cloud-scheduler.yaml)
 * and NEVER includes `scope: "historic"`, so a typo'd/copy-pasted curl
 * command against this route can accidentally sweep recent orphans but can
 * never accidentally reach into pre-fix historic events, which require a
 * CEO ruling before any real (non-dry-run) settlement.
 *
 * `scope="historic"` + `dryRun=false` additionally requires `mode`
 * ("recover" | "forgive") — the reconciler itself throws (400s here) if it's
 * missing, so historic settlement can't happen by accident either.
 *
 * Auth: same Google-signed OIDC posture as every other /internal cron
 * (lib/cron-auth.ts) — the `blitz-v3-cron` service account, verified by
 * signature + audience + email, no Clerk session involved.
 *
 * Body: { dryRun?: boolean = false, scope: "forward" | "historic", mode?: "recover" | "forgive" }
 */
const settleBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
    scope: z.enum(["forward", "historic"]),
    mode: z.enum(["recover", "forgive"]).optional(),
  })
  .strict();

export default async function internalSettleOrphanedUsageRoutes(
  fastify: FastifyInstance
): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "settle-orphaned-usage cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/settle-orphaned-usage", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "settle_orphaned_usage_auth_denied", reason: auth.reason },
        "settle_orphaned_usage cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = settleBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    try {
      const result = await reconcileOrphanedUsage(fastify.adminDb, parsed.data, request.log);
      return reply.send(result);
    } catch (err) {
      // reconcileOrphanedUsage throws only on the guarded "historic +
      // non-dry-run without a mode" misuse — a caller/config error, not a
      // sweep failure. 400, not 500.
      const message = err instanceof Error ? err.message : String(err);
      return reply.status(400).send({ error: message });
    }
  });
}
