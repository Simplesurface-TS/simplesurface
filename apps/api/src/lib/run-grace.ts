/**
 * Run grace-period coordination (Inc 8.7b — grace-period keep-alive).
 *
 * 8.7a buffers a run's SSE frames to Redis so a reconnecting client can
 * REPLAY them. But today a socket drop ABORTS generation (request.signal),
 * so the buffer is only ever the partial answer-so-far. 8.7b lets the run
 * KEEP GENERATING after the socket drops, for a grace window, so a reconnect
 * resumes the COMPLETE answer — then aborts if nobody comes back.
 *
 * The hard part is that all coordination must be CROSS-INSTANCE: Cloud Run
 * runs min=1/max=10, so the reconnect (and the explicit cancel) can land on a
 * different instance than the one generating. We coordinate through plain
 * Redis KEYS — never pub/sub — because the producer is a long-lived loop that
 * POLLS at its own cadence: a key is observable whenever the producer next
 * looks, whereas a pub/sub message is lost if no subscriber is connected at
 * publish time. The failure mode of a missed poll (wait the full grace, then
 * abort — degrades SAFE) is strictly better than a missed message (abort a
 * live reconnect — degrades WRONG). This mirrors the codebase's fail-soft
 * key/stream posture (cost-caps, sse-event-store) and the cross-instance
 * upgrade that skill-run-aborts.ts defers to "LISTEN/NOTIFY Sprint 18+".
 *
 * Three independent cross-instance signals, all keys under the same
 * `blitz-sse-*:<runId>` namespace as the event stream (so eviction matches):
 *   - WATCH  (`blitz-sse-watch:<runId>`)  — a reconnected reader's heartbeat
 *     (short TTL, refreshed). Producer GETs it to know "someone is back".
 *   - CANCEL (`blitz-sse-cancel:<runId>:<roundId>`) — an explicit fast-cancel
 *     request for ONE turn. Producer GETs it in its cancel and grace polls →
 *     aborts. Keyed by round like FINAL below (review of PR #915): runId is the
 *     chat's stable id, so a runId-only key had to be cleared at each turn's
 *     start, and the turn sent right after a Stop cleared the stopped turn's
 *     cancel before that turn saw it. A round's key names only that round, so
 *     nothing is ever cleared.
 *   - FINAL  (`blitz-sse-final:<runId>:<roundId>`) — a SET NX claim guarding
 *     the once-only finalize of ONE ROUND against a pathological zombie
 *     duplicate producer after scale-in. The PRIMARY once-only guarantee is
 *     structural (one producer, mutually-exclusive try/catch arms); this is
 *     the backstop.
 *
 *     Keyed by (runId, roundId), NOT runId alone (issue #9 fix). runId is the
 *     STABLE conversation id spanning every round of a multi-turn session; a
 *     runId-only key claimed by round 1 stays claimed for the key's whole TTL,
 *     silently blocking finalizeRun (and the settlement call gated behind it)
 *     for every later round of the SAME conversation. roundId scopes the
 *     claim to exactly the execution it's meant to guard — the only thing two
 *     zombie producers can ever race over is the SAME round, so keying by
 *     round can't under- or over-protect relative to runId-only keying, and
 *     it needs no explicit reset step (a `clearFinalize`-at-turn-start
 *     alternative was considered and rejected: MOE_SSE_GRACE_MS means a prior
 *     round's finalize can still be in flight when the next round starts, so
 *     a clear-then-late-claim race could clobber a later round's terminal
 *     state with an earlier round's stale write).
 *
 * Gated + fail-soft like sse-event-store: every method no-ops / returns the
 * SAFE default when resume is off (no Redis or MOE_SSE_RESUME unset) or on a
 * thrown Redis error. Safe defaults are chosen so a Redis hiccup never aborts
 * a live reconnect and never blocks the single-producer finalize fast path:
 *   - isReaderPresent / isCancelled → false  (don't abort on a missed read;
 *     only the hard grace timeout aborts);
 *   - claimFinalize → true            (when off / on error, let the structural
 *     single producer finalize as it does today — never block it).
 */

import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { isResumeEnabled } from "./sse-event-store.js";

const WATCH_PREFIX = "blitz-sse-watch:";
const CANCEL_PREFIX = "blitz-sse-cancel:";
const FINAL_PREFIX = "blitz-sse-final:";

/**
 * Cancel + finalize keys live as long as the event stream (sse-event-store's
 * 1h TTL) so a late cancel / cross-instance finalize claim is still
 * observable for the life of a resumable run.
 */
const CANCEL_TTL_SECONDS = 3600;
const FINAL_TTL_SECONDS = 3600;

/** One turn's cancel key: the chat's id and the turn's round id. */
export const cancelKey = (runId: string, roundId: string): string =>
  CANCEL_PREFIX + runId + ":" + roundId;

/** A per-process id, only for FINAL-claim observability (the boolean win is what matters). */
const INSTANCE_ID = `api-${randomUUID()}`;

interface MinimalLogger {
  warn?: (obj: unknown, msg?: string) => void;
}

export interface RunGrace {
  /** True when grace keep-alive is active (Redis present AND MOE_SSE_RESUME on). */
  readonly enabled: boolean;
  /** Reader heartbeat: a reconnected client is watching this run (SET watch EX ttl). */
  markReader(runId: string, token: string, ttlSeconds: number): Promise<void>;
  /** Reader gone: drop its watch key (DEL). The short TTL self-heals if this is missed. */
  clearReader(runId: string): Promise<void>;
  /** Is a reconnected reader currently watching? (GET watch). Safe default false. */
  isReaderPresent(runId: string): Promise<boolean>;
  /** Has an explicit fast-cancel been requested for this turn? (GET cancel). Safe default false. */
  isCancelled(runId: string, roundId: string): Promise<boolean>;
  /**
   * Request an explicit fast-cancel of one turn, cross-instance (SET cancel EX). True when the key was set; false when
   * grace is off or Redis failed, so the cancel route knows whether this layer reached the producer.
   */
  requestCancel(runId: string, roundId: string): Promise<boolean>;
  /**
   * Claim the right to finalize this ROUND (SET final NX, keyed by runId+
   * roundId — issue #9). Returns true iff WE won the claim — i.e. may run
   * finalizeRun for this round. Returns true when disabled / on error so the
   * structural single-producer path is never blocked. Callers MUST pass the
   * round's own roundId, not just runId — runId alone is the STABLE
   * conversation id and would silently block every round after the first.
   */
  claimFinalize(runId: string, roundId: string): Promise<boolean>;
}

export function createRunGrace(
  redis: Redis | null | undefined,
  opts: { logger?: MinimalLogger } = {}
): RunGrace {
  const enabled = isResumeEnabled(redis);
  const logger = opts.logger;

  const warn = (err: unknown, runId: string, op: string): void => {
    logger?.warn?.({ err, runId, op }, "run-grace: Redis op failed (grace degraded)");
  };

  return {
    enabled,

    async markReader(runId: string, token: string, ttlSeconds: number): Promise<void> {
      if (!enabled || !redis) return;
      try {
        await redis.set(WATCH_PREFIX + runId, token, "EX", ttlSeconds);
      } catch (err) {
        warn(err, runId, "markReader");
      }
    },

    async clearReader(runId: string): Promise<void> {
      if (!enabled || !redis) return;
      try {
        await redis.del(WATCH_PREFIX + runId);
      } catch (err) {
        warn(err, runId, "clearReader");
      }
    },

    async isReaderPresent(runId: string): Promise<boolean> {
      if (!enabled || !redis) return false;
      try {
        return (await redis.get(WATCH_PREFIX + runId)) !== null;
      } catch (err) {
        warn(err, runId, "isReaderPresent");
        return false; // safe: don't abort on a missed read; only the timeout aborts
      }
    },

    async isCancelled(runId: string, roundId: string): Promise<boolean> {
      if (!enabled || !redis) return false;
      try {
        return (await redis.get(cancelKey(runId, roundId))) !== null;
      } catch (err) {
        warn(err, runId, "isCancelled");
        return false; // safe: a missed cancel read just defers cancel to the next poll
      }
    },

    async requestCancel(runId: string, roundId: string): Promise<boolean> {
      if (!enabled || !redis) return false;
      try {
        await redis.set(cancelKey(runId, roundId), "1", "EX", CANCEL_TTL_SECONDS);
        return true;
      } catch (err) {
        warn(err, runId, "requestCancel");
        return false;
      }
    },

    async claimFinalize(runId: string, roundId: string): Promise<boolean> {
      // When off / on error, return TRUE: the structural single-producer path
      // must finalize exactly as it does today — never blocked by this lock.
      if (!enabled || !redis) return true;
      try {
        const res = await redis.set(
          FINAL_PREFIX + runId + ":" + roundId,
          INSTANCE_ID,
          "EX",
          FINAL_TTL_SECONDS,
          "NX"
        );
        return res === "OK";
      } catch (err) {
        warn(err, runId, "claimFinalize");
        return true; // fail-open: never block the (structurally exactly-once) finalize
      }
    },
  };
}
