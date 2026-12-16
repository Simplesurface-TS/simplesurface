/**
 * Per-user LLM cost caps.
 *
 * Tracks token usage per user per UTC day in Redis. When a user
 * exceeds the configured daily cap, further Moe runs return 429
 * with a Retry-After pointing at UTC midnight.
 *
 * Design rules:
 *
 *  - Redis key layout: `blitz-cap:<userId>:<YYYY-MM-DD>` → integer
 *    token count. TTL set to 48h so yesterday's keys roll off
 *    without us having to sweep.
 *  - We check the cap BEFORE the expensive LLM call; the check is
 *    O(1) Redis GET. We credit AFTER, using INCRBY, so a single
 *    run that goes over the cap is permitted to finish (we don't
 *    want to hang up a half-done response). Subsequent runs are
 *    blocked until midnight.
 *  - When Redis is unreachable we fail OPEN — rate-limit is the
 *    backstop for runaway spend, and disabling a product because
 *    Redis is down is a worse failure than over-shooting the
 *    daily cap by a few thousand tokens.
 *  - When REDIS_URL is unset (local dev, tests) we no-op. Daily
 *    caps aren't a local-dev concern and adding fake infra slows
 *    iteration.
 */

import type { Redis } from "ioredis";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily token caps are an operator-set emergency circuit breaker, not a
 * customer-facing allowance. The balance gate before each run is the
 * authoritative spend path (no in-run stop: a running answer finishes, the
 * next run is refused at 0 or below): an implicit token cap can otherwise block an
 * account that still has credits, creating a second gate that disagrees with
 * the meter. Set MOE_DAILY_TOKEN_CAP to a positive value only when an
 * explicitly reviewed operational ceiling is required; absent configuration,
 * the cap is disabled.
 */
const DEFAULT_DAILY_TOKEN_CAP = 0;

export interface CostCap {
  /** `undefined` if no Redis — caller should treat as unlimited. */
  check(userId: string): Promise<CapCheckResult>;
  credit(userId: string, tokens: number): Promise<void>;
}

export interface CapCheckResult {
  allowed: boolean;
  /** Tokens used so far today. Undefined if caps are disabled. */
  usedTokens?: number;
  /** Hard cap in force. Undefined if caps are disabled. */
  capTokens?: number;
  /** Seconds until midnight UTC; set when allowed=false. */
  retryAfterSec?: number;
}

export function createCostCap(
  redis: Redis | undefined,
  // Optional structured logger (fastify.log-shaped). Repo-review C5: the
  // cap used to degrade to a no-op SILENTLY when Redis was absent and to
  // swallow every fail-open without a trace — an operator could believe
  // the daily backstop was active when it wasn't. Degradation stays
  // fail-open by design (blocking the product on a Redis blip is the
  // worse failure), but it must be observable.
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
    info?: (obj: Record<string, unknown>, msg: string) => void;
  }
): CostCap {
  const capTokens = readCapFromEnv();

  if (!redis || capTokens === 0) {
    if (capTokens === 0) {
      // Deliberate safe default: credits are the product spend boundary. A
      // positive MOE_DAILY_TOKEN_CAP is an explicit operator override.
      logger?.info?.({ capTokens }, "daily token cap disabled (no operator ceiling configured)");
    } else {
      logger?.warn(
        { capTokens },
        "daily token cap DISABLED — no Redis available; per-user daily budget is not enforced"
      );
    }
    // No-op cap. Same shape so callers don't branch.
    return {
      async check() {
        return { allowed: true };
      },
      async credit() {
        /* noop */
      },
    };
  }

  return {
    async check(userId) {
      const key = buildKey(userId);
      let used = 0;
      try {
        const raw = await redis.get(key);
        used = raw ? Number(raw) : 0;
        if (!Number.isFinite(used) || used < 0) used = 0;
      } catch (err) {
        // Fail open — see the file header for the rationale — but LOUDLY:
        // a Redis outage means the daily backstop is not enforcing.
        logger?.warn(
          { userId, error: err instanceof Error ? err.message : String(err) },
          "daily token cap check failed — failing open (cap not enforced for this call)"
        );
        return { allowed: true };
      }
      if (used >= capTokens) {
        return {
          allowed: false,
          usedTokens: used,
          capTokens,
          retryAfterSec: secondsUntilUtcMidnight(),
        };
      }
      return { allowed: true, usedTokens: used, capTokens };
    },

    async credit(userId, tokens) {
      if (tokens <= 0) return;
      const key = buildKey(userId);
      try {
        await redis
          .multi()
          .incrby(key, tokens)
          // 48h TTL so yesterday's keys roll off without a sweep job.
          .expire(key, 2 * 24 * 60 * 60)
          .exec();
      } catch (err) {
        // Credits failing means our accounting drifts slightly; don't
        // surface this to the caller — but leave a trace (C5).
        logger?.warn(
          { userId, tokens, error: err instanceof Error ? err.message : String(err) },
          "daily token cap credit failed — usage under-counted for today"
        );
      }
    },
  };
}

function readCapFromEnv(): number {
  const raw = process.env.MOE_DAILY_TOKEN_CAP;
  if (raw === undefined) return DEFAULT_DAILY_TOKEN_CAP;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_DAILY_TOKEN_CAP;
  return n;
}

function buildKey(userId: string): string {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD in UTC
  return `blitz-cap:${userId}:${today}`;
}

function secondsUntilUtcMidnight(): number {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((midnight.getTime() - now.getTime()) / 1000));
}

/* ── Sprint 15: per-workspace per-hour PDF extraction rate limit ──
 *
 * The extract-region route (apps/api/src/routes/documents/index.ts)
 * calls Document AI Form Parser at ~$0.03 per region. Without a
 * ceiling, a malicious or buggy client could rack up $50/min by
 * looping. Sprint 16 (billing) will replace this with proper
 * credit metering keyed off the credit unit definition in
 * memory/project_blitz_v3_round3_decisions.md; until then we
 * enforce a hard hourly cap per workspace.
 *
 * Same Redis as the LLM cost cap above. Different key namespace
 * (`blitz-extract:` prefix) so the two counters are independent.
 *
 * Failure mode: if Redis is unreachable we fail OPEN, same
 * rationale as the LLM cap (a missing rate-limit shouldn't take
 * down the product). The pdf_extractions row's `cost_usd` column
 * is the durable accounting record; rate-limit is the runaway
 * guard.
 */

const DEFAULT_HOURLY_EXTRACTION_CAP = 30;

export interface ExtractionRateLimit {
  check(workspaceId: string): Promise<ExtractionRateLimitResult>;
  credit(workspaceId: string): Promise<void>;
}

export interface ExtractionRateLimitResult {
  allowed: boolean;
  /** Number of extractions used in the current hour. Undefined when
   * caps are disabled (no Redis or cap=0). */
  used?: number;
  /** Hard cap in force. Undefined when disabled. */
  cap?: number;
  /** Seconds until the start of the next UTC hour; set when
   * allowed=false so the caller can populate Retry-After. */
  retryAfterSec?: number;
}

export function createExtractionRateLimit(redis: Redis | undefined): ExtractionRateLimit {
  const cap = readExtractionCapFromEnv();

  if (!redis || cap === 0) {
    return {
      async check() {
        return { allowed: true };
      },
      async credit() {
        /* noop */
      },
    };
  }

  return {
    async check(workspaceId) {
      const key = buildExtractionKey(workspaceId);
      let used = 0;
      try {
        const raw = await redis.get(key);
        used = raw ? Number(raw) : 0;
        if (!Number.isFinite(used) || used < 0) used = 0;
      } catch {
        return { allowed: true };
      }
      if (used >= cap) {
        return {
          allowed: false,
          used,
          cap,
          retryAfterSec: secondsUntilNextUtcHour(),
        };
      }
      return { allowed: true, used, cap };
    },

    async credit(workspaceId) {
      const key = buildExtractionKey(workspaceId);
      try {
        await redis
          .multi()
          // incrby(key, 1) is identical to incr(key) but uses the
          // same fake-stub surface as the existing cost-cap above
          // so test plumbing reuses the same fake redis.
          .incrby(key, 1)
          // 2-hour TTL so the previous hour's slot rolls off without
          // needing a sweep job. The slot itself is keyed by UTC hour
          // string so two adjacent hours have distinct keys.
          .expire(key, 2 * 60 * 60)
          .exec();
      } catch {
        // Drift the counter slightly rather than fail the call.
      }
    },
  };
}

function readExtractionCapFromEnv(): number {
  const raw = process.env.MOE_EXTRACTION_HOURLY_CAP;
  if (raw === undefined) return DEFAULT_HOURLY_EXTRACTION_CAP;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_HOURLY_EXTRACTION_CAP;
  return n;
}

function buildExtractionKey(workspaceId: string): string {
  // YYYY-MM-DDTHH UTC slot.
  const slot = new Date().toISOString().slice(0, 13);
  return `blitz-extract:${workspaceId}:${slot}`;
}

function secondsUntilNextUtcHour(): number {
  const now = new Date();
  const next = new Date(now);
  next.setUTCHours(now.getUTCHours() + 1, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

// Exported for tests that want to reason about the key shape.
export const __testing = {
  buildKey,
  readCapFromEnv,
  secondsUntilUtcMidnight,
  DAY_MS,
  buildExtractionKey,
  readExtractionCapFromEnv,
  secondsUntilNextUtcHour,
  DEFAULT_HOURLY_EXTRACTION_CAP,
};
