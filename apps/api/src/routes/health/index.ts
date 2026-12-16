import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";

/**
 * Liveness + readiness probes.
 *
 * `/health` is LIVENESS only — it returns 200 as long as the process is
 * up. It deliberately does NOT touch the DB so a transient DB blip
 * doesn't make Cloud Run kill an otherwise-healthy instance. The load
 * balancer + uptime checks point here, and rate-limit exemption keys on
 * this exact path.
 *
 * `/ready` is READINESS — it runs a cheap `SELECT 1` against the runtime
 * pool with a short timeout. Sprint 43 connection-pool fix: before this,
 * NOTHING in the probe surface touched the DB, so when the runtime pool
 * got wedged (every connection pinned by a long-running skill run — the
 * 2026-06-01 outage), Cloud Run had no signal to recycle the instance.
 * A pool-wedged instance kept serving 504s indefinitely. `/ready`
 * surfaces pool health: if a connection can't be acquired + a trivial
 * query can't complete within `READINESS_TIMEOUT_MS`, it returns 503 so
 * the orchestrator (or an operator) can drain / recycle the instance.
 *
 * The timeout is the load-bearing part: without it, `/ready` would
 * itself queue behind the saturated pool and hang, which is exactly the
 * failure mode we're detecting. `Promise.race` against a timer bounds
 * the probe regardless of pool state.
 */
const READINESS_TIMEOUT_MS = 2000;

export default async function healthRoutes(fastify: FastifyInstance) {
  // Liveness — no DB touch.
  fastify.get("/health", async () => {
    return { status: "ok", version: "0.1.0" };
  });

  // Readiness — DB-aware. Cheap `SELECT 1` bounded by a short timeout so
  // a wedged pool surfaces as 503 instead of a hung probe.
  fastify.get("/ready", async (_request, reply) => {
    const timeout = new Promise<never>((_resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error(`readiness_db_timeout_${READINESS_TIMEOUT_MS}ms`));
      }, READINESS_TIMEOUT_MS);
      // Don't keep the event loop alive solely for this timer.
      if (typeof t.unref === "function") t.unref();
    });

    try {
      await Promise.race([fastify.db.execute(sql`SELECT 1`), timeout]);
      return { status: "ready", db: "ok" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      fastify.log.warn({ event: "readiness_check_failed", message }, "readiness_check_failed");
      // 503 Service Unavailable — the standard "not ready to serve"
      // signal Cloud Run / load balancers act on.
      return reply.status(503).send({ status: "unready", db: "unavailable", reason: message });
    }
  });
}
