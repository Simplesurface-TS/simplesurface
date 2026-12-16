/**
 * sse-event-store.redis.test.ts — tailFollow against a REAL Redis.
 *
 * The unit suite (sse-event-store.test.ts) fakes the blocking connection;
 * a fake once hid that every /resume tail failed: `redis.duplicate()`
 * inherits the shared client's `enableOfflineQueue:false`, and the first
 * XREAD BLOCK went out before the copy had connected, so ioredis rejected
 * it and the reader saw a silent "caught up" EOF. This suite builds the
 * client exactly as server.ts does and proves a live tail streams through
 * to the terminal frame.
 *
 * Needs a reachable Redis (default redis://localhost:6379/15, override with
 * SSE_TAIL_TEST_REDIS_URL). Skips cleanly when none answers (CI). Uses
 * unique per-test keys in a scratch logical DB and deletes only those keys.
 */

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSseEventStore, streamKeyForTurn, type BufferedFrame } from "../sse-event-store.js";

const REDIS_URL = process.env.SSE_TAIL_TEST_REDIS_URL ?? "redis://localhost:6379/15";
const FLAG = "MOE_SSE_RESUME";
const ROUND = "round-1";

async function redisReachable(): Promise<boolean> {
  const probe = new Redis(REDIS_URL, {
    lazyConnect: true,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
    connectTimeout: 1_000,
  });
  probe.on("error", () => {});
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const reachable = await redisReachable();

describe.skipIf(!reachable)("tailFollow on a real Redis (server.ts client options)", () => {
  let client: Redis;
  const keys: string[] = [];
  let prevFlag: string | undefined;

  beforeAll(async () => {
    // Exactly the shared client's options from server.ts.
    client = new Redis(REDIS_URL, {
      maxRetriesPerRequest: 3,
      enableOfflineQueue: false,
      lazyConnect: false,
      connectTimeout: 10_000,
      reconnectOnError(err) {
        return err.message.includes("READONLY");
      },
    });
    client.on("error", () => {});
    if (client.status !== "ready") await once(client, "ready");
  });

  afterAll(async () => {
    if (keys.length > 0) await client.del(...keys);
    await client.quit();
  });

  beforeEach(() => {
    prevFlag = process.env[FLAG];
    process.env[FLAG] = "1";
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = prevFlag;
  });

  function newRun(): string {
    const runId = `sse-tail-test-${randomUUID()}`;
    keys.push(streamKeyForTurn(runId, ROUND));
    return runId;
  }

  async function xadd(runId: string, seq: number, type: string): Promise<void> {
    await client.xadd(
      streamKeyForTurn(runId, ROUND),
      "*",
      "seq",
      String(seq),
      "data",
      JSON.stringify({ type })
    );
  }

  it("streams a frame appended after the tail starts, then the run:completed frame, with no warning", async () => {
    const warn = vi.fn();
    const store = createSseEventStore(client, { logger: { warn } });
    const runId = newRun();
    await xadd(runId, 1, "run:started");

    const { frames, cursor } = await store.readBufferedWithCursor(runId, ROUND, 0);
    expect(frames.map((f) => f.seq)).toEqual([1]);
    expect(cursor).not.toBeNull();

    const seen: BufferedFrame[] = [];
    const tail = store.tailFollow(runId, ROUND, cursor as string, {
      onFrame: (f) => void seen.push(f),
      blockMs: 2_000,
    });

    // Let the tail's XREAD BLOCK go out and park before the producer writes.
    await new Promise((r) => setTimeout(r, 250));
    await xadd(runId, 2, "text_delta");
    await new Promise((r) => setTimeout(r, 100));
    await xadd(runId, 3, "run:completed");

    await tail;
    expect(seen.map((f) => f.seq)).toEqual([2, 3]);
    expect(JSON.parse(seen[1]!.dataJson)).toEqual({ type: "run:completed" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("an abort while the tail is blocked ends it promptly and quietly", async () => {
    const warn = vi.fn();
    const store = createSseEventStore(client, { logger: { warn } });
    const runId = newRun();
    await xadd(runId, 1, "run:started");
    const { cursor } = await store.readBufferedWithCursor(runId, ROUND, 0);

    const ac = new AbortController();
    // BLOCK outlasts the test's own timeout (10 s): a tail that waited it out instead of ending on the abort fails the
    // test by timing out, with no wall-clock bound to flake on a busy machine.
    const tail = store.tailFollow(runId, ROUND, cursor as string, {
      signal: ac.signal,
      onFrame: () => {},
      blockMs: 60_000,
    });
    await new Promise((r) => setTimeout(r, 250));
    ac.abort();
    await tail;
    expect(warn).not.toHaveBeenCalled();
  });

  it("an abort before the dedicated connection is up ends quietly", async () => {
    const warn = vi.fn();
    const store = createSseEventStore(client, { logger: { warn } });
    const runId = newRun();
    const ac = new AbortController();
    const tail = store.tailFollow(runId, ROUND, "0", {
      signal: ac.signal,
      onFrame: () => {},
      blockMs: 5_000,
    });
    ac.abort(); // same tick: the copy is still connecting
    await tail;
    expect(warn).not.toHaveBeenCalled();
  });
});
