/**
 * Admin DevOps — the cockpit "DevOps" tile (v1: deploy & runtime status).
 *
 * GET /admin/devops
 *
 * A read-only operational snapshot the API can report about ITSELF with
 * zero external dependencies:
 *   - Deploy: the running Cloud Run revision (K_REVISION), the git commit
 *     the image was built from (COMMIT_SHA, injected at build time), node
 *     version, NODE_ENV, and process uptime.
 *   - Health: a live DB readiness probe (SELECT 1) — the same signal as
 *     /ready, surfaced in the cockpit.
 *   - Config: the load-bearing runtime toggles, as booleans/modes only
 *     (NEVER secret values): credit-enforcement mode, SSE-resume, Redis
 *     wired, cron auth wired, payment gateway wired.
 *
 *   - CI/CD (live): recent Cloud Build deploys, the hard-delete-sweep
 *     scheduler job, and GitHub Actions runs — collected by collectCicd()
 *     using the API SA's ADC token (cloudbuild.builds.viewer +
 *     cloudscheduler.viewer) and a GitHub read token (GITHUB_READ_TOKEN,
 *     private repo). Each source is independently guarded + time-bounded,
 *     and collection runs only on the deployed API (gated on
 *     GCP_PROJECT_ID) so unit tests get the inert form.
 *
 * Infra posture mirrors the other admin tiles: `requirePlatformAdmin`
 * gate + audit row.
 */

import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { getBillingPolicy } from "../../lib/credits/metered-usage.js";
import { describeEnforcement } from "../../lib/credits/enforcement-check.js";
import { getRazorpayConfig } from "../../lib/payments/razorpay.js";
import { collectCicd } from "../../lib/devops/cicd.js";

export default async function adminDevopsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/devops",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.devops.view" }) },
    async (_request, reply) => {
      // Live DB readiness — same probe as /ready, guarded so a wedged
      // pool reports "down" rather than throwing the whole tile.
      let db: "ok" | "down" = "down";
      try {
        await fastify.adminDb.execute(sql`SELECT 1`);
        db = "ok";
      } catch {
        db = "down";
      }

      // Enforcement mode = the LIVE billing_settings row the run gate reads
      // (NOT the old env CREDIT_ENFORCEMENT, removed as dead config). Guarded
      // like the db probe: a wedged pool reports null rather than 500-ing the
      // whole tile.
      let enforcementMode: string | null = null;
      try {
        enforcementMode = (await getBillingPolicy(fastify.adminDb)).enforcementMode;
      } catch {
        enforcementMode = null;
      }

      // Review H2: anything other than 'enforce' is flagged in plain words.
      const enforcement = describeEnforcement(enforcementMode);

      const gateway = getRazorpayConfig();

      // Live CI/CD — collected only on the deployed API (GCP_PROJECT_ID is
      // set via cloudbuild; unset in unit tests, which get the inert form).
      const project = process.env.GCP_PROJECT_ID;
      const cicd = project
        ? await collectCicd({
            project,
            schedulerRegion: "asia-south1",
            schedulerJobId: "blitz-v3-hard-delete-sweep",
            githubRepo: process.env.GITHUB_REPO ?? "your-org/your-repo",
            githubToken: process.env.GITHUB_READ_TOKEN,
          })
        : { available: false as const, note: "Live CI/CD is collected only on the deployed API." };

      return reply.send({
        deploy: {
          // Cloud Run injects K_REVISION / K_SERVICE into the container env.
          revision: process.env.K_REVISION ?? null,
          service: process.env.K_SERVICE ?? null,
          // Injected at build time via cloudbuild (COMMIT_SHA=${SHORT_SHA}).
          // Null on revisions deployed before that wiring / on local runs.
          commitSha: process.env.COMMIT_SHA || null,
          nodeEnv: process.env.NODE_ENV ?? null,
          nodeVersion: process.version,
          uptimeSeconds: Math.round(process.uptime()),
        },
        health: { db },
        config: {
          enforcementMode,
          enforcementPinned: enforcement.pinned,
          enforcementWarning: enforcement.warning,
          sseResume: process.env.MOE_SSE_RESUME === "1",
          redisConfigured: Boolean(process.env.REDIS_URL),
          cronConfigured: Boolean(
            process.env.CRON_OIDC_AUDIENCE && process.env.CRON_SERVICE_ACCOUNT_EMAIL
          ),
          gatewayConfigured: gateway !== null,
        },
        cicd,
      });
    }
  );
}
