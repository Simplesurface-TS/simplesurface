/**
 * sse-writer.test.ts — Inc 8.6a.
 *
 * Pins the drain-aware SSE writer behaviour the orchestrator relies on:
 *   - every frame carries a monotonic `id:` (the Inc 8.7 resume seam) and
 *     a `data:` payload; lastEventId tracks it.
 *   - send() / comment() are no-ops once the socket has ended.
 *   - when write() signals backpressure (returns false), flushBackpressure
 *     blocks until the socket emits 'drain' — and pings are skipped while
 *     backpressured.
 *   - the drain gate self-resolves on socket 'close'/'error' OR on abort,
 *     so a vanished/cancelled client can never deadlock the run loop.
 *   - drain/close/error/abort listeners are fully removed on settle, so
 *     thousands of deltas across many drain cycles can't leak listeners.
 */

import { describe, expect, it } from "vitest";
import { createSseWriter, type SseSink } from "../sse-writer.js";

class FakeSink implements SseSink {
  writableEnded = false;
  writes: string[] = [];
  nextWriteOk = true;
  private listeners: Record<string, Array<() => void>> = {};

  write(chunk: string): boolean {
    this.writes.push(chunk);
    return this.nextWriteOk;
  }
  once(event: string, listener: () => void): this {
    (this.listeners[event] ??= []).push(listener);
    return this;
  }
  removeListener(event: string, listener: () => void): this {
    this.listeners[event] = (this.listeners[event] ?? []).filter((l) => l !== listener);
    return this;
  }
  emit(event: string): void {
    for (const l of [...(this.listeners[event] ?? [])]) l();
  }
  listenerCount(event: string): number {
    return (this.listeners[event] ?? []).length;
  }
}

describe("createSseWriter — frames + id", () => {
  it("writes a monotonic id + data frame and tracks lastEventId", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    w.send({ type: "run:started" });
    w.send({ type: "text_delta", content: "hi" });
    expect(sink.writes[0]).toBe('id: 1\ndata: {"type":"run:started"}\n\n');
    expect(sink.writes[1]).toBe('id: 2\ndata: {"type":"text_delta","content":"hi"}\n\n');
    expect(w.lastEventId()).toBe(2);
  });

  it("writes nothing to the socket once ended (Inc 8.7b: seq still advances for keep-alive); comment() no-op", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.writableEnded = true;
    w.send({ type: "x" });
    w.comment("ping");
    // Socket output is unchanged vs pre-8.7b: NO bytes written after end.
    expect(sink.writes).toHaveLength(0);
    // But the seq advances so a grace-keepalive frame emitted after the
    // producer's socket closed keeps a monotonic id (the reader's cursor).
    expect(w.lastEventId()).toBe(1);
  });

  it("comment() writes a raw SSE comment frame", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    w.comment("ping");
    expect(sink.writes[0]).toBe(": ping\n\n");
  });
});

describe("createSseWriter — frame tee (Inc 8.7)", () => {
  it("tees each emitted frame's seq + data JSON to onFrame", () => {
    const sink = new FakeSink();
    const teed: Array<[number, string]> = [];
    const w = createSseWriter(sink, undefined, (seq, data) => teed.push([seq, data]));
    w.send({ type: "run:started" });
    w.send({ type: "text_delta", content: "hi" });
    expect(teed).toEqual([
      [1, '{"type":"run:started"}'],
      [2, '{"type":"text_delta","content":"hi"}'],
    ]);
  });

  it("STILL tees once the socket has ended (Inc 8.7b keep-alive), with an advancing seq and no socket write", () => {
    const sink = new FakeSink();
    const teed: Array<[number, string]> = [];
    const w = createSseWriter(sink, undefined, (seq, data) => teed.push([seq, data]));
    w.send({ type: "live" }); // id 1, written to socket
    sink.writableEnded = true; // producer's socket drops...
    w.send({ type: "grace1" }); // ...generation continues during grace
    w.send({ type: "grace2" });
    // Grace frames are teed to Redis with monotonic seq even though the
    // socket is gone — this is what lets a reconnecting reader replay them.
    expect(teed).toEqual([
      [1, '{"type":"live"}'],
      [2, '{"type":"grace1"}'],
      [3, '{"type":"grace2"}'],
    ]);
    // ...but nothing is written to the dead socket after end (only the live frame).
    expect(sink.writes).toEqual(['id: 1\ndata: {"type":"live"}\n\n']);
  });

  it("still tees when the write signals backpressure (the frame WAS emitted)", () => {
    const sink = new FakeSink();
    const teed: number[] = [];
    const w = createSseWriter(sink, undefined, (seq) => teed.push(seq));
    sink.nextWriteOk = false;
    w.send({ type: "big" });
    expect(teed).toEqual([1]);
  });
});

describe("createSseWriter — replayFrame (Inc 8.7a)", () => {
  it("writes the ORIGINAL id + pre-serialized data and does NOT advance lastEventId", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    w.send({ type: "run:started" }); // live frame → id 1
    w.replayFrame(7, '{"type":"text_delta","content":"x"}');
    expect(sink.writes[1]).toBe('id: 7\ndata: {"type":"text_delta","content":"x"}\n\n');
    expect(w.lastEventId()).toBe(1); // replay must not advance the live counter
  });

  it("is a no-op once the socket has ended", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.writableEnded = true;
    w.replayFrame(3, "{}");
    expect(sink.writes).toHaveLength(0);
  });

  it("arms the drain gate on backpressure so replay can pause (no unbounded buffer)", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.nextWriteOk = false;
    w.replayFrame(1, "{}");
    expect(sink.listenerCount("drain")).toBe(1);
  });
});

describe("createSseWriter — backpressure", () => {
  it("flushBackpressure resolves immediately when the socket is not saturated", async () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    w.send({ type: "x" }); // write returns true → no gate
    await w.flushBackpressure(); // must not hang
    expect(sink.listenerCount("drain")).toBe(0);
  });

  it("blocks flushBackpressure until 'drain' after a saturating write, then clears listeners", async () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.nextWriteOk = false; // next write signals backpressure
    w.send({ type: "big" });
    expect(sink.listenerCount("drain")).toBe(1);

    let resolved = false;
    const p = w.flushBackpressure().then(() => {
      resolved = true;
    });
    // Not resolved before drain.
    await Promise.resolve();
    expect(resolved).toBe(false);

    sink.nextWriteOk = true;
    sink.emit("drain");
    await p;
    expect(resolved).toBe(true);
    // All gate listeners removed on settle (no leak across cycles).
    expect(sink.listenerCount("drain")).toBe(0);
    expect(sink.listenerCount("close")).toBe(0);
    expect(sink.listenerCount("error")).toBe(0);
  });

  it("skips keepalive pings while backpressured, resumes after drain", () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.nextWriteOk = false;
    w.send({ type: "big" }); // arms the gate
    const before = sink.writes.length;
    w.comment("ping"); // must be skipped while backpressured
    expect(sink.writes.length).toBe(before);
    sink.emit("drain");
    w.comment("ping"); // now allowed
    expect(sink.writes[sink.writes.length - 1]).toBe(": ping\n\n");
  });

  it("self-resolves the drain gate on socket 'close' (vanished client, no 'drain')", async () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    sink.nextWriteOk = false;
    w.send({ type: "big" });
    const p = w.flushBackpressure();
    sink.emit("close"); // client gone — 'drain' will never fire
    await p; // must resolve, not deadlock
    expect(sink.listenerCount("drain")).toBe(0);
  });

  it("self-resolves the drain gate on abort (cancelled run)", async () => {
    const sink = new FakeSink();
    const ac = new AbortController();
    const w = createSseWriter(sink, ac.signal);
    sink.nextWriteOk = false;
    w.send({ type: "big" });
    const p = w.flushBackpressure();
    ac.abort(); // cancel — must release the gate
    await p;
    expect(sink.listenerCount("drain")).toBe(0);
  });

  it("isBackpressured reflects the armed drain gate (the Inc 8.7b-2 wedge probe)", async () => {
    const sink = new FakeSink();
    const w = createSseWriter(sink);
    expect(w.isBackpressured()).toBe(false); // nothing written yet
    w.send({ type: "ok" }); // write returns true → no gate
    expect(w.isBackpressured()).toBe(false);
    sink.nextWriteOk = false;
    w.send({ type: "big" }); // saturating write → gate armed
    expect(w.isBackpressured()).toBe(true);
    sink.nextWriteOk = true;
    sink.emit("drain"); // gate settles
    await w.flushBackpressure();
    expect(w.isBackpressured()).toBe(false);
  });
});
