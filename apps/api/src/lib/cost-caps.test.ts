/**
 * Tests for per-user LLM cost caps.
 *
 * We don't spin up a real Redis here — we write a minimal stub
 * that mimics the ioredis surface the cost-cap module actually
 * touches (get, incrby, expire, multi/exec). This keeps tests
 * fast (<10ms each) and deterministic.
 *
 * Invariants we care about:
 *
 *   - Without Redis, check() always returns allowed.
 *   - With Redis + MOE_DAILY_TOKEN_CAP=0, caps are disabled.
 *   - A user under the cap is allowed.
 *   - A user at/over the cap is blocked with retryAfterSec.
 *   - Redis read failures fail OPEN (allowed=true).
 *   - credit() increments and sets TTL.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import { createCostCap, createExtractionRateLimit, __testing } from "./cost-caps";

// Minimal stub with just the surface area createCostCap touches.
// Casting to `Redis` at the callsite is safe because the module
// only uses these members.
interface FakeRedis {
  get: (k: string) => Promise<string | null>;
  multi: () => FakeMulti;
  // For tests that want to simulate failures:
  failNextGet?: boolean;
}

interface FakeMulti {
  incrby: (k: string, n: number) => FakeMulti;
  expire: (k: string, s: number) => FakeMulti;
  exec: () => Promise<unknown[]>;
}

function makeFakeRedis(store: Map<string, number> = new Map()): FakeRedis {
  const fake: FakeRedis = {
    async get(key) {
      if (fake.failNextGet) {
        fake.failNextGet = false;
        throw new Error("redis read failed");
      }
      const v = store.get(key);
      return v === undefined ? null : String(v);
    },
    multi() {
      const ops: Array<() => void> = [];
      const m: FakeMulti = {
        incrby(k, n) {
          ops.push(() => store.set(k, (store.get(k) ?? 0) + n));
          return m;
        },
        expire() {
          // TTL is fire-and-forget in this harness.
          return m;
        },
        async exec() {
          ops.forEach((op) => op());
          return [];
        },
      };
      return m;
    },
  };
  return fake;
}

describe("createCostCap", () => {
  beforeEach(() => {
    // Reset env so per-test overrides are clean.
    delete process.env.MOE_DAILY_TOKEN_CAP;
    vi.useRealTimers();
  });

  it("is a no-op when no Redis is provided", async () => {
    const cap = createCostCap(undefined);
    const res = await cap.check("user-1");
    expect(res.allowed).toBe(true);
    expect(res.usedTokens).toBeUndefined();
    await expect(cap.credit("user-1", 1000)).resolves.toBeUndefined();
  });

  it("is a no-op when MOE_DAILY_TOKEN_CAP=0", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "0";
    const redis = makeFakeRedis();
    const cap = createCostCap(redis as unknown as Redis);
    const res = await cap.check("user-1");
    expect(res.allowed).toBe(true);
  });

  it("is a no-op by default so credits remain the sole customer spend gate", async () => {
    const redis = makeFakeRedis();
    const cap = createCostCap(redis as unknown as Redis);
    await cap.credit("user-1", 500_000);
    await expect(cap.check("user-1")).resolves.toEqual({ allowed: true });
  });

  it("allows a fresh user under the cap", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const redis = makeFakeRedis();
    const cap = createCostCap(redis as unknown as Redis);
    const res = await cap.check("user-1");
    expect(res.allowed).toBe(true);
    expect(res.usedTokens).toBe(0);
    expect(res.capTokens).toBe(1000);
  });

  it("blocks a user at or over the cap with retryAfterSec populated", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const redis = makeFakeRedis();
    const cap = createCostCap(redis as unknown as Redis);
    await cap.credit("user-1", 1200);
    const res = await cap.check("user-1");
    expect(res.allowed).toBe(false);
    expect(res.usedTokens).toBeGreaterThanOrEqual(1000);
    expect(res.capTokens).toBe(1000);
    expect(res.retryAfterSec).toBeGreaterThan(0);
    expect(res.retryAfterSec).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it("fails OPEN when Redis read throws", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const redis = makeFakeRedis();
    redis.failNextGet = true;
    const cap = createCostCap(redis as unknown as Redis);
    const res = await cap.check("user-1");
    // Failing closed on Redis outage would take the product down,
    // which is worse than overshooting the daily cap once.
    expect(res.allowed).toBe(true);
  });

  it("credit() increments the usage counter", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "10000";
    const store = new Map<string, number>();
    const redis = makeFakeRedis(store);
    const cap = createCostCap(redis as unknown as Redis);

    await cap.credit("user-1", 300);
    await cap.credit("user-1", 200);
    const res = await cap.check("user-1");
    expect(res.usedTokens).toBe(500);
  });

  it("credit() ignores non-positive amounts", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "10000";
    const store = new Map<string, number>();
    const redis = makeFakeRedis(store);
    const cap = createCostCap(redis as unknown as Redis);

    await cap.credit("user-1", 0);
    await cap.credit("user-1", -50);
    const res = await cap.check("user-1");
    expect(res.usedTokens).toBe(0);
  });

  it("scopes usage per-user-per-UTC-day via the key shape", () => {
    const { buildKey } = __testing;
    const k = buildKey("user-1");
    expect(k).toMatch(/^blitz-cap:user-1:\d{4}-\d{2}-\d{2}$/);
  });

  it("returns seconds until UTC midnight within 24h bound", () => {
    const s = __testing.secondsUntilUtcMidnight();
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(24 * 60 * 60);
  });
});

/* ── Sprint 15: ExtractionRateLimit tests ─────────────────────── */

describe("createExtractionRateLimit", () => {
  beforeEach(() => {
    delete process.env.MOE_EXTRACTION_HOURLY_CAP;
    vi.useRealTimers();
  });

  it("is a no-op when no Redis is provided", async () => {
    const limiter = createExtractionRateLimit(undefined);
    const res = await limiter.check("ws-1");
    expect(res.allowed).toBe(true);
    expect(res.used).toBeUndefined();
    await expect(limiter.credit("ws-1")).resolves.toBeUndefined();
  });

  it("is a no-op when MOE_EXTRACTION_HOURLY_CAP=0", async () => {
    process.env.MOE_EXTRACTION_HOURLY_CAP = "0";
    const redis = makeFakeRedis();
    const limiter = createExtractionRateLimit(redis as unknown as Redis);
    const res = await limiter.check("ws-1");
    expect(res.allowed).toBe(true);
  });

  it("allows a fresh workspace under the cap", async () => {
    const redis = makeFakeRedis();
    const limiter = createExtractionRateLimit(redis as unknown as Redis);
    const res = await limiter.check("ws-1");
    expect(res.allowed).toBe(true);
    expect(res.used).toBe(0);
    expect(res.cap).toBe(__testing.DEFAULT_HOURLY_EXTRACTION_CAP);
  });

  it("blocks a workspace at the cap with retryAfterSec populated", async () => {
    process.env.MOE_EXTRACTION_HOURLY_CAP = "3";
    const redis = makeFakeRedis();
    const limiter = createExtractionRateLimit(redis as unknown as Redis);
    await limiter.credit("ws-1");
    await limiter.credit("ws-1");
    await limiter.credit("ws-1");
    const res = await limiter.check("ws-1");
    expect(res.allowed).toBe(false);
    expect(res.used).toBe(3);
    expect(res.cap).toBe(3);
    expect(res.retryAfterSec).toBeGreaterThan(0);
    expect(res.retryAfterSec).toBeLessThanOrEqual(60 * 60);
  });

  it("counters scope per workspace", async () => {
    process.env.MOE_EXTRACTION_HOURLY_CAP = "2";
    const redis = makeFakeRedis();
    const limiter = createExtractionRateLimit(redis as unknown as Redis);
    await limiter.credit("ws-1");
    await limiter.credit("ws-1");
    // ws-1 is at cap; ws-2 is fresh.
    const ws1 = await limiter.check("ws-1");
    const ws2 = await limiter.check("ws-2");
    expect(ws1.allowed).toBe(false);
    expect(ws2.allowed).toBe(true);
  });

  it("fails OPEN when Redis read throws", async () => {
    process.env.MOE_EXTRACTION_HOURLY_CAP = "1";
    const redis = makeFakeRedis();
    redis.failNextGet = true;
    const limiter = createExtractionRateLimit(redis as unknown as Redis);
    const res = await limiter.check("ws-1");
    expect(res.allowed).toBe(true);
  });

  it("scopes per-workspace per-UTC-hour via key shape", () => {
    const { buildExtractionKey } = __testing;
    const k = buildExtractionKey("ws-1");
    expect(k).toMatch(/^blitz-extract:ws-1:\d{4}-\d{2}-\d{2}T\d{2}$/);
  });

  it("returns seconds until next UTC hour within 1h bound", () => {
    const s = __testing.secondsUntilNextUtcHour();
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(60 * 60);
  });

  it("default cap matches the Sprint 15 plan (30/hour)", () => {
    expect(__testing.DEFAULT_HOURLY_EXTRACTION_CAP).toBe(30);
  });
});
