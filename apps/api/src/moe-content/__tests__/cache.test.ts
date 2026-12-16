// The instance cache: boot, the publish subscriber (reload on a newer version and on every reconnect), the poll
// without Redis, the kill switch. No DB, no Redis: both are fakes.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import type { Database } from "../../db/index.js";
import {
  CONTENT_CHANNEL,
  POLL_BESIDE_SUBSCRIBER_MS,
  RELOAD_TIMEOUT_MS,
  announceVersion,
  bootContent,
  onContentMessage,
  stopContent,
} from "../cache.js";
import { EMPTY_SNAPSHOT, content, currentSnapshot, setSnapshot } from "../store.js";

type Row = { version: number; overrides: Record<string, { v: unknown; base: string | null }> };

/** A drizzle-shaped fake whose every select resolves to the newest row (or its max for the poll). */
function fakeDb(state: { row: Row | null; fail?: boolean; hold?: Promise<void> }) {
  const reads = { n: 0 };
  const chain = (): unknown =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (prop === "then") {
          reads.n++;
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
            // The read sees the row as it is when the query starts, then lands when `hold` lets it.
            const seen = state.row;
            const fail = state.fail;
            return (state.hold ?? Promise.resolve())
              .then(() =>
                fail
                  ? Promise.reject(new Error("db down"))
                  : seen
                    ? [{ ...seen, v: seen.version }]
                    : []
              )
              .then(res, rej);
          };
        }
        return chain();
      },
      apply: () => chain(),
    });
  return { db: chain() as unknown as Database, reads };
}

/**
 * ioredis's contract, as the shared client's duplicate has it (enableOfflineQueue:false): a command sent before the
 * connection is up is rejected outright. So SUBSCRIBE works only after connect().
 */
class FakeSub extends EventEmitter {
  subscribed: string[] = [];
  disconnected = false;
  connected = false;
  options: unknown;
  async connect() {
    this.connected = true;
  }
  async subscribe(ch: string) {
    if (!this.connected)
      throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
    this.subscribed.push(ch);
    return 1;
  }
  disconnect() {
    this.disconnected = true;
  }
}

function fakeRedis() {
  const sub = new FakeSub();
  const published: [string, string][] = [];
  const redis = {
    duplicate: (options: unknown) => {
      sub.options = options;
      return sub;
    },
    publish: async (ch: string, msg: string) => {
      published.push([ch, msg]);
      return 1;
    },
  } as unknown as Redis;
  return { redis, sub, published };
}

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const row = (version: number, v: string): Row => ({
  version,
  overrides: { "prompt:agent.MOE_ROLE": { v, base: null } },
});

afterEach(async () => {
  await stopContent();
  setSnapshot(EMPTY_SNAPSHOT);
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("boot", () => {
  it("loads the newest version, then subscribes", async () => {
    const state = { row: row(2, "v2") };
    const { db } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    expect(currentSnapshot().version).toBe(2);
    expect(currentSnapshot().values.get("prompt:agent.MOE_ROLE")).toBe("v2");
    expect(sub.subscribed).toEqual([CONTENT_CHANNEL]);
  });

  it("serves the defaults when the first read fails, and retries", async () => {
    vi.useFakeTimers();
    const state = { row: row(1, "v1"), fail: true };
    const { db } = fakeDb(state);
    await bootContent(db, null, log);
    expect(currentSnapshot().version).toBe(0);
    expect(log.error).toHaveBeenCalledWith(expect.anything(), "moe_content.boot_failed");
    state.fail = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(currentSnapshot().version).toBe(1);
  });

  it("does nothing with MOE_CONTENT_STORE=0: no read, no subscriber", async () => {
    vi.stubEnv("MOE_CONTENT_STORE", "0");
    const { db, reads } = fakeDb({ row: row(3, "v3") });
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    expect(reads.n).toBe(0);
    expect(sub.subscribed).toEqual([]);
    expect(currentSnapshot().version).toBe(0);
  });
});

describe("pub/sub reload", () => {
  it("connects the lazy duplicate before subscribing, and logs loudly if it cannot", async () => {
    const { db } = fakeDb({ row: row(1, "v1") });
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    expect(sub.options).toEqual({ lazyConnect: true });
    expect(sub.connected).toBe(true);
    expect(log.error).not.toHaveBeenCalled();

    await stopContent();
    const broken = fakeRedis();
    broken.sub.connect = async () => {
      throw new Error("connection refused");
    };
    await bootContent(db, broken.redis, log);
    expect(log.error).toHaveBeenCalledWith(
      expect.anything(),
      "moe_content.subscribe_failed_polling"
    );
    expect(broken.sub.disconnected).toBe(true);
  });

  it("a publish message that lands during a reload is not lost", async () => {
    let release!: () => void;
    const state: { row: Row; hold?: Promise<void> } = { row: row(1, "v1") };
    const { db } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    // A reconnect starts a read that sees v1; v2 commits and its message lands while that read is in flight.
    state.hold = new Promise<void>((r) => (release = r));
    sub.emit("ready");
    state.row = row(2, "v2");
    sub.emit("message", CONTENT_CHANNEL, "2");
    state.hold = undefined;
    release();
    await content.ready();
    expect(currentSnapshot().version).toBe(2);
    expect(currentSnapshot().values.get("prompt:agent.MOE_ROLE")).toBe("v2");
  });

  // Review of PR #915, finding 3: a reload read that hung stayed "in flight" for good, so every later message joined
  // it and the instance never moved past the version it had.
  it("gives up on a reload read that hangs, so the next message reads again", async () => {
    vi.useFakeTimers();
    const state: { row: Row; hold?: Promise<void> } = { row: row(1, "v1") };
    const { db } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    state.hold = new Promise<void>(() => {}); // this read never answers
    state.row = row(2, "v2");
    sub.emit("message", CONTENT_CHANNEL, "2");
    await vi.advanceTimersByTimeAsync(RELOAD_TIMEOUT_MS);
    expect(log.error).toHaveBeenCalledWith(expect.anything(), "moe_content.reload_failed");

    state.hold = undefined;
    state.row = row(3, "v3");
    sub.emit("message", CONTENT_CHANNEL, "3");
    await vi.advanceTimersByTimeAsync(10);
    expect(currentSnapshot().version).toBe(3);
  });

  it("reloads on a message naming a newer version, and ignores an older one", async () => {
    const state = { row: row(1, "v1") as Row };
    const { db, reads } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    const before = reads.n;

    sub.emit("message", CONTENT_CHANNEL, "1");
    await content.ready();
    expect(reads.n).toBe(before); // not newer: no read

    state.row = row(2, "v2");
    sub.emit("message", CONTENT_CHANNEL, "2");
    await content.ready();
    expect(currentSnapshot().version).toBe(2);
    expect(currentSnapshot().values.get("prompt:agent.MOE_ROLE")).toBe("v2");

    sub.emit("message", "other-channel", "9");
    await onContentMessage("not a number");
    expect(currentSnapshot().version).toBe(2);
  });

  it("reloads on every reconnect, since messages may have been missed", async () => {
    const state = { row: row(1, "v1") as Row };
    const { db } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    state.row = row(4, "v4"); // published while the subscriber was down
    sub.emit("ready");
    await content.ready();
    expect(currentSnapshot().version).toBe(4);
  });

  it("announce publishes the version and reloads here", async () => {
    const state = { row: row(1, "v1") as Row };
    const { db } = fakeDb(state);
    const { redis, published } = fakeRedis();
    await bootContent(db, redis, log);
    state.row = row(2, "v2");
    await announceVersion(db, redis, 2);
    expect(published).toEqual([[CONTENT_CHANNEL, "2"]]);
    expect(currentSnapshot().version).toBe(2);
  });

  // Review of PR #915, finding 4: a lost publish message left an instance on the old version until it restarted.
  it("polls max(version) every 30 s beside the subscriber, so a lost message is caught", async () => {
    vi.useFakeTimers();
    const state = { row: row(1, "v1") as Row };
    const { db } = fakeDb(state);
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    expect(sub.subscribed).toEqual([CONTENT_CHANNEL]);
    state.row = row(2, "v2"); // published, but its message never arrives
    await vi.advanceTimersByTimeAsync(POLL_BESIDE_SUBSCRIBER_MS);
    await vi.advanceTimersByTimeAsync(10);
    expect(currentSnapshot().version).toBe(2);
  });

  it("stop disconnects the subscriber", async () => {
    const { db } = fakeDb({ row: row(1, "v1") });
    const { redis, sub } = fakeRedis();
    await bootContent(db, redis, log);
    await stopContent();
    expect(sub.disconnected).toBe(true);
  });
});

describe("without Redis", () => {
  it("polls max(version) every 10 s and reloads when it moved", async () => {
    vi.useFakeTimers();
    const state = { row: row(1, "v1") as Row };
    const { db } = fakeDb(state);
    await bootContent(db, null, log);
    expect(currentSnapshot().version).toBe(1);
    state.row = row(3, "v3");
    await vi.advanceTimersByTimeAsync(10_000);
    await content.ready();
    expect(currentSnapshot().version).toBe(3);
  });
});
