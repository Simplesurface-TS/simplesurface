// reapVerdict() is pure (reap.ts) -- no DB needed to test the arithmetic. reapStaleRuns() itself
// (the I/O wrapper) is covered by the DB-backed suite in engine-runs-db.test.ts (CI Postgres
// only -- see that file's header for why).
import { describe, expect, it } from "vitest";
import { HEARTBEAT_STALE_MS, QUEUED_STALE_MS, reapVerdict } from "../reap.js";

const T0 = new Date("2026-09-25T00:00:00.000Z").getTime();

describe("reapVerdict — running", () => {
  it("does not reap a running run whose heartbeat is fresh", () => {
    const run = {
      status: "running" as const,
      heartbeatAt: new Date(T0),
      createdAt: new Date(T0 - 1000),
    };
    expect(reapVerdict(run, T0 + 10_000)).toBeNull();
  });

  it("does not reap right at the heartbeat-stale boundary", () => {
    const run = { status: "running" as const, heartbeatAt: new Date(T0), createdAt: new Date(T0) };
    expect(reapVerdict(run, T0 + HEARTBEAT_STALE_MS)).toBeNull();
  });

  it("reaps a running run whose heartbeat is stale", () => {
    const run = { status: "running" as const, heartbeatAt: new Date(T0), createdAt: new Date(T0) };
    const verdict = reapVerdict(run, T0 + HEARTBEAT_STALE_MS + 1);
    expect(verdict).toEqual({
      status: "interrupted",
      reason: expect.stringContaining("heartbeat stale"),
    });
  });

  it("falls back to createdAt when heartbeatAt was never set (e.g. the job died before its first beat)", () => {
    const run = { status: "running" as const, heartbeatAt: null, createdAt: new Date(T0) };
    expect(reapVerdict(run, T0 + HEARTBEAT_STALE_MS + 1)).toEqual({
      status: "interrupted",
      reason: expect.stringContaining("heartbeat stale"),
    });
    expect(reapVerdict(run, T0 + 1000)).toBeNull();
  });
});

describe("reapVerdict — queued", () => {
  it("does not reap a freshly-queued run", () => {
    const run = { status: "queued" as const, heartbeatAt: null, createdAt: new Date(T0) };
    expect(reapVerdict(run, T0 + 1000)).toBeNull();
  });

  it("does not reap right at the queued-stale boundary", () => {
    const run = { status: "queued" as const, heartbeatAt: null, createdAt: new Date(T0) };
    expect(reapVerdict(run, T0 + QUEUED_STALE_MS)).toBeNull();
  });

  it("reaps a run that sat queued too long (no job ever claimed it)", () => {
    const run = { status: "queued" as const, heartbeatAt: null, createdAt: new Date(T0) };
    expect(reapVerdict(run, T0 + QUEUED_STALE_MS + 1)).toEqual({
      status: "failed",
      reason: "job did not start",
    });
  });
});

describe("reapVerdict — terminal statuses", () => {
  it.each(["done", "stopped", "cancelled", "failed", "interrupted"] as const)(
    "never reaps an already-terminal status (%s)",
    (status) => {
      const run = { status, heartbeatAt: new Date(0), createdAt: new Date(0) };
      expect(reapVerdict(run, T0 + 10 * QUEUED_STALE_MS)).toBeNull();
    }
  );
});
