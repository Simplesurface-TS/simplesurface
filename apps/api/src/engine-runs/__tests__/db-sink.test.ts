// DbSink's own logic (order, seq assignment, heartbeat/stop polling, cannot-record) is pure
// enough to test against a hand-rolled fake of the tiny slice of the Drizzle query builder it
// actually calls (insert().values(), update().set().where(), select().from().where().limit()) --
// no real Postgres needed to prove this class's bookkeeping is correct. The DB-backed suite in
// engine-runs-db.test.ts (CI Postgres only) additionally proves the real schema/queries work.
import { describe, expect, it } from "vitest";
import type { Database } from "../../db/index.js";
import { CANNOT_RECORD_TIMEOUT_MS, DbSink } from "../db-sink.js";
import type { EventEntry } from "../../probe0/outputs.js";
import type { CallLogEntry } from "../../probe0/types.js";

type Row = Record<string, unknown>;

function fakeCallLogEntry(overrides: Partial<CallLogEntry> = {}): CallLogEntry {
  return {
    callId: "t:search:1",
    seq: 1,
    mode: "dry",
    stage: "lap1",
    kind: "exa_search",
    host: "example.com",
    startedAt: new Date().toISOString(),
    ms: 12,
    usd: 0.01,
    usdSource: "exa_costDollars",
    attempts: 1,
    reservedUsd: 0.01,
    ...overrides,
  };
}

function fakeEvent(overrides: Partial<EventEntry> = {}): EventEntry {
  return { ms: 0, at: new Date().toISOString(), kind: "go", ...overrides };
}

/** A fake DB exposing only the chain shapes db-sink.ts actually calls. `failInsert`/`failUpdate`
 *  let a test simulate a DB that has gone away without needing a real outage. */
function makeFakeDb(
  opts: {
    failInsert?: boolean;
    failUpdate?: boolean;
    selectResult?: Row[];
  } = {}
) {
  const insertBatches: Row[][] = [];
  const updates: Row[] = [];
  const db = {
    insert: (_table: unknown) => ({
      values: async (rows: Row[]) => {
        insertBatches.push(rows);
        if (opts.failInsert) throw new Error("simulated insert failure");
      },
    }),
    update: (_table: unknown) => ({
      set: (values: Row) => ({
        where: async (_cond: unknown) => {
          updates.push(values);
          if (opts.failUpdate) throw new Error("simulated update failure");
        },
      }),
    }),
    select: (_cols: unknown) => ({
      from: (_table: unknown) => ({
        where: (_cond: unknown) => ({
          limit: async (_n: number) => opts.selectResult ?? [],
        }),
      }),
    }),
  };
  return { db: db as unknown as Database, insertBatches, updates };
}

function makeClock(startMs = 1_000_000) {
  let t = startMs;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("DbSink — order and seq", () => {
  it("assigns seq at enqueue time, in call order, regardless of event()/call() interleaving", async () => {
    const { db, insertBatches } = makeFakeDb();
    const sink = new DbSink(db, "run-1");

    sink.event(fakeEvent({ kind: "go" }));
    sink.call(fakeCallLogEntry({ callId: "a" }));
    sink.event(fakeEvent({ kind: "search_done" }));
    sink.call(fakeCallLogEntry({ callId: "b" }));

    await sink.flushOnce();

    expect(insertBatches).toHaveLength(1);
    const rows = insertBatches[0];
    expect(rows.map((r) => r.seq)).toEqual([0, 1, 2, 3]);
    expect(rows.map((r) => r.kind)).toEqual(["event", "call", "event", "call"]);
    expect((rows[0].detail as Record<string, unknown>).kind).toBe("go");
    expect((rows[3].detail as Record<string, unknown>).callId).toBe("b");
  });

  it("continues the seq sequence across multiple flushes", async () => {
    const { db, insertBatches } = makeFakeDb();
    const sink = new DbSink(db, "run-1");

    sink.event(fakeEvent());
    await sink.flushOnce();
    sink.event(fakeEvent());
    sink.event(fakeEvent());
    await sink.flushOnce();

    expect(insertBatches[0].map((r) => r.seq)).toEqual([0]);
    expect(insertBatches[1].map((r) => r.seq)).toEqual([1, 2]);
  });

  it("a no-op flush with an empty queue never calls insert", async () => {
    const { db, insertBatches } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    await sink.flushOnce();
    expect(insertBatches).toHaveLength(0);
  });

  it("preserves order across a failed-then-retried flush, even with new items enqueued in between", async () => {
    let fail = true;
    const insertBatches: Row[][] = [];
    const db = {
      insert: (_t: unknown) => ({
        values: async (rows: Row[]) => {
          insertBatches.push(rows);
          if (fail) throw new Error("simulated insert failure");
        },
      }),
      update: (_t: unknown) => ({ set: (_v: Row) => ({ where: async () => {} }) }),
      select: (_c: unknown) => ({
        from: (_t: unknown) => ({ where: (_c2: unknown) => ({ limit: async () => [] }) }),
      }),
    } as unknown as Database;
    const sink = new DbSink(db, "run-1");

    sink.call(fakeCallLogEntry({ callId: "first" })); // seq 0
    await sink.flushOnce(); // fails, requeued
    sink.call(fakeCallLogEntry({ callId: "second" })); // seq 1, enqueued after the failure
    expect(sink.queueLength).toBe(2);

    fail = false;
    await sink.flushOnce(); // succeeds now, in one batch
    expect(insertBatches).toHaveLength(2); // the failed attempt + the successful retry
    const finalBatch = insertBatches[1];
    expect(finalBatch.map((r) => r.seq)).toEqual([0, 1]);
    expect(finalBatch.map((r) => (r.detail as Record<string, unknown>).callId)).toEqual([
      "first",
      "second",
    ]);
  });

  it("sums spentSoFarUsd from every call(), independent of flush success", () => {
    const { db } = makeFakeDb({ failInsert: true });
    const sink = new DbSink(db, "run-1");
    sink.call(fakeCallLogEntry({ usd: 0.12 }));
    sink.call(fakeCallLogEntry({ usd: 0.05 }));
    expect(sink.spentSoFarUsd).toBeCloseTo(0.17);
  });

  it("updates engine_runs.spent_usd only on a flush batch that contains a call", async () => {
    const { db, updates } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    sink.event(fakeEvent());
    await sink.flushOnce();
    expect(updates).toHaveLength(0); // event-only batch: no spend to persist

    sink.call(fakeCallLogEntry({ usd: 0.3 }));
    await sink.flushOnce();
    expect(updates).toHaveLength(1);
    expect(updates[0].spentUsd).toBe("0.3000");
  });
});

describe("DbSink — heartbeat", () => {
  it("heartbeatOnce() writes heartbeat_at", async () => {
    const { db, updates } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    await sink.heartbeatOnce();
    expect(updates).toHaveLength(1);
    expect(updates[0].heartbeatAt).toBeInstanceOf(Date);
  });

  it("picks up a Stop request during heartbeatOnce() and reflects it in shouldStop()", async () => {
    const { db } = makeFakeDb({ selectResult: [{ stopRequestedAt: new Date() }] });
    const sink = new DbSink(db, "run-1");
    expect(sink.shouldStop()).toBeNull();
    await sink.heartbeatOnce();
    expect(sink.shouldStop()).toBe("cancelled");
  });

  it("shouldStop() stays null when no Stop was requested", async () => {
    const { db } = makeFakeDb({ selectResult: [{ stopRequestedAt: null }] });
    const sink = new DbSink(db, "run-1");
    await sink.heartbeatOnce();
    expect(sink.shouldStop()).toBeNull();
  });

  it("a heartbeat failure is swallowed, not thrown, and does not itself set a stop reason", async () => {
    const { db } = makeFakeDb({ failUpdate: true });
    const sink = new DbSink(db, "run-1");
    await expect(sink.heartbeatOnce()).resolves.toBeUndefined();
    expect(sink.shouldStop()).toBeNull();
  });
});

describe("DbSink — forceStop", () => {
  it("forceStop() is reflected immediately by shouldStop(), with no DB round trip", () => {
    const { db } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    sink.forceStop("cancelled");
    expect(sink.shouldStop()).toBe("cancelled");
  });

  it("forceStop() never overwrites an already-set reason", () => {
    const { db } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    sink.forceStop("cancelled");
    sink.forceStop("cannot_record");
    expect(sink.shouldStop()).toBe("cancelled");
  });
});

describe("DbSink — cannot-record stop", () => {
  it("stays null while flushes keep failing, before the timeout elapses", async () => {
    const clock = makeClock();
    const { db } = makeFakeDb({ failInsert: true });
    const sink = new DbSink(db, "run-1", clock.now);

    sink.event(fakeEvent());
    await sink.flushOnce(); // fails
    clock.advance(CANNOT_RECORD_TIMEOUT_MS - 1);
    expect(sink.shouldStop()).toBeNull();
  });

  it("becomes cannot_record once nothing could be written for over the timeout, with items still queued", async () => {
    const clock = makeClock();
    const { db } = makeFakeDb({ failInsert: true });
    const sink = new DbSink(db, "run-1", clock.now);

    sink.event(fakeEvent());
    await sink.flushOnce(); // fails, item stays queued
    clock.advance(CANNOT_RECORD_TIMEOUT_MS + 1);
    expect(sink.shouldStop()).toBe("cannot_record");
  });

  it("never fires when the queue is simply idle (no failed writes, nothing pending)", () => {
    const clock = makeClock();
    const { db } = makeFakeDb();
    const sink = new DbSink(db, "run-1", clock.now);
    clock.advance(CANNOT_RECORD_TIMEOUT_MS + 1);
    expect(sink.shouldStop()).toBeNull();
  });

  it("a later successful flush clears the risk of cannot_record", async () => {
    const clock = makeClock();
    let fail = true;
    const insertBatches: Row[][] = [];
    const db = {
      insert: (_t: unknown) => ({
        values: async (rows: Row[]) => {
          insertBatches.push(rows);
          if (fail) throw new Error("down");
        },
      }),
      update: (_t: unknown) => ({ set: (_v: Row) => ({ where: async () => {} }) }),
      select: (_c: unknown) => ({
        from: (_t: unknown) => ({ where: (_c2: unknown) => ({ limit: async () => [] }) }),
      }),
    } as unknown as Database;
    const sink = new DbSink(db, "run-1", clock.now);

    sink.event(fakeEvent());
    await sink.flushOnce(); // fails
    clock.advance(30_000);
    fail = false;
    await sink.flushOnce(); // succeeds now
    clock.advance(CANNOT_RECORD_TIMEOUT_MS + 1);
    expect(sink.shouldStop()).toBeNull();
  });
});

describe("DbSink — stop()", () => {
  it("clears its timers and flushes once more", async () => {
    const { db, insertBatches } = makeFakeDb();
    const sink = new DbSink(db, "run-1");
    sink.start();
    sink.event(fakeEvent());
    await sink.stop();
    expect(insertBatches).toHaveLength(1);
    expect(sink.queueLength).toBe(0);
  });
});
