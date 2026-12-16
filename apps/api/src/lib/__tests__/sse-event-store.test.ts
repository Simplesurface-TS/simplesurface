/**
 * sse-event-store.test.ts — Inc 8.7a + 8.7b-2.
 *
 * Pins the Redis-backed SSE event store:
 *   - gated: inert no-op when no Redis OR MOE_SSE_RESUME off;
 *   - append: fire-and-forget XADD(MAXLEN ~)+EXPIRE pipeline, swallows errors;
 *   - readBufferedWithCursor: frames with seq > cursor in order + the last
 *     PHYSICAL stream id (the tail seam); cursor null on disabled/error;
 *   - isTerminalFrame: parse-safe run-terminal detection;
 *   - tailFollow: XREAD BLOCK on a duplicated conn, frames→onFrame in order,
 *     onIdle on timeout, stop on terminal/abort/error/idle-backstop, always
 *     releases the dedicated connection.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REDIS_COMMAND_TIMEOUT_MS } from "../redis-timeouts.js";
import {
  createSseEventStore,
  isResumeEnabled,
  isTerminalFrame,
  streamKeyForTurn,
  type BufferedFrame,
} from "../sse-event-store.js";

const FLAG = "MOE_SSE_RESUME";
let prevFlag: string | undefined;

beforeEach(() => {
  prevFlag = process.env[FLAG];
});
afterEach(() => {
  if (prevFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = prevFlag;
  vi.restoreAllMocks();
});

interface FakeOps {
  calls: Array<[string, unknown[]]>;
}

function makeFakeRedis(
  opts: { xrange?: Array<[string, string[]]>; failExec?: boolean; failXrange?: boolean } = {}
) {
  const ops: FakeOps = { calls: [] };
  const chain = {
    xadd(...args: unknown[]) {
      ops.calls.push(["xadd", args]);
      return chain;
    },
    expire(...args: unknown[]) {
      ops.calls.push(["expire", args]);
      return chain;
    },
    exec() {
      ops.calls.push(["exec", []]);
      return opts.failExec ? Promise.reject(new Error("redis down")) : Promise.resolve([]);
    },
  };
  const redis = {
    multi: () => chain,
    xrange: (...args: unknown[]) => {
      ops.calls.push(["xrange", args]);
      return opts.failXrange
        ? Promise.reject(new Error("redis down"))
        : Promise.resolve(opts.xrange ?? []);
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { redis: redis as any, ops };
}

type XreadResult = Array<[string, Array<[string, string[]]>]> | null;

/**
 * A fake blocking sub-connection for tailFollow, faithful to how ioredis
 * behaves for a copy of the shared client (which runs with
 * `enableOfflineQueue:false`): commands REJECT until the connection is
 * ready. A copy made without `lazyConnect` starts "connecting" on its own
 * (and `connect()` then rejects as already connecting); a lazy copy waits in
 * "wait" until `connect()` is called, and becomes ready on a later tick.
 *
 * `script` is consumed one entry per xread: an XREAD result (frames or
 * null=timeout), or "block" to hang until `disconnect()` (the abort path).
 * When exhausted, xread keeps returning null (continuous idle), which the
 * idle backstop terminates.
 */
function makeFakeSub(
  script: Array<XreadResult | "block">,
  opts: { throwOnce?: boolean; failConnect?: boolean } = {}
) {
  const state = {
    status: "wait" as "wait" | "connecting" | "ready" | "end",
    xreadCalls: [] as unknown[][],
    connectCalls: 0,
    quitCalled: false,
    disconnectCalled: false,
    disconnected: false,
    threw: false,
  };
  let pendingReject: ((e: Error) => void) | null = null;
  let pendingConnectReject: ((e: Error) => void) | null = null;
  const becomeReady = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      pendingConnectReject = reject;
      setTimeout(() => {
        pendingConnectReject = null;
        if (state.status !== "connecting") return; // disconnected meanwhile
        if (opts.failConnect) {
          state.status = "end";
          reject(new Error("connect ECONNREFUSED"));
          return;
        }
        state.status = "ready";
        resolve();
      }, 0);
    });
  const sub = {
    on() {
      return sub;
    },
    async connect() {
      state.connectCalls += 1;
      if (state.status !== "wait") throw new Error("Redis is already connecting/connected");
      state.status = "connecting";
      await becomeReady();
    },
    async xread(...args: unknown[]) {
      state.xreadCalls.push(args);
      if (state.disconnected) throw new Error("Connection is closed.");
      if (state.status !== "ready") {
        throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
      }
      if (opts.throwOnce && !state.threw) {
        state.threw = true;
        throw new Error("redis blew up mid-tail");
      }
      const next = script.shift();
      if (next === "block") {
        return new Promise<XreadResult>((_resolve, reject) => {
          pendingReject = reject;
        });
      }
      return (next ?? null) as XreadResult;
    },
    disconnect() {
      state.disconnectCalled = true;
      state.disconnected = true;
      state.status = "end";
      if (pendingReject) {
        pendingReject(new Error("Connection is closed."));
        pendingReject = null;
      }
      if (pendingConnectReject) {
        pendingConnectReject(new Error("Connection is closed."));
        pendingConnectReject = null;
      }
    },
    async quit() {
      state.quitCalled = true;
      // Real ioredis rejects quit() on an already-disconnected client; mimic
      // that so the finally's disconnect-fallback is exercised on the abort path.
      if (state.disconnected || state.status !== "ready") {
        throw new Error("Connection is closed.");
      }
      state.disconnected = true;
      state.status = "end";
      return "OK";
    },
  };
  return { sub, state };
}

/**
 * Minimal redis whose `duplicate(override)` yields the fake blocking sub,
 * honouring `lazyConnect` the way ioredis does: without it the copy starts
 * connecting by itself (and is NOT ready on the same tick).
 */
function makeTailRedis(
  fake: ReturnType<typeof makeFakeSub>,
  overrides: Array<{ lazyConnect?: boolean; commandTimeout?: number }> = []
) {
  return {
    duplicate: (override?: { lazyConnect?: boolean; commandTimeout?: number }) => {
      if (override) overrides.push(override);
      if (!override?.lazyConnect) {
        fake.state.status = "connecting";
        void (async () => {
          await new Promise((r) => setTimeout(r, 0));
          if (fake.state.status === "connecting") fake.state.status = "ready";
        })();
      }
      return fake.sub;
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

/** A single-frame XREAD reply: [[streamKey, [[streamId, [field, value, ...]]]]]. */
const reply = (id: string, seq: number, type: string): XreadResult => [
  [
    streamKeyForTurn("run-1", "round-1"),
    [[id, ["seq", String(seq), "data", JSON.stringify({ type })]]],
  ],
];

describe("isResumeEnabled", () => {
  it("requires BOTH a redis client and the flag", () => {
    process.env[FLAG] = "1";
    expect(isResumeEnabled(makeFakeRedis().redis)).toBe(true);
    expect(isResumeEnabled(null)).toBe(false);
    expect(isResumeEnabled(undefined)).toBe(false);
    process.env[FLAG] = "0";
    expect(isResumeEnabled(makeFakeRedis().redis)).toBe(false);
    delete process.env[FLAG];
    expect(isResumeEnabled(makeFakeRedis().redis)).toBe(false);
  });
});

describe("isTerminalFrame", () => {
  it("is true for run-terminal event types only", () => {
    expect(isTerminalFrame('{"type":"run:completed"}')).toBe(true);
    expect(isTerminalFrame('{"type":"run:errored"}')).toBe(true);
    expect(isTerminalFrame('{"type":"missing_key"}')).toBe(true);
  });
  it("is false for non-terminal, malformed, or non-string type", () => {
    expect(isTerminalFrame('{"type":"text_delta"}')).toBe(false);
    expect(isTerminalFrame('{"type":"run:started"}')).toBe(false);
    expect(isTerminalFrame("not json")).toBe(false);
    expect(isTerminalFrame('{"type":42}')).toBe(false);
    expect(isTerminalFrame("{}")).toBe(false);
  });
});

describe("createSseEventStore — disabled (no redis / flag off)", () => {
  it("is inert: append no-ops, readBufferedWithCursor returns empty+null cursor", async () => {
    delete process.env[FLAG];
    const { redis, ops } = makeFakeRedis();
    const store = createSseEventStore(redis, {}); // flag off → disabled
    expect(store.enabled).toBe(false);
    store.append("run-1", "round-1", 1, "{}");
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [],
      cursor: null,
    });
    expect(ops.calls).toHaveLength(0); // never touched redis
  });

  it("is inert when redis is null even with the flag on", async () => {
    process.env[FLAG] = "1";
    const store = createSseEventStore(null, {});
    expect(store.enabled).toBe(false);
    store.append("run-1", "round-1", 1, "{}");
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [],
      cursor: null,
    });
  });

  it("tailFollow is an inert no-op when disabled (never duplicates a connection)", async () => {
    delete process.env[FLAG];
    let duplicated = false;
    const redis = {
      duplicate: () => {
        duplicated = true;
        return {};
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const store = createSseEventStore(redis, {});
    const frames: BufferedFrame[] = [];
    await store.tailFollow("run-1", "round-1", "0", { onFrame: (f) => void frames.push(f) });
    expect(duplicated).toBe(false);
    expect(frames).toEqual([]);
  });
});

describe("createSseEventStore — enabled", () => {
  beforeEach(() => {
    process.env[FLAG] = "1";
  });

  it("append issues an XADD(MAXLEN ~)+EXPIRE pipeline for the run's stream", () => {
    const { redis, ops } = makeFakeRedis();
    const store = createSseEventStore(redis, { maxLen: 5000, ttlSeconds: 1800 });
    store.append("run-1", "round-1", 7, '{"type":"text_delta"}');
    const xadd = ops.calls.find((c) => c[0] === "xadd");
    const expire = ops.calls.find((c) => c[0] === "expire");
    expect(xadd?.[1]).toEqual([
      streamKeyForTurn("run-1", "round-1"),
      "MAXLEN",
      "~",
      5000,
      "*",
      "seq",
      "7",
      "data",
      '{"type":"text_delta"}',
    ]);
    expect(expire?.[1]).toEqual([streamKeyForTurn("run-1", "round-1"), 1800]);
    expect(ops.calls.some((c) => c[0] === "exec")).toBe(true);
  });

  it("append swallows a rejected exec (fail-soft, never throws)", async () => {
    const { redis } = makeFakeRedis({ failExec: true });
    const store = createSseEventStore(redis, {});
    expect(() => store.append("run-1", "round-1", 1, "{}")).not.toThrow();
    await Promise.resolve(); // let the rejected promise settle (caught internally)
  });

  it("readBufferedWithCursor returns frames seq>cursor + the LAST physical stream id", async () => {
    const { redis } = makeFakeRedis({
      xrange: [
        ["1-0", ["seq", "1", "data", '{"type":"run:started"}']],
        ["2-0", ["seq", "2", "data", '{"type":"text_delta","content":"a"}']],
        ["3-0", ["seq", "3", "data", '{"type":"text_delta","content":"b"}']],
      ],
    });
    const store = createSseEventStore(redis, {});
    const res = await store.readBufferedWithCursor("run-1", "round-1", 1); // cursor at 1 → expect 2,3
    expect(res.frames).toEqual([
      { seq: 2, dataJson: '{"type":"text_delta","content":"a"}' },
      { seq: 3, dataJson: '{"type":"text_delta","content":"b"}' },
    ]);
    // cursor is the last PHYSICAL entry id (3-0) even though 1 was filtered out.
    expect(res.cursor).toBe("3-0");
  });

  it("readBufferedWithCursor from cursor 0 returns everything", async () => {
    const { redis } = makeFakeRedis({
      xrange: [["1-0", ["seq", "1", "data", "{}"]]],
    });
    const store = createSseEventStore(redis, {});
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [{ seq: 1, dataJson: "{}" }],
      cursor: "1-0",
    });
  });

  it("readBufferedWithCursor on an empty stream yields cursor '0' (tail from start)", async () => {
    const { redis } = makeFakeRedis({ xrange: [] });
    const store = createSseEventStore(redis, {});
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [],
      cursor: "0",
    });
  });

  it("readBufferedWithCursor is fail-soft: cursor null (no tail) when xrange rejects", async () => {
    const { redis } = makeFakeRedis({ failXrange: true });
    const store = createSseEventStore(redis, {});
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [],
      cursor: null,
    });
  });

  it("readBufferedWithCursor skips malformed entries but keeps the last physical cursor", async () => {
    const { redis } = makeFakeRedis({
      xrange: [
        ["1-0", ["seq", "x", "data", "{}"]], // non-numeric seq → skip
        ["2-0", ["seq", "5", "other", "nope"]], // missing data → skip
        ["3-0", ["seq", "6", "data", '{"ok":true}']], // good
      ],
    });
    const store = createSseEventStore(redis, {});
    expect(await store.readBufferedWithCursor("run-1", "round-1", 0)).toEqual({
      frames: [{ seq: 6, dataJson: '{"ok":true}' }],
      cursor: "3-0",
    });
  });

  it("tailFollow delivers frames in order then stops at the terminal frame", async () => {
    const fake = makeFakeSub([reply("10-0", 10, "text_delta"), reply("11-0", 11, "run:completed")]);
    const { state } = fake;
    const store = createSseEventStore(makeTailRedis(fake), {});
    const seen: BufferedFrame[] = [];
    await store.tailFollow("run-1", "round-1", "9-0", {
      onFrame: (f) => void seen.push(f),
      blockMs: 5,
    });
    expect(seen.map((f) => f.seq)).toEqual([10, 11]);
    // first XREAD started from the handed-in cursor; second from the advanced id
    expect(state.xreadCalls[0]).toContain("9-0");
    expect(state.xreadCalls[1]).toContain("10-0");
    expect(state.quitCalled).toBe(true); // dedicated connection released
  });

  it("tailFollow's own connection outlasts its BLOCK window (the shared client's command timeout is shorter)", async () => {
    const fake = makeFakeSub([reply("11-0", 11, "run:completed")]);
    const overrides: Array<{ lazyConnect?: boolean; commandTimeout?: number }> = [];
    const store = createSseEventStore(makeTailRedis(fake, overrides), {});
    await store.tailFollow("run-1", "round-1", "9-0", { onFrame: () => {}, blockMs: 15_000 });
    expect(overrides).toHaveLength(1);
    expect(overrides[0]!.lazyConnect).toBe(true);
    expect(overrides[0]!.commandTimeout).toBeGreaterThan(15_000);
    expect(overrides[0]!.commandTimeout).toBeGreaterThan(REDIS_COMMAND_TIMEOUT_MS);
  });

  it("tailFollow calls onIdle on a BLOCK timeout, then resumes on the next frame", async () => {
    const fake = makeFakeSub([null, reply("5-0", 5, "run:completed")]);
    const store = createSseEventStore(makeTailRedis(fake), {});
    const seen: BufferedFrame[] = [];
    let idle = 0;
    await store.tailFollow("run-1", "round-1", "0", {
      onFrame: (f) => void seen.push(f),
      onIdle: () => void (idle += 1),
      blockMs: 5,
    });
    expect(idle).toBe(1);
    expect(seen.map((f) => f.seq)).toEqual([5]);
  });

  it("tailFollow stops + disconnects the dedicated conn when the signal aborts mid-block", async () => {
    const fake = makeFakeSub(["block"]);
    const { state } = fake;
    const warn = vi.fn();
    const store = createSseEventStore(makeTailRedis(fake), { logger: { warn } });
    const ac = new AbortController();
    const seen: BufferedFrame[] = [];
    const p = store.tailFollow("run-1", "round-1", "0", {
      signal: ac.signal,
      onFrame: (f) => void seen.push(f),
      blockMs: 1000,
    });
    // let the connection come up and the first xread park (pending reject)
    await vi.waitFor(() => expect(state.xreadCalls).toHaveLength(1));
    ac.abort();
    await p; // resolves cleanly (no throw)
    expect(state.disconnectCalled).toBe(true);
    expect(seen).toEqual([]);
    expect(warn).not.toHaveBeenCalled(); // an abort is expected, not a degraded tail
  });

  it("tailFollow returns immediately if the signal is already aborted (no duplicate)", async () => {
    let duplicated = false;
    const redis = {
      duplicate: () => {
        duplicated = true;
        return {};
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    const store = createSseEventStore(redis, {});
    const ac = new AbortController();
    ac.abort();
    await store.tailFollow("run-1", "round-1", "0", { signal: ac.signal, onFrame: () => {} });
    expect(duplicated).toBe(false);
  });

  it("tailFollow is fail-soft: stops (no throw) on an unexpected XREAD error", async () => {
    const fake = makeFakeSub([], { throwOnce: true });
    const { state } = fake;
    const store = createSseEventStore(makeTailRedis(fake), {});
    const seen: BufferedFrame[] = [];
    await expect(
      store.tailFollow("run-1", "round-1", "0", { onFrame: (f) => void seen.push(f), blockMs: 5 })
    ).resolves.toBeUndefined();
    expect(seen).toEqual([]);
    expect(state.quitCalled).toBe(true); // still releases the connection
  });

  it("tailFollow gives up after the continuous-idle backstop (crashed producer)", async () => {
    const fake = makeFakeSub([]); // exhausted → infinite nulls
    const { state } = fake;
    const store = createSseEventStore(makeTailRedis(fake), {});
    let idle = 0;
    await store.tailFollow("run-1", "round-1", "0", {
      onFrame: () => {},
      onIdle: () => void (idle += 1),
      blockMs: 10,
      maxIdleMs: 30,
    });
    // idleMs ticks 10,20,30 → breaks on the 3rd read BEFORE onIdle, so 2 idles.
    expect(idle).toBe(2);
    expect(state.xreadCalls).toHaveLength(3);
    expect(state.quitCalled).toBe(true);
  });

  it("tailFollow connects the dedicated conn before its first XREAD (offline queue is off)", async () => {
    const fake = makeFakeSub([reply("2-0", 2, "run:completed")]);
    const warn = vi.fn();
    const store = createSseEventStore(makeTailRedis(fake), { logger: { warn } });
    const seen: BufferedFrame[] = [];
    await store.tailFollow("run-1", "round-1", "1-0", {
      onFrame: (f) => void seen.push(f),
      blockMs: 5,
    });
    expect(fake.state.connectCalls).toBe(1);
    expect(seen.map((f) => f.seq)).toEqual([2]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("tailFollow is fail-soft when the dedicated conn can't connect: warns, no XREAD, released", async () => {
    const fake = makeFakeSub([], { failConnect: true });
    const warn = vi.fn();
    const store = createSseEventStore(makeTailRedis(fake), { logger: { warn } });
    await expect(
      store.tailFollow("run-1", "round-1", "0", { onFrame: () => {}, blockMs: 5 })
    ).resolves.toBeUndefined();
    expect(fake.state.xreadCalls).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "run-1" }),
      "sse-event-store: tailFollow connect failed (resume degraded)"
    );
    expect(fake.state.disconnectCalled).toBe(true); // quit rejected → disconnect fallback
  });

  it("tailFollow aborted while still connecting ends quietly (no warning, no XREAD)", async () => {
    const fake = makeFakeSub([]);
    const warn = vi.fn();
    const store = createSseEventStore(makeTailRedis(fake), { logger: { warn } });
    const ac = new AbortController();
    const p = store.tailFollow("run-1", "round-1", "0", { signal: ac.signal, onFrame: () => {} });
    ac.abort();
    await p;
    expect(fake.state.xreadCalls).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    expect(fake.state.disconnectCalled).toBe(true);
  });
});

/**
 * A fake Redis that keeps every stream by its key (XADD appends, XRANGE reads one key), so the
 * test sees what the real store would hold across two turns of one chat.
 */
function makeKeyedRedis() {
  const streams = new Map<string, Array<[string, string[]]>>();
  let n = 0;
  const chain = {
    xadd(key: string, ...rest: unknown[]) {
      // [MAXLEN, ~, maxLen, *, ...fields]
      const fields = rest.slice(4).map(String);
      const list = streams.get(key) ?? [];
      list.push([`${++n}-0`, fields]);
      streams.set(key, list);
      return chain;
    },
    expire() {
      return chain;
    },
    exec: () => Promise.resolve([]),
  };
  const redis = {
    multi: () => chain,
    xrange: (key: string) => Promise.resolve(streams.get(key) ?? []),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { redis: redis as any, streams };
}

describe("one stream per turn (defect B, 4 Nov 2026)", () => {
  beforeEach(() => {
    process.env[FLAG] = "1";
  });

  const frame = (type: string, roundId: string, content?: string) =>
    JSON.stringify({ type, roundId, ...(content ? { content } : {}) });

  /** Turn 1 emits frames 1..40 ("ANSWER ONE", run:completed); turn 2 then emits 1..5 (each turn's writer starts at 1). */
  function twoTurns() {
    const { redis, streams } = makeKeyedRedis();
    const store = createSseEventStore(redis, {});
    store.append("run-1", "r1", 1, frame("run:started", "r1"));
    for (let seq = 2; seq < 40; seq++)
      store.append("run-1", "r1", seq, frame("text_delta", "r1", "ANSWER ONE"));
    store.append("run-1", "r1", 40, frame("run:completed", "r1"));
    store.append("run-1", "r2", 1, frame("run:started", "r2"));
    for (let seq = 2; seq <= 5; seq++)
      store.append("run-1", "r2", seq, frame("text_delta", "r2", `two-${seq}`));
    return { store, streams };
  }

  it("a resume after turn 2's frame 3 returns only turn 2's frames 4 and 5", async () => {
    const { store } = twoTurns();
    const { frames, cursor } = await store.readBufferedWithCursor("run-1", "r2", 3);
    expect(frames.map((f) => f.seq)).toEqual([4, 5]);
    expect(frames.every((f) => JSON.parse(f.dataJson).roundId === "r2")).toBe(true);
    expect(frames.some((f) => f.dataJson.includes("ANSWER ONE"))).toBe(false);
    // The tail continues from turn 2's own last entry, not from turn 1's stream.
    expect(cursor).not.toBeNull();
  });

  it("keeps each turn in its own key, so an older turn's frames are never read for a newer one", async () => {
    const { store, streams } = twoTurns();
    expect([...streams.keys()].sort()).toEqual([
      streamKeyForTurn("run-1", "r1"),
      streamKeyForTurn("run-1", "r2"),
    ]);
    const turnOne = await store.readBufferedWithCursor("run-1", "r1", 38);
    expect(turnOne.frames.map((f) => f.seq)).toEqual([39, 40]);
  });

  it("a normal resume within one turn still replays everything after the cursor", async () => {
    const { store } = twoTurns();
    const { frames } = await store.readBufferedWithCursor("run-1", "r2", 0);
    expect(frames.map((f) => f.seq)).toEqual([1, 2, 3, 4, 5]);
  });
});
