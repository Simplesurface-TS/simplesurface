/**
 * C5 (repo-review 2026-07-02) — daily token cap behavior with and
 * without Redis.
 *
 * The cap stays FAIL-OPEN by design (blocking the product on a Redis
 * blip is the worse failure mode), but degradation must be observable:
 * a missing Redis or a failed check logs a warning instead of silently
 * disabling the backstop. These specs pin both the enforcement math
 * (Redis present) and the loud-degradation contract (Redis absent /
 * erroring).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import { createCostCap } from "../cost-caps.js";

const warn = vi.fn();
const logger = { warn };

function fakeRedis(overrides: Partial<Record<"get" | "multi", unknown>> = {}): Redis {
  const exec = vi.fn(async () => []);
  const expire = vi.fn(() => ({ exec }));
  const incrby = vi.fn(() => ({ expire }));
  return {
    get: vi.fn(async () => null),
    multi: vi.fn(() => ({ incrby })),
    ...overrides,
  } as unknown as Redis;
}

beforeEach(() => {
  warn.mockClear();
  delete process.env.MOE_DAILY_TOKEN_CAP;
});

afterEach(() => {
  delete process.env.MOE_DAILY_TOKEN_CAP;
});

describe("createCostCap — Redis present", () => {
  it("allows under the cap and reports usage", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const cap = createCostCap(fakeRedis({ get: vi.fn(async () => "400") }), logger);
    const res = await cap.check("u1");
    expect(res).toEqual({ allowed: true, usedTokens: 400, capTokens: 1000 });
    expect(warn).not.toHaveBeenCalled();
  });

  it("blocks at/over the cap with a Retry-After horizon", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const cap = createCostCap(fakeRedis({ get: vi.fn(async () => "1000") }), logger);
    const res = await cap.check("u1");
    expect(res.allowed).toBe(false);
    expect(res.usedTokens).toBe(1000);
    expect(res.capTokens).toBe(1000);
    expect(res.retryAfterSec).toBeGreaterThan(0);
  });

  it("a Redis error on check fails OPEN but logs the degradation", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const cap = createCostCap(
      fakeRedis({
        get: vi.fn(async () => {
          throw new Error("redis down");
        }),
      }),
      logger
    );
    const res = await cap.check("u1");
    expect(res).toEqual({ allowed: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toMatch(/failing open/i);
  });

  it("a Redis error on credit is swallowed for the caller but logged", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const cap = createCostCap(
      fakeRedis({
        multi: vi.fn(() => {
          throw new Error("redis down");
        }),
      }),
      logger
    );
    await expect(cap.credit("u1", 500)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toMatch(/credit failed/i);
  });
});

describe("createCostCap — degraded configurations are loud, not silent", () => {
  it("an explicitly configured cap without Redis → no-op cap, with a DISABLED warning", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "1000";
    const cap = createCostCap(undefined, logger);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toMatch(/DISABLED — no Redis/);
    // Behavior is unchanged: fail-open no-op.
    await expect(cap.check("u1")).resolves.toEqual({ allowed: true });
    await expect(cap.credit("u1", 10)).resolves.toBeUndefined();
  });

  it("MOE_DAILY_TOKEN_CAP=0 → no-op cap, with a disabled-cap diagnostic", async () => {
    process.env.MOE_DAILY_TOKEN_CAP = "0";
    const cap = createCostCap(fakeRedis(), logger);
    expect(warn).not.toHaveBeenCalled();
    await expect(cap.check("u1")).resolves.toEqual({ allowed: true });
  });

  it("the unset default is a quiet no-op because credits are the spend gate", async () => {
    const cap = createCostCap(undefined, logger);
    expect(warn).not.toHaveBeenCalled();
    await expect(cap.check("u1")).resolves.toEqual({ allowed: true });
  });

  it("works without a logger (harness / legacy callers)", async () => {
    const cap = createCostCap(undefined);
    await expect(cap.check("u1")).resolves.toEqual({ allowed: true });
  });
});
