/**
 * The content subscriber against a REAL Redis, with the shared client built exactly as server.ts builds it.
 *
 * The unit suite (cache.test.ts) fakes the duplicate connection; a fake once hid that the subscriber never subscribed:
 * `redis.duplicate()` inherits `enableOfflineQueue:false`, the SUBSCRIBE went out before the copy had connected, ioredis
 * rejected it, and every instance fell back to the 10 s poll. This suite proves a PUBLISH on `moe:content` reloads the
 * instance within about a second, with no poll.
 *
 * Needs a reachable Redis (default redis://localhost:6379/15, override with CONTENT_TEST_REDIS_URL). Skips cleanly when
 * none answers (CI). Publishes only on the content channel.
 */

import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Database } from "../../db/index.js";
import { CONTENT_CHANNEL, bootContent, stopContent } from "../cache.js";
import { EMPTY_SNAPSHOT, currentSnapshot, setSnapshot } from "../store.js";

const REDIS_URL = process.env.CONTENT_TEST_REDIS_URL ?? "redis://localhost:6379/15";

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

type Row = { version: number; overrides: Record<string, { v: unknown; base: string | null }> };

/** A drizzle-shaped fake DB whose every read returns the newest row, counting the reads. */
function fakeDb(state: { row: Row }) {
  const reads = { n: 0 };
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          reads.n++;
          const seen = state.row;
          return (res: (v: unknown) => unknown) =>
            Promise.resolve([{ ...seen, v: seen.version }]).then(res);
        }
        return chain();
      },
      apply: () => chain(),
    });
  return { db: chain() as unknown as Database, reads };
}

const row = (version: number): Row => ({
  version,
  overrides: { "prompt:agent.MOE_ROLE": { v: `role v${version}`, base: null } },
});

describe.skipIf(!reachable)(
  "the content subscriber on a real Redis (server.ts client options)",
  () => {
    let client: Redis;
    let publisher: Redis;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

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
      await new Promise<void>((r) => client.once("ready", () => r()));
      publisher = new Redis(REDIS_URL);
      publisher.on("error", () => {});
    });

    afterEach(async () => {
      await stopContent();
      setSnapshot(EMPTY_SNAPSHOT);
      vi.clearAllMocks();
    });

    afterAll(() => {
      client.disconnect();
      publisher.disconnect();
    });

    it("subscribes (no fallback to the poll) and reloads on a PUBLISH within a second", async () => {
      const state = { row: row(1) };
      const { db, reads } = fakeDb(state);
      await bootContent(db, client, log);
      expect(log.error).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith({ channel: CONTENT_CHANNEL }, "moe_content.subscribed");
      expect(currentSnapshot().version).toBe(1);

      // The subscriber is really on the channel: Redis counts it.
      const [, subscribers] = (await publisher.pubsub("NUMSUB", CONTENT_CHANNEL)) as [
        string,
        number,
      ];
      expect(Number(subscribers)).toBeGreaterThanOrEqual(1);

      const before = reads.n;
      state.row = row(2);
      await publisher.publish(CONTENT_CHANNEL, "2");
      const deadline = Date.now() + 1_000;
      while (currentSnapshot().version < 2 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 10));
      expect(currentSnapshot().version).toBe(2);
      expect(currentSnapshot().values.get("prompt:agent.MOE_ROLE")).toBe("role v2");
      expect(reads.n).toBeGreaterThan(before);
    });
  }
);
