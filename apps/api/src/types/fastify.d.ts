/**
 * Fastify module augmentation for Blitz-specific decorators.
 *
 * This file is picked up automatically by TypeScript because
 * apps/api/tsconfig.json includes `src/**`. Nothing imports it
 * directly — the `declare module` block augments the Fastify
 * type surface globally.
 */

import type { Redis } from "ioredis";
import type { CostCap, ExtractionRateLimit } from "../lib/cost-caps";

declare module "fastify" {
  interface FastifyInstance {
    /**
     * The shared Redis client (Memorystore), or null when REDIS_URL is
     * unset. Inc 8.7 reads it for the SSE resume event store; cost-cap +
     * rate-limit also use it (passed directly in server.ts). Null on
     * instances without Redis — every consumer must degrade gracefully.
     */
    redis: Redis | null;
    /**
     * Per-user LLM cost caps, wired in server.ts once Redis is
     * configured. On instances without Redis this is still
     * present but its `.check()` always returns allowed.
     */
    costCap: CostCap;
    /**
     * Sprint 15 — per-workspace per-hour PDF extraction rate limit.
     * Bounds the worst-case Document AI bill from a runaway
     * extraction loop. Same Redis instance as costCap; on
     * instances without Redis the rate limit is disabled and
     * `.check()` always returns allowed.
     */
    extractionRateLimit: ExtractionRateLimit;
  }
}
