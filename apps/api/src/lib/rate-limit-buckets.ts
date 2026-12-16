/**
 * The API's rate limits, in one place (collaboration S2, 3 Nov 2026).
 *
 * Three budgets:
 *   - GLOBAL_LIMIT: 120 requests a minute per signed-in person (per IP before sign-in), across all their tabs. Writes
 *     and everything not listed below draw on it.
 *   - READ_LIMIT: 300 a minute per person, per route, for the cheap reads every page and every return to a tab makes
 *     (READ_ROUTES). Each gets its own counter, so reads can never use up the budget a save, a share or an open needs.
 *   - COLLAB_UPGRADE_LIMIT: 600 a minute per IP for the two collaboration socket upgrades. The upgrade request carries
 *     no sign-in (the socket signs in after it opens), so it can only be counted by address, and everyone behind one
 *     office router shares it. The socket server already caps each person at 12 sockets and checks sign-in on each.
 *
 * Routes that already set their own `config.rateLimit` (the Moe send, file start, Bench reads…) keep it.
 *
 * Every refusal answers one shape, `{ error: "rate_limited", line: "busy", retryAfterSec, statusCode: 429, message }`,
 * with `Retry-After`. `message` stays the plugin's own words ("Rate limit exceeded, retry in 44 seconds"): the web
 * parses it (lib/api-retry-after.ts). Each refusal writes one log line, `event: "rate_limited"`, naming the route,
 * the budget and whether the key was a person or an address, so a load proof can name the endpoint.
 */

import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest, RouteOptions } from "fastify";
import type { Redis } from "ioredis";

export const GLOBAL_LIMIT = { max: 120, timeWindow: "1 minute" } as const;
export const READ_LIMIT = { max: 300, timeWindow: "1 minute" } as const;
const COLLAB_UPGRADE_LIMIT = {
  max: 600,
  timeWindow: "1 minute",
  keyGenerator: (req: FastifyRequest) => req.ip,
} as const;

/** GET routes on READ_LIMIT, exactly as registered (param names included). */
export const READ_ROUTES: readonly string[] = [
  "/workspaces",
  "/workspaces/:id",
  "/workspaces/collab-lines",
  "/documents/simpleslides/lines",
  "/documents/:id/simpleslides",
  "/documents/:id/simpleslides/boxes",
  "/workspaces/:id/people",
  "/workspaces/:id/team",
  "/workspaces/:id/team/unread",
  "/workspaces/:workspaceId/leases",
  "/workspaces/:workspaceId/canvas/shared",
  "/workspaces/:workspaceId/moe/runs",
  "/workspaces/:workspaceId/moe/runs/:runId",
  "/workspaces/:workspaceId/moe/runs/:runId/canvas-artifacts",
  "/moe/file/thread/:threadId",
  "/moe/file/:filingId",
  "/moe/files/jobs/:jobId",
  "/moe/workflows/jobs/:jobId",
  "/admin/me",
  "/admin/impersonate/current",
  "/user/credits",
  "/notices",
];

/** The collaboration socket upgrades (routes/collab/simpledoc.ts). */
export const COLLAB_UPGRADE_ROUTES: readonly string[] = [
  "/collab/simpledoc/:documentId",
  "/collab/canvas/:workspaceId",
];

type Bucket = "global" | "read" | "collab_upgrade" | "route";

/** Which budget a request was counted on, from its route's config. */
function bucketOf(rateLimitConfig: unknown): Bucket {
  if (rateLimitConfig == null) return "global";
  if (rateLimitConfig === READ_LIMIT) return "read";
  if (rateLimitConfig === COLLAB_UPGRADE_LIMIT) return "collab_upgrade";
  return "route";
}

/** The refusal the limiter throws; the API's error handler sends `rateLimitedBody` of it. */
interface RateLimitedError extends Error {
  code: "rate_limited";
  statusCode: number;
  retryAfterSec: number;
}

export function isRateLimitedError(err: unknown): err is RateLimitedError {
  return (err as { code?: unknown } | null)?.code === "rate_limited";
}

/** The one 429 body. */
export function rateLimitedBody(err: RateLimitedError) {
  return {
    error: "rate_limited" as const,
    line: "busy" as const,
    retryAfterSec: err.retryAfterSec,
    statusCode: err.statusCode,
    message: err.message,
  };
}

/** The limiter's errorResponseBuilder: the typed refusal, and its one log line. */
function buildRateLimitedError(
  req: FastifyRequest,
  ctx: { statusCode: number; max: number; ttl: number; after: string }
): RateLimitedError {
  const retryAfterSec = Math.max(0, Math.ceil(ctx.ttl / 1000));
  const bucket = bucketOf(req.routeOptions.config?.rateLimit);
  const userId = bucket === "collab_upgrade" ? undefined : req.authUser?.id;
  req.log.warn(
    {
      event: "rate_limited",
      route: `${req.method} ${req.routeOptions.url ?? req.url}`,
      bucket,
      keyKind: userId ? "user" : "ip",
      userId: userId ?? null,
      limit: ctx.max,
      retryAfterSec,
    },
    "rate_limited"
  );
  // The plugin's own words, unchanged: the web reads "retry in N seconds" from them.
  const err = new Error(`Rate limit exceeded, retry in ${ctx.after}`) as RateLimitedError;
  err.code = "rate_limited";
  err.statusCode = ctx.statusCode;
  err.retryAfterSec = retryAfterSec;
  return err;
}

/**
 * Puts the listed routes on their budgets. Must be added BEFORE the limiter registers: its own onRoute hook reads
 * `config.rateLimit` as each route is added. A route that already set its own limit keeps it. Returns the listed
 * routes that never matched, filled in as routes register (read it after `ready`).
 */
function stampBuckets(fastify: FastifyInstance): { unmatched: () => string[] } {
  const seen = new Set<string>();
  fastify.addHook("onRoute", (route: RouteOptions) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (!methods.includes("GET")) return;
    const limit = READ_ROUTES.includes(route.url)
      ? READ_LIMIT
      : COLLAB_UPGRADE_ROUTES.includes(route.url)
        ? COLLAB_UPGRADE_LIMIT
        : null;
    if (!limit) return;
    seen.add(route.url);
    const config = (route.config ?? {}) as Record<string, unknown>;
    if (config.rateLimit != null) return;
    route.config = { ...config, rateLimit: limit } as RouteOptions["config"];
  });
  return {
    unmatched: () => [...READ_ROUTES, ...COLLAB_UPGRADE_ROUTES].filter((u) => !seen.has(u)),
  };
}

interface RegisterRateLimitsOptions {
  redis?: Redis;
  allowList: (req: FastifyRequest) => boolean;
}

/** The limiter as the API runs it: the budgets above, keyed by person (else IP), failing open on a store error. */
export async function registerRateLimits(
  fastify: FastifyInstance,
  opts: RegisterRateLimitsOptions
): Promise<void> {
  const buckets = stampBuckets(fastify);
  fastify.addHook("onReady", async () => {
    const missing = buckets.unmatched();
    if (missing.length)
      fastify.log.warn(
        { event: "rate_limit_routes_missing", routes: missing },
        "rate-limit buckets name routes that are not registered"
      );
  });
  await fastify.register(rateLimit, {
    global: true,
    ...GLOBAL_LIMIT,
    // Run in preHandler so the Clerk auth plugin has already populated `request.authUser` by the time we derive the key.
    hook: "preHandler",
    allowList: opts.allowList,
    redis: opts.redis,
    // Fail open: a Redis blip must never take the API down (it under-counts, never over-counts).
    skipOnError: true,
    nameSpace: "blitz-rl:",
    // The signed-in person, so people behind one NAT don't share a budget; the IP before sign-in.
    keyGenerator: (req) => req.authUser?.id || req.ip,
    errorResponseBuilder: buildRateLimitedError,
  });
}
