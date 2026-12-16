// The engine's sink, backed by Postgres (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §2.5, §3 Round 1).
// RunSink itself is probe0's own contract (probe0/sink.ts, landed by the generalisation round) --
// this file is one concrete implementation of it, wired into runPipeline via RunOptions.sink.
import { eq } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { engineRunEvents, engineRuns } from "../db/schema.js";
import type { EventEntry } from "../probe0/outputs.js";
import type { CallLogEntry } from "../probe0/types.js";
import type { RunSink } from "../probe0/sink.js";

export const FLUSH_INTERVAL_MS = 1_000;
export const HEARTBEAT_INTERVAL_MS = 15_000;
/** How long a sink will tolerate zero successful writes before shouldStop() reports
 *  "cannot_record" (§3: events stay queued meanwhile — no extra retry loop, flushOnce() already
 *  retries on the next timer tick). */
export const CANNOT_RECORD_TIMEOUT_MS = 60_000;

type QueuedRow = {
  seq: number;
  ms: number;
  kind: "event" | "call";
  detail: Record<string, unknown>;
};

/**
 * Buffers every engine event and paid call in memory — so a slow or momentarily-down DB never
 * blocks the engine itself — and flushes to `engine_run_events` in order. A separate heartbeat
 * tick keeps `engine_runs.heartbeat_at` fresh (the reaper's signal that the job is alive) and
 * polls `stop_requested_at` (set by the Stop route, Round 2) so `shouldStop()` can answer
 * synchronously with no per-call DB round trip.
 *
 * Ordering: `seq` is assigned at enqueue time (`event()`/`call()`), synchronously, in call
 * order — never at flush time — so a failed-then-retried flush can never reorder or skip a seq.
 * The engine only ever calls `event()`/`call()` from one place at a time (no concurrent runs
 * share a sink), so no lock is needed around `nextSeq`.
 */
export class DbSink implements RunSink {
  private queue: QueuedRow[] = [];
  private nextSeq = 0;
  private spentUsd = 0;
  private stopReason: string | null = null;
  private lastSuccessfulWriteAt: number;
  private readonly t0: number;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: Database,
    private readonly runId: string,
    private readonly now: () => number = Date.now
  ) {
    this.t0 = this.now();
    this.lastSuccessfulWriteAt = this.t0;
  }

  event(e: EventEntry): void {
    this.enqueue("event", { at: e.at, kind: e.kind, ...(e.detail ? { detail: e.detail } : {}) });
  }

  call(c: CallLogEntry): void {
    this.spentUsd += c.usd;
    this.enqueue("call", { ...c });
  }

  private enqueue(kind: "event" | "call", detail: Record<string, unknown>): void {
    this.queue.push({ seq: this.nextSeq++, ms: this.now() - this.t0, kind, detail });
  }

  /** Sync by design (RunSink's contract) — never itself hits the DB. `cannot_record` is decided
   *  off `lastSuccessfulWriteAt`, which only `flushOnce()` advances; `cancelled` is decided off
   *  `stopReason`, which only `heartbeatOnce()` (or `forceStop()`) sets. */
  shouldStop(): string | null {
    if (this.stopReason) return this.stopReason;
    if (
      this.queue.length > 0 &&
      this.now() - this.lastSuccessfulWriteAt > CANNOT_RECORD_TIMEOUT_MS
    ) {
      this.stopReason = "cannot_record";
    }
    return this.stopReason;
  }

  /** Lets a caller (job.ts on SIGTERM, the reaper) force a stop reason without waiting on the
   *  next heartbeat poll. */
  forceStop(reason: string): void {
    if (!this.stopReason) this.stopReason = reason;
  }

  /** The running total of every `call()`'s `usd`, kept in memory so the caller never has to
   *  re-sum `engine_run_events` to know what a run has spent so far. */
  get spentSoFarUsd(): number {
    return this.spentUsd;
  }

  get queueLength(): number {
    return this.queue.length;
  }

  /** Flushes whatever is queued right now. Never throws — a failed flush leaves the queue
   *  intact, in its original order, at the front (anything enqueued mid-attempt goes after it),
   *  for the next attempt. */
  async flushOnce(): Promise<void> {
    if (this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    try {
      await this.db.insert(engineRunEvents).values(
        batch.map((row) => ({
          runId: this.runId,
          seq: row.seq,
          ms: row.ms,
          kind: row.kind,
          detail: row.detail,
        }))
      );
      this.lastSuccessfulWriteAt = this.now();
      if (batch.some((row) => row.kind === "call")) {
        await this.db
          .update(engineRuns)
          .set({ spentUsd: this.spentUsd.toFixed(4) })
          .where(eq(engineRuns.id, this.runId));
      }
    } catch {
      this.queue = [...batch, ...this.queue];
    }
  }

  /** Heartbeats and polls for a Stop request. Never throws — a missed heartbeat is just a
   *  missed heartbeat; `flushOnce()`'s `cannot_record` path (the higher-frequency of the two
   *  timers) is what actually ends a run whose DB access has gone away for good. */
  async heartbeatOnce(): Promise<void> {
    try {
      const [row] = await this.db
        .select({ stopRequestedAt: engineRuns.stopRequestedAt })
        .from(engineRuns)
        .where(eq(engineRuns.id, this.runId))
        .limit(1);
      if (row?.stopRequestedAt) this.forceStop("cancelled");
      await this.db
        .update(engineRuns)
        .set({ heartbeatAt: new Date() })
        .where(eq(engineRuns.id, this.runId));
    } catch {
      // See doc comment above.
    }
  }

  start(): void {
    this.flushTimer = setInterval(() => void this.flushOnce(), FLUSH_INTERVAL_MS);
    this.heartbeatTimer = setInterval(() => void this.heartbeatOnce(), HEARTBEAT_INTERVAL_MS);
  }

  /** Stops both timers and flushes once more. Callers that must not lose trailing rows should
   *  keep calling `flushOnce()` until `queueLength` is 0 (or accept `shouldStop() ===
   *  "cannot_record"` if it never drains). */
  async stop(): Promise<void> {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.flushTimer = null;
    this.heartbeatTimer = null;
    await this.flushOnce();
  }
}
