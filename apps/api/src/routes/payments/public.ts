/**
 * Public tier-availability route (Sprint M5 / $-3) — no auth.
 *
 * Monthly plans are RETIRED (pay as you go only, decision 7 Oct 2026,
 * launch blocker 1), so this answers an empty list with `retired: true`.
 * The route stays so an old cached page or client that still calls it
 * gets a clear answer instead of a 404: every tier reads as not
 * purchasable, which is exactly what the pre-retirement clients already
 * render as "not available".
 */
import type { FastifyInstance } from "fastify";

const PUBLIC_CACHE = "public, max-age=60, stale-while-revalidate=300";

export default async function paymentsPublicRoutes(fastify: FastifyInstance) {
  fastify.get("/payments/tiers", async (_request, reply) => {
    reply.header("Cache-Control", PUBLIC_CACHE);
    return reply.send({ tiers: [], retired: true });
  });
}
