import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateCronRequest } from "../../lib/cron-auth.js";
import {
  CatalogSyncJobUnavailableError,
  runCatalogSyncJob,
} from "../../lib/simple-data/catalog-sync-job.js";

/**
 * POST /internal/sync-simple-data-catalog
 *
 * Cloud Scheduler entry point for the monthly simple.data catalog refresh
 * (closeout brief item 3) — the WB indicator/source/country catalog was
 * previously only ever refreshed by hand. Modelled on
 * sweep-expired-shares.ts: same OIDC gate, same `/internal` mount with no
 * global Clerk hook, same shape.
 *
 * ⚠️ Merging this route does NOT schedule it. `deploy/cloud-scheduler.yaml`
 * is a checked-in record only — Cloud Build does not apply it. Someone must
 * run `./deploy/apply-cloud-scheduler.sh <env>` before this job ever
 * actually runs.
 *
 * Body: { dryRun?: boolean = false } — dry run reports current row counts
 * without contacting the World Bank or writing anything.
 */
const syncBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
  })
  .strict();

export default async function internalSyncSimpleDataCatalogRoutes(
  fastify: FastifyInstance
): Promise<void> {
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.CRON_OIDC_AUDIENCE || !process.env.CRON_SERVICE_ACCOUNT_EMAIL)
  ) {
    fastify.log.warn(
      "sync-simple-data-catalog cron: CRON_OIDC_AUDIENCE / CRON_SERVICE_ACCOUNT_EMAIL unset; route will reject every call"
    );
  }

  fastify.post("/internal/sync-simple-data-catalog", async (request, reply) => {
    const auth = await authenticateCronRequest(request);
    if (!auth.ok) {
      request.log.warn(
        { event: "sync_simple_data_catalog_auth_denied", reason: auth.reason },
        "sync_simple_data_catalog cron auth denied"
      );
      return reply.status(401).send({ error: "unauthorized" });
    }

    const parsed = syncBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    try {
      const result = await runCatalogSyncJob(parsed.data);
      request.log.info(
        {
          event: "sync_simple_data_catalog",
          source: "cron",
          dryRun: result.dryRun,
          before: result.before,
          after: result.after,
        },
        "simple.data catalog sync"
      );
      return reply.send(result);
    } catch (error) {
      if (error instanceof CatalogSyncJobUnavailableError) {
        request.log.warn({ err: error }, "simple.data catalog sync job unavailable");
        return reply.status(503).send({ error: "simple_data_unavailable" });
      }
      throw error;
    }
  });
}
