import "dotenv/config";
// OpenTelemetry must be imported before any instrumented module
// (http, pg, fastify) so auto-instrumentation can patch them. This named
// import still runs telemetry.ts's top-level `sdk.start()` side effect (so
// load order is unchanged) and additionally gives us `shutdownTelemetry`
// for the graceful-shutdown sequence below.
import { shutdownTelemetry } from "./lib/telemetry.js";
import { liveWorkCount, stopLiveWork } from "./lib/live-work.js";
import Fastify, { type FastifyError } from "fastify";
import cors from "@fastify/cors";
// Sprint 17.x (CTPO backend audit §9) — HTTP security headers
// (HSTS, X-Content-Type-Options, Referrer-Policy, …). Registered
// before any route so every response carries the defensive
// header set, including 4xx / 5xx error responses.
import helmet from "@fastify/helmet";
import Redis from "ioredis";
import { REDIS_COMMAND_TIMEOUT_MS } from "./lib/redis-timeouts.js";
import dbPlugin from "./plugins/db.js";
import clerkAuthPlugin from "./plugins/clerk-auth.js";
import registryPlugin from "./plugins/registry.js";
import healthRoutes from "./routes/health/index.js";
import clerkWebhookRoutes from "./routes/webhooks/clerk.js";
import razorpayWebhookRoutes from "./routes/webhooks/razorpay.js";
import paymentsRoutes from "./routes/payments/index.js";
// Sprint M5 ($-3) — public (no-auth) tier-availability facts for the
// marketing /pricing page + homepage panel.
import paymentsPublicRoutes from "./routes/payments/public.js";
// Sprint 4 / item A — Studio lock manual-approval + $24 unlock.
import studioUnlockRoutes from "./routes/studio-unlock/index.js";
import workspaceRoutes from "./routes/workspaces/index.js";
// Sprint 17.4.2 — per-user folder buckets for the dnd-kit sidebar.
import folderRoutes from "./routes/folders/index.js";
import sourcesRoutes from "./routes/workspaces/sources.js";
import workspaceSourcesRoutes from "./routes/workspaces/workspace-sources.js";
import factsRoutes from "./routes/workspaces/facts.js";
import moeRunsRoutes from "./routes/workspaces/moe-runs.js";
import workspacePeopleRoutes from "./routes/workspaces/people.js";
import workspaceTeamRoutes from "./routes/workspaces/team.js";
import workspaceLooksRoutes from "./routes/workspaces/looks.js";
// Read-only client config for the data-driven Moe (default message, engine flag).
// Sprint 16.8 — LLMOps v1: per-workspace persona body fork. Backs the
// persona editor; the orchestrator reads it at chat start.
import personaForksRoutes from "./routes/workspaces/persona-forks.js";
import canvasRoutes from "./routes/canvas/index.js";
import canvasSharedRoutes from "./routes/canvas/shared.js";
// Sprint 37A — image-as-canvas-primitive routes (POST upload + GET
// proxy). Registered before documents so the encapsulated multipart
// scope here doesn't share state with documents'.
import imageRoutes from "./routes/images/index.js";
// Sprint 27.2.4 — lazy-backfill endpoint for pre-v3 oversized blocks.
// POST /workspaces/:wsId/blocks/:blockId/summarize-if-missing.
import summarizeIfMissingRoutes from "./routes/workspaces/summarize-if-missing.js";
import templateRoutes from "./routes/templates/index.js";
import workspaceTemplateRoutes from "./routes/workspace-templates/index.js";
// Sprint 12.5h: routes/files retired. Every endpoint folded into
// routes/documents (data-model unification migration 0017).
// Sprint 12.6 (D3.1): internal test-cleanup endpoint for the
// staging Playwright matrix.
import testCleanupRoutes from "./routes/internal/test-cleanup.js";
import moeRoutes from "./routes/moe/index.js";
import modelsRoutes from "./routes/models/index.js";
import dataRoutes from "./routes/data/index.js";
// Moe Studio v1 Phase B4 — BYOK key storage + per-provider validation.
// /api/user/api-keys CRUD. Auth-gated; user-scoped (no workspace
// dimension). Read-side never returns decrypted bytes — only metadata.
import userKeysRoutes from "./routes/user-keys/index.js";
import userAccountRoutes from "./routes/user-account/index.js";
// Review M4 — consent before first use (GET/POST /user/account/consent*).
import userConsentRoutes from "./routes/user-account/consent.js";
// Launch A-N5 — a new analyst's own workspace org, made personal at the source (POST /user/personal-org).
import personalOrgRoutes from "./routes/user-account/personal-org.js";
// Comms — first-step guides: which ones a person has closed or already done (GET/POST /user/guides*).
import userGuidesRoutes from "./routes/user-account/guides.js";
import userAttributionRoutes from "./routes/user-account/attribution.js";
import connectorsRoutes from "./routes/connectors/index.js";
// Agents — user-authored conversational personas that inhabit the Moe chat
// in place of the default Moe. /api/agents CRUD; auth-gated, RLS-scoped.
import agentsRoutes from "./routes/agents/index.js";
import documentRoutes from "./routes/documents/index.js";
// simple.docs — the collaborative editing WebSocket (embedded Hocuspocus).
import collabSimpledocRoutes from "./routes/collab/simpledoc.js";
// simple.docs — agent read + Markdown-edit endpoints.
import simpledocAgentRoutes from "./routes/documents/simpledoc.js";
import simpledocSectionsRoutes from "./routes/documents/simpledoc-sections.js";
import leaseRoutes from "./routes/documents/leases.js";
import simpleslidesRoutes from "./routes/documents/simpleslides.js";
import lookPicturesRoutes from "./routes/documents/look-pictures.js";
import simplesheetsRoutes from "./routes/documents/simplesheets.js";
// Doc-sharing PR B — owner-authenticated share CRUD (migration 0105) +
// the no-auth public reader surface. Registered as their own plugins
// (not folded into documentRoutes) since the public one deliberately
// sits outside every auth/RLS gate — see routes/public/shares.ts.
import documentSharesRoutes from "./routes/documents/shares.js";
import publicSharesRoutes from "./routes/public/shares.js";
import publicLibraryRoutes from "./routes/public/library.js";
// PR C (doc-reader-preview) — authenticated in-app rendition preview,
// same 3-phase pattern as documentSharesRoutes but gated by workspace
// membership instead of a share token.
import documentRenditionRoutes from "./routes/documents/rendition.js";
import documentReviewRoutes from "./routes/documents/review.js";
import documentExportRoutes from "./routes/documents/export.js";
// The Document Server fetches draft decks here to draw their slides (token-gated, no session).
import deckDraftRoutes from "./routes/deck-drafts.js";
// PR D (doc-reader-share) — authenticated CTA-resolution lookup, its
// own route family (see the file's own doc comment for why it can't
// live in documentSharesRoutes or publicSharesRoutes).
import shareViewerContextRoutes from "./routes/shares/viewer-context.js";
import adminRoutes from "./routes/admin/index.js";
// Sprint 19 (Admin role for the App Owner) PR 1 — the GET /admin/me
// gate the frontend (admin) route group hits on mount. Registered
// next to adminRoutes for grouping; the same preHandler-based pattern
// (requirePlatformAdmin) now also gates every mutation route inside
// adminRoutes — see lib/admin/require-platform-admin.ts.
import adminMeRoutes from "./routes/admin/me.js";
// Sprint 19 PR 2 — real-data admin surface. Each file owns one or
// two routes under /admin/* and uses `requirePlatformAdmin`. The
// privileged mutation routes in routes/admin/index.ts (template
// publishing, hard-delete sweep, PATCH user role, org credit pool)
// were migrated onto the same audited preHandler in the audit-gap
// closure; the dead provision-missing route was removed.
import adminTenantsRoutes from "./routes/admin/tenants.js";
import adminUsersRoutes from "./routes/admin/users.js";
// Sprint 4 / item C — admin Users health & activity (Admin.pdf Goal 1).
import adminUserHealthRoutes from "./routes/admin/user-health.js";
import adminAuditLogRoutes from "./routes/admin/audit-log.js";
import adminFeedbackRoutes from "./routes/admin/feedback.js";
import adminNoticesRoutes from "./routes/admin/notices.js";
import feedbackRoutes from "./routes/comms/feedback.js";
import noticeRoutes from "./routes/comms/notices.js";
// Sprint 19 PR 3 — read-only impersonation. Three routes
// (start/stop/current) under /admin/impersonate. The auth plugin
// handles the `x-impersonate-token` binding + write-block; the
// routes here just manage session lifecycle.
import adminImpersonateRoutes from "./routes/admin/impersonate.js";
import adminBillingRoutes from "./routes/admin/billing.js";
// Phase 7 — longitudinal profitability (revenue − COGS = margin).
import adminProfitabilityRoutes from "./routes/admin/profitability.js";
// Sprint 4 / item D — inference cost observability (Admin.pdf Goal 2).
import adminInferenceCostsRoutes from "./routes/admin/inference-costs.js";
// Cockpit "Payments" tile — read-only RazorPay top-up analytics
// (revenue / conversion / top-buyers / gateway-config) from the payments table.
import adminPaymentsRoutes from "./routes/admin/payments.js";
// Cockpit "DevOps" tile (v1) — self-reported deploy/runtime status
// (revision, commit SHA, DB health, runtime config flags).
import adminDevopsRoutes from "./routes/admin/devops.js";
// Cockpit "Spend" tile — real GCP infra cost from the BigQuery billing export.
import adminSpendRoutes from "./routes/admin/spend.js";
// Moe backend observability — runs explorer + per-run drill-down.
import adminMoeRunsRoutes from "./routes/admin/moe-runs.js";
import adminMoeBenchRoutes from "./routes/admin/moe-bench.js";
import { moeBenchEnabled } from "./evals/bench/flag.js";
import adminMoeContentRoutes from "./routes/admin/moe-content.js";
import adminMoeLooksRoutes from "./routes/admin/moe-looks.js";
import adminMoeCodeViewRoutes from "./routes/admin/moe-code-view.js";
import { bootContent, stopContent } from "./moe-content/cache.js";
// F2: hands the shared number reader its Bench tables (rule:numbers.STYLES, rule:units); without it, the defaults.
import "./moe-content/numbers.js";
// Moe control plane — config / model registry / Expert inspection.
import adminMoeControlPlaneRoutes from "./routes/admin/moe-control-plane.js";
import adminWorkspaceTemplatesRoutes from "./routes/admin/workspace-templates.js";
import adminTemplateReaderRoutes from "./routes/admin/template-reader.js";
import userUsageRoutes from "./routes/user-usage/index.js";
// Org Console (PR2, enterprise-readiness) — the client-facing org
// admin surface at /organization.
import orgRoutes from "./routes/org/index.js";
// Admin cockpit — platform overview rollup that powers the /admin
// Dashboard (counts + window spend + top orgs/users). The org/user
// drill-ins it links into already exist (tenants.ts / users.ts).
import adminOverviewRoutes from "./routes/admin/overview.js";
// Admin-editable landing copy (Sprint 19 follow-up). One file for
// the admin CRUD surface, one for the public read endpoint that
// the marketing landing's <Copy> component fetches at render time.
import adminLandingCopyRoutes from "./routes/admin/landing-copy.js";
import adminLibraryRoutes from "./routes/admin/library.js";
import landingCopyPublicRoutes from "./routes/landing/copy.js";
// Unified marketing content engine — admin authoring CRUD + public
// cached reads for the blog, docs, legal pages, and standalone pages.
import adminMarketingContentRoutes from "./routes/admin/content.js";
import marketingContentPublicRoutes from "./routes/landing/content.js";
// Soft beta-gate — public email-capture endpoint for the marketing
// apex's /request-access page. Public (no Clerk), writes via adminDb.
import landingRequestAccessRoutes from "./routes/landing/request-access.js";
import internalRegistryRoutes from "./routes/internal/registry.js";
// Sprint 13 (E3) — daily document-retention sweep. Mounts under
// /internal (no global Clerk hook); self-gates on a Google-signed OIDC
// token from the blitz-v3-cron service account (lib/cron-auth.ts).
import internalHardDeleteSweepRoutes from "./routes/internal/hard-delete-sweep.js";
import internalReapStaleRunsRoutes from "./routes/internal/reap-stale-runs.js";
import internalRetentionSweepRoutes from "./routes/internal/retention-sweep.js";
import internalTeamSpendCheckRoutes from "./routes/internal/team-spend-check.js";
// Founder alerts: the daily digest (lib/founder-alerts.ts). Same /internal + OIDC posture as its siblings.
import internalFounderDigestRoutes from "./routes/internal/founder-digest.js";
import internalEraseDeletedUsersRoutes from "./routes/internal/erase-deleted-users.js";
// M3-E (E1) — daily lapse-downgrade sweep (money recce P1 #7). Same
// /internal + OIDC posture as its siblings above.
import internalReapLapsedSubscriptionsRoutes from "./routes/internal/reap-lapsed-subscriptions.js";
// Sprint M5 ($-3) — daily carry-over expiry sweep backstop. Same
// /internal + OIDC posture as its siblings above.
import internalSweepExpiredBundleGrantsRoutes from "./routes/internal/sweep-expired-bundle-grants.js";
// Issue #9 remediation — settlement reconciler sweep. Same /internal + OIDC
// posture as its siblings above.
import internalSettleOrphanedUsageRoutes from "./routes/internal/settle-orphaned-usage.js";
// Reader-polish brief §2.4 — daily share-expiry sweep. Same /internal +
// OIDC posture as its siblings above.
import internalSweepExpiredSharesRoutes from "./routes/internal/sweep-expired-shares.js";
// simple.data closeout brief item 3 — monthly catalog refresh. Same
// /internal + OIDC posture as its siblings above.
import internalSyncSimpleDataCatalogRoutes from "./routes/internal/sync-simple-data-catalog.js";
import { loggerOptions, generateReqId } from "./lib/logger.js";
import { createCostCap, createExtractionRateLimit } from "./lib/cost-caps.js";
import { isRateLimitExempt, type AllowListContext } from "./lib/rate-limit-allow.js";
import {
  isRateLimitedError,
  rateLimitedBody,
  registerRateLimits,
} from "./lib/rate-limit-buckets.js";
// Moe Studio v1 Phase B4 — non-throwing health check for the BYOK
// master key env var. Surfaced via a startup log line so a deploy
// missing MOE_STUDIO_DEK_MASTER_KEY is loud in Cloud Logging instead
// of silently failing on first /api/user/api-keys POST.
import { validateMasterKey } from "./lib/byok-crypto.js";
import { checkEnforcementAtStartup } from "./lib/credits/enforcement-check.js";
import { boxKind } from "./file-maker/box.js";
import { eq } from "drizzle-orm";
import { workspaces } from "./db/schema.js";
import { startBoxHealth } from "./file-maker/box-health.js";
import { startSlideRenderHealth } from "./lib/slide-render.js";

// A hop count N trusts the N nearest proxies. fastify 5.12 treats a bare number as "trust no
// one" (it cannot check the peer), so the count is passed as the equivalent function. On Cloud
// Run the nearest peer is always Google's front end, never a direct client.
function parseTrustProxy(
  value: string | undefined
): boolean | ((address: string, hop: number) => boolean) {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  const parsed = Number(normalized);
  if (Number.isInteger(parsed) && parsed >= 0) return (_address, hop) => hop < parsed;
  return false;
}

const fastify = Fastify({
  logger: loggerOptions,
  trustProxy: parseTrustProxy(process.env.FASTIFY_TRUST_PROXY),
  genReqId: generateReqId,
  // Surface the request id to callers so they can quote it
  // back when reporting issues. Cloud Logging will also index it.
  requestIdHeader: "x-request-id",
  requestIdLogLabel: "reqId",
  disableRequestLogging: false,
});

// Global error handler — strips Drizzle/PG/Node internals from 5xx
// responses so callers never see DB-shaped error messages on the wire.
// 4xx errors flow through with their original message (route code
// owns the user-facing copy in those cases).
//
// Without this hook Fastify's default handler echoes `error.message`
// verbatim into the body, which on a Drizzle error includes the raw
// SQL fragment that failed. The Settings UI then renders that as the
// user-facing error string — leaking schema details to the client.
fastify.setErrorHandler((error: FastifyError, request, reply) => {
  // A rate-limit refusal: its one body, and its one log line (written by the limiter, lib/rate-limit-buckets.ts).
  if (isRateLimitedError(error)) return reply.status(error.statusCode).send(rateLimitedBody(error));
  request.log.error({ err: error }, "unhandled_request_error");
  const statusCode = error.statusCode ?? 500;
  if (statusCode >= 500) {
    reply.status(statusCode).send({
      error: "internal_error",
      message: "Something went wrong on our end. Please try again.",
    });
  } else {
    reply.status(statusCode).send({
      error: error.code ?? "error",
      message: error.message,
    });
  }
});

// Moe Studio v1 Phase B4 — boot-time health check for the BYOK
// master key env var.
//
// Sprint 17.x (CTPO backend audit §3): promoted warn → throw in
// production. Pre-17.x the boot continued with BYOK silently dead
// (every POST to /api/user/api-keys returned a structured 503).
// The product story for BYOK was therefore broken without a loud
// signal — an analyst-facing 503 reads as a transient outage, not
// a misconfigured deploy. Promoting to boot-failure in prod makes
// the misconfiguration loud at Cloud Build's post-deploy verification
// step rather than surfacing weeks later in user reports.
//
// Cloud Run keeps serving traffic from the prior healthy revision
// when the new one fails to start, so a misbinding here surfaces
// as a deploy-aborted rather than an outage. Non-prod (dev/test)
// keeps the warn-only path so local development without the secret
// still boots — only `/api/user/api-keys POST` degrades to 503.
{
  const masterKeyCheck = validateMasterKey();
  if (!masterKeyCheck.ok) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `MOE_STUDIO_DEK_MASTER_KEY env var ${masterKeyCheck.reason} — BYOK encryption unavailable; refusing to start in production. Check Secret Manager binding on the API Cloud Run service.`
      );
    }
    fastify.log.error(
      { reason: masterKeyCheck.reason },
      "MOE_STUDIO_DEK_MASTER_KEY env var is missing or invalid — BYOK key storage will fail with a 503 until this is fixed. Check Secret Manager binding on the API Cloud Run service."
    );
  } else {
    fastify.log.info("MOE_STUDIO_DEK_MASTER_KEY validated — BYOK encryption available");
  }
}

// Which file box the file maker will use (none / docker / cloud-run), so the logs show it at boot.
fastify.log.info({ boxKind: boxKind(process.env) }, "file box");

async function start() {
  // Accept one or more allowed origins (comma-separated in CORS_ORIGIN).
  // Cloud Run exposes each service at two URL shapes (project-number and
  // short-id) — we want both served, plus any custom domain we point at it.
  const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  // Sprint 17.x (CTPO backend audit §9) — hard refusal of the
  // wildcard + credentials combo. `credentials: true` paired with
  // `Access-Control-Allow-Origin: *` is a browser-spec violation
  // that some browsers silently allow (effectively turning every
  // cross-origin request into an authenticated one). The CORS lib
  // would echo `*` if our origin callback returned it, so the
  // safest belt-and-braces is to refuse to start.
  if (allowedOrigins.includes("*")) {
    throw new Error(
      "cors_misconfigured: CORS_ORIGIN=* is unsafe when credentials:true; set explicit origin(s) and refuse to start"
    );
  }

  // Sprint 17.x (CTPO backend audit §9) — HTTP security headers.
  // Registered before any other plugin so every response (including
  // 4xx / 5xx from the global error handler above) carries the
  // defensive header set.
  //
  // Per-directive notes:
  //   - contentSecurityPolicy: the API returns JSON, not HTML; the
  //     default CSP would be fine but we narrow it to `default-src
  //     'self'` + `frame-ancestors 'none'` (the API must never be
  //     framed; that's a service boundary, not a UX choice).
  //   - crossOriginEmbedderPolicy: OFF. COEP requires every cross-
  //     origin response to opt in via `Cross-Origin-Resource-Policy`;
  //     our image-proxy + multipart uploads cross the web → api
  //     origin boundary, and enabling COEP would break those.
  //   - crossOriginResourcePolicy: cross-origin. The API serves the
  //     web app at a different origin (app.simplesurface.ai →
  //     api.simplesurface.ai); the default `same-origin` would
  //     block legitimate cross-origin reads.
  //   - strictTransportSecurity: 6 months + includeSubDomains; we
  //     own the apex and all api/onlyoffice subdomains.
  await fastify.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        "default-src": ["'self'"],
        "frame-ancestors": ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    strictTransportSecurity: {
      maxAge: 15552000,
      includeSubDomains: true,
    },
  });

  await fastify.register(cors, {
    origin: (origin, cb) => {
      // Non-browser requests (curl, server-to-server) have no Origin header.
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      // Deny cleanly — DO NOT throw. Throwing here makes @fastify/cors
      // return a 500 on the preflight OPTIONS, which masks "origin not
      // allow-listed" as "server error" (this is exactly what made the
      // landing edit-mode show "Admin check failed (API error)" when the
      // apex domain was missing from CORS_ORIGIN). `cb(null, false)`
      // omits the CORS headers so the browser blocks the request with a
      // normal CORS error, and the preflight returns 204 — the correct,
      // diagnosable shape. Log the rejected origin so a genuinely missing
      // allow-list entry is visible in Cloud Logging.
      fastify.log.warn({ event: "cors_origin_rejected", origin }, "CORS: origin not allow-listed");
      cb(null, false);
    },
    credentials: true,
    // The rate limiter's Retry-After, readable by the web app (another origin), so a client can wait as asked.
    exposedHeaders: ["Retry-After"],
  });

  // Global rate limiter.
  //
  // When REDIS_URL is set we use a Redis-backed store so budgets
  // are consistent across Cloud Run revisions / instances — the
  // shape we need as soon as we scale past one container. When
  // REDIS_URL is unset we fall back to the in-memory store, which
  // is fine for local dev and is safe even under horizontal scale
  // (it just under-counts, never over-counts).
  const redisUrl = process.env.REDIS_URL;
  const redis = redisUrl
    ? new Redis(redisUrl, {
        // Connection hardening for Cloud Memorystore: retry on
        // transient failures, don't crash the server on disconnect.
        maxRetriesPerRequest: 3,
        enableOfflineQueue: false,
        lazyConnect: false,
        connectTimeout: 10_000,
        // A slow Redis must not slow every request: each command gives up after this, and every caller already
        // carries on without Redis when a call fails (lib/redis-timeouts.ts).
        commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
        reconnectOnError(err) {
          // Reconnect on READONLY (replica failover) and similar
          // expected Cloud Memorystore transitions.
          return err.message.includes("READONLY");
        },
      })
    : undefined;

  if (redis) {
    redis.on("error", (err) => {
      // Don't log every reconnection — pino would drown in noise.
      if (err.message.includes("ECONNRESET")) return;
      fastify.log.warn({ err }, "redis connection error");
    });
    fastify.log.info("rate limiter using Redis store");
  } else {
    fastify.log.info("rate limiter using in-memory store (REDIS_URL unset)");
  }

  // Inc 8.7: expose the shared Redis client (or null) to routes so the
  // orchestrator can tee the SSE stream and the resume route can replay it.
  // Decorated even when null so `fastify.redis` is always defined; every
  // consumer degrades gracefully when it's null (resume → unavailable).
  fastify.decorate("redis", redis ?? null);

  // Sprint 16.1 (Phase 2 D3 cycle 2 audit fix): the e2e Playwright
  // suite runs ~24 tests against the SAME Clerk test user inside
  // ~90 seconds, generating 180+ requests in a 2-min window. With
  // 120/min/user, variance bursts cross the threshold and 429s flake
  // the suite. The allow-list ctx below is mutated AFTER dbPlugin
  // registers (boot-time lookup) so the predicate exempts the test
  // user — bounded to staging by virtue of CLERK_TEST_USER_WORKSPACE_ID
  // being unset in production. See lib/rate-limit-allow.ts header.
  const allowListCtx: AllowListContext = { e2eTestUserId: null };

  // The limits themselves (120/min global, 300/min per read route, 600/min per IP for socket upgrades) and the
  // 429 body live in lib/rate-limit-buckets.ts.
  await registerRateLimits(fastify, {
    redis,
    allowList: (req) => isRateLimitExempt(req, allowListCtx),
  });

  // Per-user LLM cost caps. Decorated on the Fastify instance
  // so downstream routes can `request.server.costCap.check(...)`
  // without pulling the Redis client around explicitly.
  fastify.decorate("costCap", createCostCap(redis, fastify.log));

  // Sprint 15 — per-workspace per-hour PDF extraction rate limit.
  // Same Redis client; different counter namespace. The
  // extract-region route reads this before calling Document AI to
  // bound the worst-case bill from a runaway loop.
  fastify.decorate("extractionRateLimit", createExtractionRateLimit(redis));

  await fastify.register(dbPlugin);

  // Sprint 16.1 (Phase 2 D3 cycle 2 audit): resolve the e2e test
  // user's Clerk userId from the workspace whose ID is provisioned
  // via CLERK_TEST_USER_WORKSPACE_ID. The result is cached into
  // `allowListCtx` (closed over by the rate-limit allow-list above),
  // so the predicate exempts the test user from rate limiting.
  // Production has no CLERK_TEST_USER_WORKSPACE_ID — the lookup is
  // skipped and `allowListCtx.e2eTestUserId` stays null, meaning no
  // exemption ever fires. See lib/rate-limit-allow.ts header.
  const e2eTestWorkspaceId = process.env.CLERK_TEST_USER_WORKSPACE_ID;
  if (e2eTestWorkspaceId) {
    try {
      const owner = await fastify.adminDb
        .select({ ownerId: workspaces.ownerId })
        .from(workspaces)
        .where(eq(workspaces.id, e2eTestWorkspaceId))
        .limit(1);
      if (owner.length === 0) {
        fastify.log.warn(
          { e2eTestWorkspaceId },
          "CLERK_TEST_USER_WORKSPACE_ID set but workspace not found — rate-limit exemption disabled"
        );
      } else {
        allowListCtx.e2eTestUserId = owner[0]!.ownerId;
        fastify.log.info(
          { e2eTestUserId: allowListCtx.e2eTestUserId },
          "rate-limit e2e test user identified — exempt from throttling"
        );
      }
    } catch (err) {
      // Log + degrade safely. If the lookup fails the rate limit
      // applies normally; the e2e suite may flake but the server
      // stays up. Production never enters this branch (no env var).
      fastify.log.error(
        { err },
        "failed to resolve e2e test user for rate-limit allow-list — exemption disabled"
      );
    }
  }

  // Sprint 16 §3.2: seed the global `predicates` table from the
  // TS-side registry on every boot. Idempotent INSERT … ON CONFLICT
  // DO UPDATE means existing rows pick up updated descriptions,
  // claim_schemas, and version bumps automatically. Adding a
  // predicate = TS-only change in packages/knowledge/src/predicates
  // + redeploy. Per CTPO Q8.
  //
  // Uses adminDb (blitz_migrator role with BYPASSRLS) because the
  // predicates table grants INSERT/UPDATE only to that role per
  // migration 0024.
  const { seedPredicates } = await import("./db/seed-predicates.js");
  const { adminDb: predicateSeederDb } = await import("./db/index.js");
  try {
    const { count } = await seedPredicates(predicateSeederDb, {
      info: (msg, meta) => fastify.log.info(meta ?? {}, msg),
      warn: (msg, meta) => fastify.log.warn(meta ?? {}, msg),
      error: (msg, meta) => fastify.log.error(meta ?? {}, msg),
    });
    fastify.log.info({ count }, "seed-predicates applied");
  } catch (err) {
    // Boot fails loudly if the seed errors. A skill route that
    // reads from `predicates` would otherwise see an empty table
    // and produce confusing 500s. Better to refuse to start.
    fastify.log.error({ err }, "seed-predicates failed at boot");
    throw err;
  }

  // Migration 0054 — seed the Moe control-plane table (moe_models from
  // MODEL_REGISTRY). Uses the ELEVATED handle
  // (adminDb / BYPASSRLS) because these platform tables reject runtime
  // writes. Idempotent: never clobbers admin edits. Tolerant of failure
  // — an empty Models table just means the admin UI is bare and the
  // runtime falls back to the TS constants.
  try {
    const { adminDb: moeControlPlaneDb } = await import("./db/index.js");
    const { ensureMoeControlPlane } = await import("./lib/ensure-moe-control-plane.js");
    const result = await ensureMoeControlPlane(moeControlPlaneDb, {
      info: (meta, msg) => fastify.log.info(meta, msg),
      warn: (meta, msg) => fastify.log.warn(meta, msg),
    });
    fastify.log.info(result, "ensureMoeControlPlane complete");
  } catch (err) {
    fastify.log.error(
      { err },
      "ensureMoeControlPlane failed at boot — Moe control-plane tables unseeded; runtime falls back to TS constants (boot continues)"
    );
  }

  // Release #73 — file jobs a restart cut off (lib/file-jobs.ts): a running job whose heartbeat is stale fails and is
  // charged what it metered up to its last beat (the one billing rule). System-wide, so the ELEVATED handle. Not awaited and never fatal: a read of a stale job fails it
  // too.
  void (async () => {
    const { adminDb: fileJobsDb } = await import("./db/index.js");
    const { sweepStaleFileJobsOnBoot } = await import("./lib/file-jobs.js");
    const { scopedRecords } = await import("./moe-next/scoped-record.js");
    const { staleFileJobCharge } = await import("./routes/moe/files.js");
    const { releaseStaleHoldFor } = await import("./routes/moe/deck-edit-services.js");
    // Now, and again once a job an old revision was still running has a stale beat (C4). Each job it fails goes on
    // the Moe bench's record when MOE_TRACE is on, and is charged what it metered up to its last beat.
    sweepStaleFileJobsOnBoot(
      fileJobsDb,
      fastify.log,
      undefined,
      scopedRecords(fileJobsDb, { log: fastify.log }),
      staleFileJobCharge(fastify),
      // Decks S4b: a change to slides cut off gives back the check-out it took.
      releaseStaleHoldFor(fastify)
    );
  })().catch((err) => fastify.log.error({ err }, "file jobs: the startup sweep failed"));
  // feat/workflows: workflow jobs a restart cut off are settled as interrupted (what they metered charged).
  void (async () => {
    const { adminDb: wfDb } = await import("./db/index.js");
    const { sweepStaleWorkflowJobsOnBoot } = await import("./routes/moe/workflow-jobs.js");
    await sweepStaleWorkflowJobsOnBoot(fastify, wfDb);
  })().catch((err) => fastify.log.error({ err }, "workflow jobs: the startup sweep failed"));

  await fastify.register(clerkAuthPlugin);
  await fastify.register(registryPlugin);

  await fastify.register(healthRoutes);
  await fastify.register(clerkWebhookRoutes);
  await fastify.register(razorpayWebhookRoutes);
  await fastify.register(paymentsRoutes);
  await fastify.register(paymentsPublicRoutes);
  await fastify.register(studioUnlockRoutes);
  await fastify.register(workspaceRoutes);
  await fastify.register(folderRoutes);
  await fastify.register(sourcesRoutes);
  await fastify.register(workspaceSourcesRoutes);
  await fastify.register(factsRoutes);
  await fastify.register(moeRunsRoutes);
  // K3 — collaboration: people in a workspace (list, add, invites, roles, the pay switch, remove, leave).
  await fastify.register(workspacePeopleRoutes);
  await fastify.register(workspaceTeamRoutes);
  await fastify.register(workspaceLooksRoutes);
  await fastify.register(personaForksRoutes);
  await fastify.register(canvasRoutes);
  // K4 — shared blocks and placements on personal canvases.
  await fastify.register(canvasSharedRoutes);
  // Sprint 37A — register before documentRoutes to keep the multipart
  // encapsulated scopes independent. Each route file registers
  // @fastify/multipart in its own plugin scope; ordering here is
  // belt-and-braces against any future shared decoration.
  await fastify.register(imageRoutes);
  await fastify.register(feedbackRoutes);
  await fastify.register(noticeRoutes);
  await fastify.register(summarizeIfMissingRoutes);
  await fastify.register(templateRoutes);
  await fastify.register(workspaceTemplateRoutes);
  await fastify.register(moeRoutes);
  // Moe Studio v1 Phase B3 — /api/models catalog. Fully-qualified
  // prefix; registration order is independent of other route files.
  await fastify.register(modelsRoutes);
  await fastify.register(dataRoutes);
  // Moe Studio v1 Phase B4 — /api/user/api-keys CRUD. Mounted after
  // moeRoutes for grouping with the Moe-Studio surface; the URL prefix
  // is fully qualified (/api/user/api-keys) so ordering is functionally
  // independent of every other route file.
  await fastify.register(userKeysRoutes);
  // Phase 2 — BYO-API connectors. /api/connectors CRUD + Test; fully
  // qualified prefix so registration order is independent of other
  // route files. Connectors are callable as agent tools in chat.
  await fastify.register(connectorsRoutes);
  // Agents — /api/agents CRUD (user-authored conversational personas).
  // Fully-qualified prefix; registration order is independent of other
  // route files.
  await fastify.register(agentsRoutes);
  // Sprint 12.5h: documentRoutes folds in every endpoint that
  // used to live under fileRoutes. Order: register AFTER moe so
  // the legacy /files compat shims don't shadow any moe routes
  // that share a prefix (none today, but cheap insurance).
  await fastify.register(documentRoutes);
  // simple.docs collaborative editing WS. Encapsulated scope — it
  // registers its own @fastify/websocket so HTTP-upgrade handling
  // stays scoped to GET /collab/simpledoc/:documentId.
  await fastify.register(collabSimpledocRoutes);
  // simple.docs agent read + Markdown-edit endpoints. Shares the one
  // Hocuspocus instance with the WS route (getSimpledocHocuspocus).
  await fastify.register(simpledocAgentRoutes);
  // Smart update (/update) foundation: document map, section writes, versions + restore.
  await fastify.register(simpledocSectionsRoutes);
  // K7 — check-out: the workspace's leases, check out / check in / release.
  await fastify.register(leaseRoutes);
  // simpleslides editing (phase 0): a deck changed by code (move, delete, duplicate), its versions and restore.
  await fastify.register(simpleslidesRoutes);
  // W1-E: the Styles picker's pictures (each Style drawn on three sample slides).
  await fastify.register(lookPicturesRoutes);
  // simplesheets in the web (phase 1): the marker's and Keep / Undo's words.
  await fastify.register(simplesheetsRoutes);
  await fastify.register(documentSharesRoutes);
  await fastify.register(documentRenditionRoutes);
  await fastify.register(documentReviewRoutes);
  await fastify.register(documentExportRoutes);
  await fastify.register(deckDraftRoutes);
  await fastify.register(shareViewerContextRoutes);
  await fastify.register(publicSharesRoutes);
  await fastify.register(publicLibraryRoutes);
  await fastify.register(adminRoutes);
  await fastify.register(adminMeRoutes);
  // Sprint 19 PR 2 — register after adminRoutes so the legacy
  // `/admin/users` removal in index.ts is reflected in the route
  // table; the new file owns `GET /admin/users` going forward.
  await fastify.register(adminTenantsRoutes);
  await fastify.register(adminUsersRoutes);
  await fastify.register(adminUserHealthRoutes);
  await fastify.register(adminAuditLogRoutes);
  await fastify.register(adminFeedbackRoutes);
  await fastify.register(adminNoticesRoutes);
  // Sprint 19 PR 3 — three routes for impersonation start/stop/current.
  // Auth plugin's write-block (clerk-auth.ts) handles the per-request
  // method gating; this file just manages session lifecycle.
  await fastify.register(adminImpersonateRoutes);
  await fastify.register(adminBillingRoutes);
  await fastify.register(adminProfitabilityRoutes);
  await fastify.register(adminInferenceCostsRoutes);
  await fastify.register(adminPaymentsRoutes);
  await fastify.register(adminDevopsRoutes);
  await fastify.register(adminSpendRoutes);
  // Moe backend observability — runs explorer + per-run drill-down.
  await fastify.register(adminMoeRunsRoutes);
  // The Moe bench (turn record reads + eval grader) — registered wherever MOE_BENCH=1, the live-named service included
  // (Joshua's 19 Oct 2026 decision, evals/bench/flag.ts); the routes 404 everywhere else. They are admin-only, and the
  // live service writes the turn record only for bench workspaces.
  if (moeBenchEnabled()) await fastify.register(adminMoeBenchRoutes);
  // The Moe content store's admin routes (draft, test, evaluate, publish, roll back): every service, admin-only; each
  // environment's bench publishes to its own environment.
  await fastify.register(adminMoeContentRoutes);
  // S6: the Bench's Looks studio (import many looks as drafts, preview them with no model call).
  await fastify.register(adminMoeLooksRoutes);
  // The bench's read-only code view (NEEDS API 4): registry code paths only, from the deployed build. Bench only.
  if (moeBenchEnabled()) await fastify.register(adminMoeCodeViewRoutes);
  // Moe control plane — config / model registry / Expert inspection.
  await fastify.register(adminMoeControlPlaneRoutes);
  await fastify.register(adminWorkspaceTemplatesRoutes);
  // POC: Genspark-style template zip → Classic skill draft (secret admin lab URL).
  await fastify.register(adminTemplateReaderRoutes);
  await fastify.register(userUsageRoutes);
  // Org Console (PR2) — client-facing org admin surface (/organization).
  await fastify.register(orgRoutes);
  // Self-serve account deletion (#23) — DPDP-required erasure entry point.
  await fastify.register(userAccountRoutes);
  await fastify.register(userConsentRoutes);
  await fastify.register(personalOrgRoutes);
  await fastify.register(userGuidesRoutes);
  // Where a sign-up came from: stored once on the person's own row.
  await fastify.register(userAttributionRoutes);
  // Admin cockpit — platform overview rollup (dashboard spine). Sits
  // on top of the per-tenant/per-user drill-ins above.
  await fastify.register(adminOverviewRoutes);
  // Landing copy: admin CRUD + public read.
  await fastify.register(adminLandingCopyRoutes);
  await fastify.register(adminLibraryRoutes);
  await fastify.register(landingCopyPublicRoutes);
  // Marketing content engine: admin authoring CRUD + public reads.
  await fastify.register(adminMarketingContentRoutes);
  await fastify.register(marketingContentPublicRoutes);
  // Soft beta-gate email capture (public, adminDb write).
  await fastify.register(landingRequestAccessRoutes);
  await fastify.register(internalRegistryRoutes);
  // Daily cron entry point for the soft-delete retention sweep. OIDC-
  // gated (Cloud Scheduler → blitz-v3-cron SA); shares runHardDeleteSweep
  // with the audited human twin POST /admin/hard-delete-sweep.
  await fastify.register(internalHardDeleteSweepRoutes);
  // Daily cron failure-backstop for account erasure. OIDC-gated (same
  // blitz-v3-cron SA); finishes any account marked deleted whose
  // synchronous webhook erasure never completed. Shares the eraseUser
  // engine with the user.deleted webhook + the admin erase twin.
  await fastify.register(internalEraseDeletedUsersRoutes);
  // Cron backstop for orphaned Moe runs (run-lifecycle hardening, PR-2).
  // OIDC-gated (same blitz-v3-cron SA); flips runs stranded 'running' by a
  // mid-loop crash to 'errored' so they terminate.
  await fastify.register(internalReapStaleRunsRoutes);
  // Daily cron for run-record retention: the turn record past 30 days, and chats deleted more than 30 days ago.
  await fastify.register(internalRetentionSweepRoutes);
  // Hourly cron for the team-account daily spend alert ($25 a day by default; an alert, never a block).
  await fastify.register(internalTeamSpendCheckRoutes);
  // Daily cron (08:00 India time) for the founder's digest email.
  await fastify.register(internalFounderDigestRoutes);
  // Daily lapse-downgrade sweep (M3-E / E1). OIDC-gated (same blitz-v3-cron
  // SA); reverts a subscription-dead + period-lapsed account to the free
  // plan (money recce P1 #7 — "no lifecycle exits").
  await fastify.register(internalReapLapsedSubscriptionsRoutes);
  // Daily carry-over expiry sweep backstop (Sprint M5 / $-3). OIDC-gated
  // (same blitz-v3-cron SA); claws back any carry-over bundle grant that
  // lapsed on an account that never transacted (the inline sweep in
  // debitAccountCredits/getAccountGateState already catches active ones).
  await fastify.register(internalSweepExpiredBundleGrantsRoutes);
  // Settlement reconciler (issue #9 remediation). OIDC-gated (same
  // blitz-v3-cron SA); sweeps metered_usage_events orphaned by a crash /
  // finalize-gap and settles them via the same idempotent claim the live
  // orchestrator uses. Armed cron body hardcodes scope="forward" only — see
  // deploy/cloud-scheduler.yaml.
  await fastify.register(internalSettleOrphanedUsageRoutes);
  // Reader-polish brief §2.4 — daily 30-day share-expiry sweep.
  // OIDC-gated (same blitz-v3-cron SA); expires a document_shares row
  // once it's gone 30 days with no view (see the route's own doc
  // comment). Cloud Scheduler entry NOT yet applied — see
  // deploy/cloud-scheduler.yaml's own warning.
  await fastify.register(internalSweepExpiredSharesRoutes);
  // simple.data closeout brief item 3 — monthly catalog refresh (indicators/
  // sources/countries from the World Bank). OIDC-gated (same blitz-v3-cron
  // SA). Deliberately does NOT also warm coverage/series data in the same
  // request — see the route file's own doc comment for why that has to stay
  // a separate, out-of-band operation. Cloud Scheduler entry NOT yet
  // applied — see deploy/cloud-scheduler.yaml.
  await fastify.register(internalSyncSimpleDataCatalogRoutes);
  // Sprint 12.6 (D3.1) — staging-only by configuration. The
  // endpoint refuses every call when INTERNAL_API_TOKEN or
  // CLERK_TEST_USER_WORKSPACE_ID is unset, so registration is
  // unconditionally safe across environments.
  await fastify.register(testCleanupRoutes);

  const port = parseInt(process.env.PORT || "8080", 10);
  const host = process.env.HOST || "0.0.0.0";

  // The Moe content store: one row read (3 s timeout, defaults on failure), then the publish subscriber. Off with
  // MOE_CONTENT_STORE=0. Every site module is loaded by now (the routes import them), so every default is registered.
  await bootContent(fastify.adminDb, fastify.redis, fastify.log);
  fastify.addHook("onClose", async () => {
    await stopContent();
  });

  try {
    await fastify.listen({ port, host });
    console.log(`API server running at http://localhost:${port}`);
    // The first check of the Cloud Run file box, so the first Excel ask after a deploy finds an answer.
    startBoxHealth();
    // The same for the slide renderer (simpleslides look-and-fix); a no-op without SLIDE_RENDER_URL.
    startSlideRenderHealth();
    // Review H2: shout if the credit enforcement switch is not 'enforce'.
    // Fire and forget; never blocks or fails startup.
    void checkEnforcementAtStartup(fastify.adminDb, fastify.log);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

/**
 * Graceful shutdown (run-lifecycle hardening / audit A4).
 *
 * On SIGTERM (every Cloud Run redeploy or scale-in) or SIGINT (local
 * Ctrl+C), drain in-flight HTTP/SSE requests via `fastify.close()` instead
 * of the abrupt `process.exit(0)` telemetry.ts used to do — short requests
 * finish and connections close cleanly rather than resetting mid-flight.
 *
 * First, every live chat turn and file job is stopped with a restart reason
 * (lib/live-work.ts, B-2): its own catch path finalizes it, charges what it
 * metered (the one billing rule) and tells the analyst ("interrupted when our server
 * restarted"). A turn can't be drained inside a ~10s grace, so it is closed
 * honestly instead of killed.
 *
 * Bounded by a timeout so nothing can hold the process open past Cloud Run's
 * termination grace window: if the closes and the drain don't finish in time
 * we force-exit, and whatever is still `running` is recovered by the
 * stale-run reaper cron (the backstop). OTel spans are flushed LAST, after
 * the drain, so the final run's trace still lands. Idempotent against a
 * repeated signal.
 */
let shuttingDown = false;
const SHUTDOWN_DRAIN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_DRAIN_TIMEOUT_MS || "8000", 10);
async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  fastify.log.info(
    { signal, drainTimeoutMs: SHUTDOWN_DRAIN_TIMEOUT_MS, liveWork: liveWorkCount() },
    "graceful shutdown: closing live work, then draining in-flight requests"
  );
  const drained = stopLiveWork()
    .then(() => fastify.log.info("graceful shutdown: live turns and file jobs closed"))
    .then(() => fastify.close())
    .then(() => fastify.log.info("graceful shutdown: fastify closed cleanly"))
    .catch((err: unknown) =>
      fastify.log.error({ err }, "graceful shutdown: fastify.close() failed")
    );
  const timedOut = new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      fastify.log.warn(
        "graceful shutdown: timed out — forcing exit (anything still running is left to the stale-run reaper)"
      );
      resolve();
    }, SHUTDOWN_DRAIN_TIMEOUT_MS);
    t.unref();
  });
  await Promise.race([drained, timedOut]);
  await shutdownTelemetry();
  process.exit(exitCode);
}
process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
// A stray rejection in detached work (a file job, a fire-and-forget write) used to crash the instance with every
// live turn and job still 'running' (A3-L8). Log it, close the live work the same way as a restart, then exit
// non-zero so Cloud Run replaces the instance.
process.on("unhandledRejection", (reason) => {
  fastify.log.fatal({ err: reason }, "unhandled rejection: closing live work, then exiting");
  void gracefulShutdown("unhandledRejection", 1);
});

start();
