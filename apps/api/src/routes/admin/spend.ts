/**
 * Admin Spend — the cockpit "Spend" tile.
 *
 * GET /admin/spend?days=N
 *
 * Real GCP infrastructure cost from the BigQuery billing export (distinct
 * from Profitability/Usage, which are LLM-token COGS + revenue). Net cost
 * (cost + credits) by service + daily series + a monthly run-rate
 * projection. No fabricated numbers: until the export populates (~24h
 * after enabling) the table is absent/empty and the tile honestly reports
 * `available: false` with a reason.
 *
 * Auth: the API SA's ADC token (bigquery.jobUser + bigquery.dataViewer).
 * Dataset/table are overridable via env (defaults match the Standard
 * usage-cost export for your billing account). Collection
 * runs only on the deployed API (gated on GCP_PROJECT_ID) so unit tests
 * stay offline.
 *
 * `requirePlatformAdmin` gate + audit row, like the other admin tiles.
 */

import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { queryBillingSpend } from "../../lib/spend/bq.js";

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

// Standard usage-cost export defaults (overridable via env). Table name is
// `gcp_billing_export_v1_<billing-account-id with '-'→'_'>`.
const DEFAULT_DATASET = "billing_export";
const DEFAULT_TABLE = "gcp_billing_export_v1_XXXXXX_XXXXXX_XXXXXX";

export default async function adminSpendRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/spend",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.spend.view",
        getMetadata: (req) => ({ days: (req.query as { days?: unknown })?.days ?? null }),
      }),
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_query" });
      }
      const { days } = parsed.data;

      const project = process.env.GCP_PROJECT_ID;
      if (!project) {
        return reply.send({
          days,
          available: false,
          reason: "Spend is collected only on the deployed API.",
        });
      }

      const report = await queryBillingSpend({
        project,
        dataset: process.env.BILLING_BQ_DATASET ?? DEFAULT_DATASET,
        table: process.env.BILLING_BQ_TABLE ?? DEFAULT_TABLE,
        days,
      });

      return reply.send({ days, ...report });
    }
  );
}
