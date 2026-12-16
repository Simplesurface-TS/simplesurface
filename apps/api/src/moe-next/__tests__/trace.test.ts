import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveScope, withContentScope } from "../../moe-content/store.js";
import {
  FLUSH_INTERVAL_MS,
  MAX_FIELD_BYTES,
  MAX_ROWS,
  NOOP_TURN_RECORD,
  capField,
  memoryTraceStore,
  mirrorTurnStep,
  redactErrorText,
  startTurnRecord,
  type TraceRow,
  type TraceStore,
} from "../trace.js";

const ids = {
  runId: "11111111-1111-4111-8111-111111111111",
  roundId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
};
const ON = { MOE_TRACE: "1" };

function start(store: TraceStore, extra: Partial<Parameters<typeof startTurnRecord>[0]> = {}) {
  return startTurnRecord({ ...ids, store, env: ON, ...extra });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("trace writer — flag off", () => {
  it("returns the one frozen no-op record, arms no timers and calls no store", async () => {
    const store = { insert: vi.fn(async () => {}) };
    const rec = startTurnRecord({ ...ids, store, env: {} });
    expect(rec).toBe(NOOP_TURN_RECORD);
    expect(Object.isFrozen(rec)).toBe(true);
    expect(rec.enabled).toBe(false);
    const h = rec.step("gate", "g", { a: 1 });
    h.end({ b: 2 });
    h.fail(new Error("x"));
    expect(rec.done("model", "m", { ms: 5, usd: 1 })).toBe(-1);
    await rec.finish({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
    expect(store.insert).not.toHaveBeenCalled();
  });

  it("is also off when MOE_TRACE is anything but 1, or when there is no store", () => {
    const store = memoryTraceStore();
    expect(startTurnRecord({ ...ids, store, env: { MOE_TRACE: "0" } })).toBe(NOOP_TURN_RECORD);
    expect(startTurnRecord({ ...ids, env: ON })).toBe(NOOP_TURN_RECORD);
  });

  it("is off on the live service for a plain workspace, and when no workspace name is given, even with MOE_TRACE=1", () => {
    const store = memoryTraceStore();
    const live = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-staging" };
    expect(startTurnRecord({ ...ids, store, env: live })).toBe(NOOP_TURN_RECORD);
    expect(startTurnRecord({ ...ids, store, env: live, workspaceName: null })).toBe(
      NOOP_TURN_RECORD
    );
    expect(startTurnRecord({ ...ids, store, env: live, workspaceName: "Client notes" })).toBe(
      NOOP_TURN_RECORD
    );
    expect(startTurnRecord({ ...ids, store, env: live, workspaceName: "my bench notes" })).toBe(
      NOOP_TURN_RECORD
    );
  });
});

describe("trace writer — the decision by service and workspace name (19 Oct 2026: preview on, live bench-only)", () => {
  it("is on for any workspace on a preview service and locally, with no name needed", () => {
    const store = memoryTraceStore();
    const preview = { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" };
    for (const name of [undefined, null, "Client notes", "bench 21:00"]) {
      const rec = startTurnRecord({ ...ids, store, env: preview, workspaceName: name });
      expect(rec).not.toBe(NOOP_TURN_RECORD);
      expect(rec.enabled).toBe(true);
    }
    expect(startTurnRecord({ ...ids, store, env: ON })).not.toBe(NOOP_TURN_RECORD);
  });

  it("is on for a bench workspace on the live-named service, and writes its rows", async () => {
    const store = memoryTraceStore();
    const rec = startTurnRecord({
      ...ids,
      store,
      env: { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-staging" },
      workspaceName: "bench 21:00",
    });
    expect(rec).not.toBe(NOOP_TURN_RECORD);
    expect(rec.enabled).toBe(true);
    rec.done("gate", "gate", { output: { ok: 1 } });
    await rec.finish({ ok: true });
    expect(store.rows.map((r) => [r.kind, r.label])).toEqual([
      ["gate", "gate"],
      ["done", "Done"],
    ]);
  });

  it("stays off without the flag whatever the service and name, with the frozen no-op record and no store call", async () => {
    const insert = vi.fn(async () => {});
    for (const env of [
      { K_SERVICE: "blitz-v3-api-staging" },
      { MOE_TRACE: "0", K_SERVICE: "blitz-v3-api-staging" },
      { K_SERVICE: "blitz-v3-api-preview" },
      {},
    ]) {
      const rec = startTurnRecord({ ...ids, store: { insert }, env, workspaceName: "bench 21:00" });
      expect(rec).toBe(NOOP_TURN_RECORD);
      rec.done("gate", "gate");
      await rec.finish();
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(insert).not.toHaveBeenCalled();
  });
});

describe("trace writer — a tap never throws into the turn", () => {
  it("swallows a failure inside step, end, done and finish, logs once with message and code only, and goes dead", async () => {
    let broken = false;
    const warn = vi.fn();
    const store = memoryTraceStore();
    const rec = start(store, {
      log: { warn },
      now: () => {
        if (broken)
          throw Object.assign(new Error("clock fell over at https://x.test/?key=abc"), {
            code: "E_CLOCK",
          });
        return 1_000;
      },
    });
    const h = rec.step("gate", "g");
    expect(h.seq).toBe(1);
    broken = true;
    expect(() => h.end({ ok: 1 })).not.toThrow();
    expect(() => h.fail(new Error("x"))).not.toThrow();
    expect(rec.done("note", "n")).toBe(-1);
    expect(rec.step("note", "n").seq).toBe(-1);
    await expect(rec.finish({ ok: false, error: "boom" })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const [obj, msg] = warn.mock.calls[0]!;
    expect(msg).toBe("moe.trace.write_failed");
    expect(Object.keys(obj as object).sort()).toEqual(["code", "message", "roundId", "runId"]);
    expect((obj as { code: string }).code).toBe("E_CLOCK");
    expect((obj as { message: string }).message).not.toContain("https://");
    expect(store.rows).toHaveLength(0);
  });

  it("logs the message and code of a failed insert, never the error object", async () => {
    const warn = vi.fn();
    const err = Object.assign(new Error("insert failed"), {
      code: "23505",
      params: [{ secret: "the batch" }],
    });
    const rec = start({ insert: () => Promise.reject(err) }, { log: { warn } });
    rec.done("note", "a");
    await rec.finish();
    expect(warn).toHaveBeenCalledTimes(1);
    const [obj] = warn.mock.calls[0]!;
    expect(obj).toEqual({
      message: "insert failed",
      code: "23505",
      runId: ids.runId,
      roundId: ids.roundId,
    });
    expect(JSON.stringify(obj)).not.toContain("the batch");
  });

  it("stores a redacted message for a failed step and for done.error", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    const leaky = new Error(
      "fetch https://api.example.com/v1?key=sk_" +
        "live_abcdefghijklmnopqrstuvwx failed, token: abc123 Bearer eyJhbGciOiJIUzI1NiJ9.payload"
    );
    rec.step("check", "c").fail(leaky);
    await rec.finish({ ok: false, error: leaky.message });
    const failed = store.rows.find((r) => r.kind === "check")!.output as { error: string };
    const done = store.rows.find((r) => r.kind === "done")!.output as { error: string };
    for (const text of [failed.error, done.error]) {
      expect(text).not.toMatch(/https?:\/\//);
      expect(text).not.toContain("sk_live");
      expect(text).not.toContain("abc123");
      expect(text).not.toContain("eyJhbGci");
      expect(text.length).toBeLessThanOrEqual(300);
    }
  });
});

describe("redactErrorText", () => {
  it("keeps the message only, strips links and key-like strings, and caps at 300 characters", () => {
    expect(redactErrorText(new Error("the host fell over"))).toBe("the host fell over");
    expect(redactErrorText("see https://a.test/x?y=1 now")).toBe("see [link] now");
    expect(redactErrorText("A".repeat(40))).toBe("[redacted]");
    expect(redactErrorText("x ".repeat(400)).length).toBe(300);
    expect(redactErrorText({ message: "not an Error" })).toBe("unknown error");
    const withStack = new Error("only this");
    expect(redactErrorText(withStack)).not.toContain("at ");
  });
});

describe("trace writer — rows", () => {
  it("assigns seq synchronously in call order and flushes on the timer", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    const gate = rec.step("gate", "gate", { mode: "chat" });
    const round = rec.done("note", "round 1", { ms: 0 });
    const s = rec.done("search", "search", { parentSeq: round, input: { query: "q" }, ms: 40 });
    expect([gate.seq, round, s]).toEqual([1, 2, 3]);
    gate.end({ model: "m" });
    expect(store.rows).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    expect(store.rows.map((r) => [r.seq, r.kind, r.parentSeq])).toEqual([
      [2, "note", null],
      [3, "search", 2],
      [1, "gate", null],
    ]);
    const g = store.rows.find((r) => r.seq === 1)!;
    expect(g.input).toEqual({ mode: "chat" });
    expect(g.output).toEqual({ model: "m" });
    expect(g.endedAt).toBeInstanceOf(Date);
    expect(store.rows[0]!.runId).toBe(ids.runId);
    expect(store.rows[0]!.roundId).toBe(ids.roundId);
    expect(store.rows[0]!.workspaceId).toBe(ids.workspaceId);
  });

  it("measures a step from its start to its end with the injected clock", async () => {
    let t = 1_000;
    const store = memoryTraceStore();
    const rec = start(store, { now: () => t });
    const h = rec.step("brief", "briefing");
    t += 120;
    h.end({ files: 2 }, { usd: 0.5 });
    await rec.finish();
    const r = store.rows.find((x) => x.kind === "brief")!;
    expect(r.ms).toBe(120);
    expect(r.startedAt.getTime()).toBe(1_000);
    expect(r.usd).toBe(0.5);
  });

  it("records a failed step with its error", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    rec.step("check", "check").fail(new Error("boom"));
    await rec.finish();
    expect(store.rows.find((r) => r.kind === "check")!.output).toEqual({ error: "boom" });
  });

  it("ends a step once: a second end is ignored", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    const h = rec.step("ack", "ack");
    h.end({ n: 1 });
    h.end({ n: 2 });
    await rec.finish();
    expect(store.rows.filter((r) => r.kind === "ack")).toHaveLength(1);
    expect(store.rows.find((r) => r.kind === "ack")!.output).toEqual({ n: 1 });
  });

  it("strips null bytes from labels and values", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    rec.done("note", "bad\u0000label", { input: { q: "a\u0000b" } });
    await rec.finish();
    const r = store.rows.find((x) => x.kind === "note")!;
    expect(r.label).toBe("badlabel");
    expect(r.input).toEqual({ q: "ab" });
  });
});

describe("trace writer — caps", () => {
  it("cuts an input or output over 64 KB to {cut:true, preview}", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    const big = "x".repeat(MAX_FIELD_BYTES + 10);
    rec.done("note", "big", { input: { big }, output: big });
    rec.done("note", "small", { input: { small: "ok" } });
    await rec.finish();
    const bigRow = store.rows.find((r) => r.label === "big")!;
    expect(bigRow.input).toMatchObject({ cut: true });
    expect((bigRow.input as { preview: string }).preview.length).toBeLessThanOrEqual(2_000);
    expect(bigRow.output).toMatchObject({ cut: true });
    expect(store.rows.find((r) => r.label === "small")!.input).toEqual({ small: "ok" });
  });

  it("capField handles undefined, circular values and values under the cap", () => {
    expect(capField(undefined)).toBeNull();
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    expect(capField(circ)).toMatchObject({ cut: true });
    const nearCap = "y".repeat(MAX_FIELD_BYTES - 2);
    expect(capField(nearCap)).toBe(nearCap);
  });

  it("keeps 400 rows, turns the 401st into one trace-truncated note, drops the rest and still writes done last", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    for (let i = 0; i < MAX_ROWS + 50; i++) rec.done("note", `n${i}`);
    expect(rec.step("search", "late").seq).toBe(-1);
    await rec.finish({ ok: true });
    const notes = store.rows.filter((r) => r.kind === "note");
    expect(notes).toHaveLength(MAX_ROWS + 1);
    expect(store.rows.filter((r) => r.label === "trace truncated")).toHaveLength(1);
    expect(store.rows.filter((r) => r.kind === "done")).toHaveLength(1);
    const ordered = [...store.rows].sort((a, b) => a.seq - b.seq);
    expect(ordered[ordered.length - 1]!.kind).toBe("done");
  });
});

describe("trace writer — failure and ordering", () => {
  it("logs moe.trace.write_failed once on a failed insert and drops later rows", async () => {
    const insert = vi.fn(async () => {
      throw new Error("db down");
    });
    const warn = vi.fn();
    const rec = start({ insert }, { log: { warn } });
    rec.done("note", "a");
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    rec.done("note", "b");
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    await rec.finish({ ok: true });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toBe("moe.trace.write_failed");
  });

  it("writes batches one after another under a slow store", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const batches: number[][] = [];
    const store: TraceStore = {
      async insert(rows: TraceRow[]) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 1_000));
        batches.push(rows.map((x) => x.seq));
        inFlight--;
      },
    };
    const rec = start(store);
    rec.done("note", "1");
    rec.done("note", "2");
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    rec.done("note", "3");
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
    const finished = rec.finish();
    await vi.advanceTimersByTimeAsync(5_000);
    await finished;
    expect(maxInFlight).toBe(1);
    expect(batches.flat()).toEqual([1, 2, 3, 4]);
  });

  it("never blocks its caller on a store whose insert never resolves", async () => {
    const store: TraceStore = { insert: () => new Promise(() => {}) };
    const rec = start(store);
    rec.done("note", "a");
    void rec.finish();
    // The caller moves on: later calls are refused quietly, nothing throws, no timer is left armed.
    expect(rec.done("note", "late")).toBe(-1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("trace writer — finish", () => {
  it("closes open steps with abandoned:true and writes done last with the outcome", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    rec.step("brief", "briefing");
    rec.done("note", "x");
    await rec.finish({ ok: false, stopReason: "cancelled", error: "stopped" });
    const ordered = [...store.rows].sort((a, b) => a.seq - b.seq);
    expect(store.rows.find((r) => r.kind === "brief")!.output).toEqual({ abandoned: true });
    const last = ordered[ordered.length - 1]!;
    expect(last.kind).toBe("done");
    expect(last.output).toEqual({ ok: false, stopReason: "cancelled", error: "stopped" });
    // Written last: it has the highest seq and arrives after everything else.
    expect(store.rows[store.rows.length - 1]!.kind).toBe("done");
  });

  it("is idempotent and accepts no rows afterwards", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    const first = rec.finish({ ok: true });
    expect(rec.finish({ ok: false })).toBe(first);
    expect(rec.done("note", "after")).toBe(-1);
    expect(rec.step("note", "after").seq).toBe(-1);
    await first;
    expect(store.rows.filter((r) => r.kind === "done")).toHaveLength(1);
    expect(store.rows.find((r) => r.kind === "done")!.output).toEqual({ ok: true });
  });

  it("finished inside a content scope, the done row says the keys the request read, and 'asked first' (B4)", async () => {
    const store = memoryTraceStore();
    const scope = liveScope();
    scope.read!.add("prompt:agent.MOE_ROLE").add("model:research.casual");
    await withContentScope(scope, () => start(store).finish({ ok: true, asked: true }));
    expect(store.rows.find((r) => r.kind === "done")!.output).toEqual({
      ok: true,
      asked: true,
      content: { read: ["model:research.casual", "prompt:agent.MOE_ROLE"] },
    });
  });
});

describe("mirrorTurnStep", () => {
  it("writes a model call as a model row and a provider cost as a spend row", async () => {
    const store = memoryTraceStore();
    const rec = start(store);
    mirrorTurnStep(rec, {
      step: "research",
      model: "DeepSeek",
      host: "fireworks",
      ms: 900,
      usd: 0.01,
      tokens: { in: 100, cached: 10, out: 20 },
      output: { toolCalls: ["search"] },
    });
    mirrorTurnStep(rec, { step: "search", ms: 300, usd: 0.007, input: { query: "q" } });
    await rec.finish();
    const model = store.rows.find((r) => r.kind === "model")!;
    expect(model).toMatchObject({
      label: "research",
      model: "DeepSeek",
      host: "fireworks",
      ms: 900,
      usd: 0.01,
      tokens: { input: 100, cachedInput: 10, output: 20 },
      output: { toolCalls: ["search"] },
    });
    const spend = store.rows.find((r) => r.kind === "spend")!;
    expect(spend).toMatchObject({
      label: "search cost",
      ms: 300,
      usd: 0.007,
      input: { query: "q" },
    });
  });

  it("does nothing on a disabled record", () => {
    expect(() =>
      mirrorTurnStep(NOOP_TURN_RECORD, { step: "research", ms: 1, usd: 1 })
    ).not.toThrow();
  });
});
