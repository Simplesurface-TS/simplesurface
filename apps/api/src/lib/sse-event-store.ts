/**
 * Redis-backed SSE event store (Inc 8.7a — SSE resume foundation;
 * Inc 8.7b-2 — blocking tail-follow).
 *
 * The Moe run route streams Server-Sent Events onto a hijacked socket. If
 * the socket drops mid-run (tab switch, network blip, reload), everything
 * emitted so far is lost to the client. 8.7 lets a reconnecting client
 * REPLAY the run's frames from where it left off (the monotonic `id:`
 * shipped in 8.6a is the Last-Event-ID cursor).
 *
 * This module is the durable tee: every frame the SSE writer emits is also
 * appended to a Redis Stream keyed by the TURN (runId + roundId), and the
 * resume route reads that turn's stream back. It is the single source the reconnecting client reads from — the
 * producer's socket and the reader's socket are fully decoupled via Redis.
 *
 * One stream per turn, not per chat: each turn's writer numbers its frames
 * from 1, so a chat-wide stream held several turns under the same ids and a
 * resume replayed an older turn's answer into the new one (defect B, 4 Nov
 * 2026). A turn's stream holds only that turn's frames, so a replay can only
 * ever serve the turn being resumed.
 *
 * Design constraints:
 *   - BEST-EFFORT / FAIL-SOFT. Resume is a nicety, never a correctness
 *     dependency. `append` is fire-and-forget (never awaited on the hot
 *     path — a synchronous XADD per `text_delta` would couple stream
 *     latency to Redis RTT and could starve the 8.6a backpressure gate)
 *     and swallows errors; the readers return safe-empty on any error. A
 *     Redis outage degrades resume to "unavailable", never breaks the live
 *     run.
 *   - GATED. Active only when a Redis client is present AND MOE_SSE_RESUME
 *     is on. Off → every method is an inert no-op and the live path is
 *     byte-for-byte unchanged (no dormant behavior).
 *   - BILLING-NEUTRAL. This store only mirrors frames the run already
 *     emitted (and already billed). Replay / tail-follow re-send them; they
 *     never re-enter the orchestrator loop, run_skill, or any debit.
 *
 * 8.7a shipped buffered replay (XRANGE the stored frames after the cursor,
 * then close). 8.7b-2 adds `tailFollow` (XREAD BLOCK on a DEDICATED
 * connection) so a reader that catches up to an IN-FLIGHT run keeps
 * streaming new frames through to the terminal frame — the producer side
 * (grace keep-alive, 8.7b-1) keeps generating after its own socket drops,
 * so there is now something live to tail.
 */

import type { Redis } from "ioredis";
import { tailCommandTimeoutMs } from "./redis-timeouts.js";
import { MISSING_KEY_ERROR } from "@simplesurface/shared";

/** Keyspace prefix (mirrors cost-caps' `blitz-cap:` / rate-limit's `blitz-rl:`). */
const STREAM_PREFIX = "blitz-sse:";

/**
 * Approximate per-turn frame cap. A long research turn can emit thousands of
 * `text_delta` frames; `MAXLEN ~` lets Redis trim cheaply (radix-node
 * granularity) so a single turn's stream can't grow unbounded. 10k frames is
 * generous headroom over a typical turn while bounding memory.
 */
const DEFAULT_MAXLEN = 10_000;

/**
 * TTL (seconds) refreshed on every append. A turn is resumable for up to an
 * hour after its last frame; after that its stream self-expires so finished
 * and abandoned turns don't accumulate in Memorystore. Mirrors cost-caps' bounded-TTL
 * pattern (48h there; 1h here — resume is a live-session affordance, not an
 * archive).
 */
const DEFAULT_TTL_SECONDS = 3600;

/** XREAD BLOCK window (ms). Doubles as the tail's keep-alive cadence (one `onIdle` per timeout). */
const DEFAULT_TAIL_BLOCK_MS = 15_000;
/** Max frames pulled per XREAD; a burst beyond this drains on the next (instant) read. */
const DEFAULT_TAIL_COUNT = 64;
/**
 * Crashed-producer backstop: stop tailing after this much CONTINUOUS silence
 * (no new frames). Graceful termination is handled by the terminal frame, and
 * a client disconnect aborts the tail; this only bounds the pathological case
 * where the producer process died WITHOUT emitting a terminal frame (e.g. a
 * hard SIGKILL on scale-in), so the reader can't tail an already-dead run
 * forever holding a Redis connection. Generous so a legitimately slow round
 * (a long tool call / thinking phase that tees no frame) never trips it.
 */
const DEFAULT_TAIL_MAX_IDLE_MS = 180_000;

/**
 * Frames after which the orchestrator's stream ENDS (see orchestrator.ts:
 * `run:completed` → finalizeRun(completed); `run:errored` and `missing_key`
 * → finalizeRun(errored/aborted); each followed by `reply.raw.end()`). A
 * reader that observes one of these has the complete run and stops tailing.
 * Kept here as the single authority so tail-follow termination tracks
 * producer emission. `missing_key` is sourced from @simplesurface/shared (its
 * canonical home); the two `run:*` literals are inline in the orchestrator.
 */
const TERMINAL_EVENT_TYPES = new Set<string>(["run:completed", "run:errored", MISSING_KEY_ERROR]);

/** One stored frame: the monotonic event id + the JSON `data:` payload. */
export interface BufferedFrame {
  seq: number;
  dataJson: string;
}

/** Options for {@link SseEventStore.tailFollow}. */
export interface TailFollowOpts {
  /** Called per live frame, in order. Awaited so the caller can apply backpressure. */
  onFrame: (frame: BufferedFrame) => void | Promise<void>;
  /** Called on each BLOCK timeout (no new frames) — the keep-alive heartbeat hook. */
  onIdle?: () => void | Promise<void>;
  /** Aborts the tail (e.g. the reader's socket dropped); disconnects the blocking conn. */
  signal?: AbortSignal;
  /** XREAD BLOCK window (ms). Default 15s. */
  blockMs?: number;
  /** Max frames per XREAD. Default 64. */
  count?: number;
  /** Continuous-silence backstop (ms) for a crashed producer. Default 3 min. */
  maxIdleMs?: number;
}

export interface SseEventStore {
  /** True when resume is active (Redis present AND MOE_SSE_RESUME on). */
  readonly enabled: boolean;
  /**
   * Fire-and-forget: append one already-emitted frame to its turn's stream.
   * Never awaited on the hot path; never throws; swallows Redis errors.
   */
  append(runId: string, roundId: string, seq: number, dataJson: string): void;
  /**
   * The turn's buffered frames with `seq > afterSeq` (emission order) PLUS the native
   * Redis stream id of the LAST physical entry — the cursor `tailFollow`
   * continues from so there is no gap and no re-read across the replay→tail
   * seam. `cursor` is the last entry's id, `"0"` when the stream is empty
   * (tail from the start), or `null` when disabled / Redis errored (caller
   * must NOT tail — fail soft to buffered-only, as in 8.7a).
   */
  readBufferedWithCursor(
    runId: string,
    roundId: string,
    afterSeq: number
  ): Promise<{ frames: BufferedFrame[]; cursor: string | null }>;
  /**
   * Block-follow the turn's stream from `fromCursor` (a native stream id, or
   * `"0"` for the start), delivering each new frame to `onFrame` until a
   * terminal frame is seen, the signal aborts, an unexpected Redis error, or
   * the crashed-producer idle backstop fires. Uses a DEDICATED connection
   * (`redis.duplicate()`, connected before the first XREAD) because XREAD
   * BLOCK monopolizes its socket; the connection is always released in
   * `finally`. Inert no-op when disabled.
   */
  tailFollow(
    runId: string,
    roundId: string,
    fromCursor: string,
    opts: TailFollowOpts
  ): Promise<void>;
}

interface MinimalLogger {
  warn?: (obj: unknown, msg?: string) => void;
}

/** Resume is on only when a Redis client exists AND the flag is set. */
export function isResumeEnabled(redis: Redis | null | undefined): boolean {
  return !!redis && process.env.MOE_SSE_RESUME === "1";
}

/** The one stream of a turn: `blitz-sse:<runId>:<roundId>`. */
export function streamKeyForTurn(runId: string, roundId: string): string {
  return `${STREAM_PREFIX}${runId}:${roundId}`;
}

/**
 * True when a stored frame's `data:` JSON is a run-terminal event. Parse-safe:
 * a malformed payload is treated as non-terminal (the idle backstop is the
 * fallback), so a single bad frame can never strand a tail by looking
 * terminal nor by hiding a real terminal.
 */
export function isTerminalFrame(dataJson: string): boolean {
  try {
    const type = (JSON.parse(dataJson) as { type?: unknown }).type;
    return typeof type === "string" && TERMINAL_EVENT_TYPES.has(type);
  } catch {
    return false;
  }
}

function fieldsToObject(fields: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) {
    out[fields[i] as string] = fields[i + 1] as string;
  }
  return out;
}

export function createSseEventStore(
  redis: Redis | null | undefined,
  opts: { maxLen?: number; ttlSeconds?: number; logger?: MinimalLogger } = {}
): SseEventStore {
  const enabled = isResumeEnabled(redis);
  const maxLen = opts.maxLen ?? DEFAULT_MAXLEN;
  const ttlSeconds = opts.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const logger = opts.logger;

  return {
    enabled,

    append(runId: string, roundId: string, seq: number, dataJson: string): void {
      if (!enabled || !redis) return;
      const key = streamKeyForTurn(runId, roundId);
      // Pipeline XADD (approx-trim) + EXPIRE so each frame refreshes the
      // resume window. Fire-and-forget: NOT awaited (hot path), errors
      // swallowed (resume must never break the live stream).
      redis
        .multi()
        .xadd(key, "MAXLEN", "~", maxLen, "*", "seq", String(seq), "data", dataJson)
        .expire(key, ttlSeconds)
        .exec()
        .catch((err: unknown) => {
          logger?.warn?.({ err, runId }, "sse-event-store: append failed (resume degraded)");
        });
    },

    async readBufferedWithCursor(
      runId: string,
      roundId: string,
      afterSeq: number
    ): Promise<{ frames: BufferedFrame[]; cursor: string | null }> {
      // cursor null = "do not tail" (disabled / Redis error → fall back to
      // buffered-only behavior; never re-read the whole stream on a transient
      // error). cursor "0" = empty stream → tail from the start.
      if (!enabled || !redis) return { frames: [], cursor: null };
      const key = streamKeyForTurn(runId, roundId);
      try {
        // XRANGE the whole stream (bounded by MAXLEN). Entry shape:
        // [streamId, ["seq", "<n>", "data", "<json>"]].
        const entries = (await redis.xrange(key, "-", "+")) as Array<[string, string[]]>;
        const frames: BufferedFrame[] = [];
        // Tail from the LAST PHYSICAL entry (not the last seq-filtered one) so
        // XREAD doesn't re-deliver entries we already passed over by cursor.
        let cursor = "0";
        for (const [streamId, fields] of entries) {
          cursor = streamId;
          const map = fieldsToObject(fields);
          const seq = Number(map.seq);
          // Strictly-after-cursor + well-formed only. The reader (and the
          // client) treat seq as the authoritative Last-Event-ID.
          if (!Number.isFinite(seq) || seq <= afterSeq) continue;
          if (typeof map.data !== "string") continue;
          frames.push({ seq, dataJson: map.data });
        }
        return { frames, cursor };
      } catch (err) {
        logger?.warn?.({ err, runId }, "sse-event-store: readBuffered failed (resume degraded)");
        return { frames: [], cursor: null };
      }
    },

    async tailFollow(
      runId: string,
      roundId: string,
      fromCursor: string,
      tailOpts: TailFollowOpts
    ): Promise<void> {
      const { onFrame, onIdle, signal } = tailOpts;
      const blockMs = tailOpts.blockMs ?? DEFAULT_TAIL_BLOCK_MS;
      const count = tailOpts.count ?? DEFAULT_TAIL_COUNT;
      const maxIdleMs = tailOpts.maxIdleMs ?? DEFAULT_TAIL_MAX_IDLE_MS;
      if (!enabled || !redis || signal?.aborted) return;

      const key = streamKeyForTurn(runId, roundId);
      let cursor = fromCursor;
      let idleMs = 0;

      // Dedicated blocking connection: XREAD BLOCK monopolizes its socket, so
      // it must never run on the shared command client. duplicate() inherits
      // the same connection options (host/TLS/auth/db) — including the shared
      // client's `enableOfflineQueue:false`, so a command sent before the copy
      // is connected is rejected outright. Open it lazily and await the
      // connection below before the first XREAD. It would also inherit the shared client's command timeout, which
      // is shorter than the BLOCK window and would cut every tail: this connection gets the window plus a margin.
      const sub = redis.duplicate({
        lazyConnect: true,
        commandTimeout: tailCommandTimeoutMs(blockMs),
      });
      // Connection errors surface through the awaited connect()/xread() below;
      // the listener only stops ioredis printing them as unhandled events.
      sub.on("error", () => {});
      // Prompt abort: a manual disconnect rejects the in-flight blocking XREAD
      // so a reader's socket-close stops the tail immediately instead of
      // waiting out blockMs (ioredis rejects pending commands on disconnect).
      const onAbort = (): void => {
        try {
          sub.disconnect();
        } catch {
          /* already closing */
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        try {
          await sub.connect();
        } catch (err) {
          if (!signal?.aborted) {
            logger?.warn?.(
              { err, runId },
              "sse-event-store: tailFollow connect failed (resume degraded)"
            );
          }
          return; // fail-soft; the finally still releases the connection
        }
        while (!signal?.aborted) {
          let res: Array<[string, Array<[string, string[]]>]> | null;
          try {
            // ioredis' xread overloads don't admit positional BLOCK/COUNT in a
            // way tsc can resolve; call through a permissive signature.
            const xread = sub.xread.bind(sub) as (
              ...args: Array<string | number>
            ) => Promise<unknown>;
            res = (await xread("BLOCK", blockMs, "COUNT", count, "STREAMS", key, cursor)) as Array<
              [string, Array<[string, string[]]>]
            > | null;
          } catch (err) {
            if (signal?.aborted) break; // expected: we disconnected on abort
            logger?.warn?.(
              { err, runId },
              "sse-event-store: tailFollow XREAD failed (resume degraded)"
            );
            break; // fail-soft: stop tailing on an unexpected Redis error
          }

          if (!res || res.length === 0) {
            // BLOCK timed out with no new frames. Tick the keep-alive + the
            // crashed-producer stall backstop.
            idleMs += blockMs;
            if (idleMs >= maxIdleMs) break;
            await onIdle?.();
            continue;
          }

          idleMs = 0; // live frames → reset the silence backstop
          const entries = res[0]?.[1] ?? [];
          let terminal = false;
          for (const [streamId, fields] of entries) {
            cursor = streamId; // advance the tail cursor past this entry
            const map = fieldsToObject(fields);
            const seq = Number(map.seq);
            if (!Number.isFinite(seq) || typeof map.data !== "string") continue;
            await onFrame({ seq, dataJson: map.data });
            if (isTerminalFrame(map.data)) {
              terminal = true;
              break;
            }
          }
          if (terminal) break; // streamed through to the run's terminal frame
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
        // Release the dedicated connection. quit() is graceful (the normal
        // terminal-frame exit); on the abort path it's already disconnected,
        // so fall back to a (no-op) disconnect.
        try {
          await sub.quit();
        } catch {
          try {
            sub.disconnect();
          } catch {
            /* already closed */
          }
        }
      }
    },
  };
}
