/**
 * #19 — shared retry + structured-alert wrapper for metering writes.
 *
 * Every metering write (`recordUsageEvent`, `recordAndSettleStandaloneUsage`,
 * `settleStandaloneUsageBatch`) happens AFTER the paid provider call already
 * completed — the money's already spent, so a write failure can never block
 * the (already-sent or already-committed) response. That best-effort shape
 * is correct and stays unchanged here. The gap this closes: before #19, each
 * of the 7 call sites caught its own failure and logged its own bespoke
 * message, with no retry and no shared event name — so a transient DB blip
 * meant a real provider cost was recorded NOWHERE (not even as an orphan row
 * for the settlement reconciler, #9, to later find) and nothing was watching
 * for it happening at all.
 *
 * Fix, sized per CPO ruling (2026-07-16) — "alert-first as the frame, plus
 * exactly one cheap retry, nothing heavier":
 *   1. One retry, short fixed backoff, same call (same idempotency key where
 *      applicable) — safe to repeat by construction: `recordUsageEvent`
 *      upserts via `onConflictDoNothing` on the idempotency key + re-select
 *      fallback; `recordAndSettleStandaloneUsage` checks `settledLedgerId`
 *      before debiting; `settleUsageForRun` / `settleStandaloneUsageBatch`
 *      claim under `FOR UPDATE` inside one transaction that fully rolls back
 *      on failure. None of these can double-record or double-charge on a
 *      retry of the identical call.
 *   2. If the retry ALSO fails, log exactly ONE structured event —
 *      `moe.metering.write_failed` — instead of 7 divergent messages, so one
 *      log-based metric (`deploy/monitoring/metering-write-failed-alert.yaml`)
 *      covers every site.
 *   3. Explicitly NOT durability: a write that fails twice is still lost
 *      forever. No retry queue, no persistent buffer, no second reconciler —
 *      the alert makes the loss known and bounded, not recovered. See
 *      `docs/runbooks/metering-write-failures.md`.
 */

interface MinimalLogger {
  warn?: (obj: unknown, msg?: string) => void;
  error?: (obj: unknown, msg?: string) => void;
}

/** Short enough not to noticeably stall a moe_run round or an already-sent
 *  response's background work; long enough to ride out a connection-pool
 *  blip. CPO-ruled default (2026-07-16) — no reported objection to using it
 *  as the ship value. */
export const METERING_RETRY_BACKOFF_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface MeteringWriteContext {
  /** Which of the 7 call sites this is — the thing a human reading the
   *  alert needs first. Free text, not an enum: new sites just pick a name. */
  site: string;
  operation: string;
  providerCostUsd?: number;
  idempotencyKey?: string;
  runId?: string | null;
  workspaceId?: string | null;
}

/**
 * Run `fn` once; on failure, wait `backoffMs` and run it exactly once more.
 * If the retry also fails, log the unified `moe.metering.write_failed` event
 * and return `null` — the caller's existing "swallow and continue" behavior,
 * now with a retry and a real alert signal instead of a silent bespoke log
 * line. `backoffMs` is a parameter (not hardcoded) purely so tests can pass
 * `0` and run instantly; production call sites should omit it and take the
 * default.
 */
export async function withMeteringRetry<T>(
  fn: () => Promise<T>,
  context: MeteringWriteContext,
  logger: MinimalLogger,
  backoffMs: number = METERING_RETRY_BACKOFF_MS
): Promise<T | null> {
  try {
    return await fn();
  } catch (firstErr) {
    if (backoffMs > 0) await sleep(backoffMs);
    try {
      return await fn();
    } catch (secondErr) {
      logger.error?.(
        {
          event: "moe.metering.write_failed",
          ...context,
          err: secondErr,
          firstErr: firstErr instanceof Error ? firstErr.message : String(firstErr),
        },
        "metering write failed after retry — spend permanently unrecorded, no row exists"
      );
      return null;
    }
  }
}
