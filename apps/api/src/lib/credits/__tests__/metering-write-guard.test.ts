/**
 * withMeteringRetry (#19).
 *
 * Every metering write is best-effort by necessity (the paid provider call
 * already happened), but before #19 a transient write failure meant the
 * spend was recorded NOWHERE — no row, nothing for the settlement
 * reconciler (#9) to later find, and no alert signal (7 call sites, 7
 * bespoke log messages, zero monitoring). These specs pin the fix, sized
 * per CPO ruling 2026-07-16 ("alert-first as the frame, plus exactly one
 * cheap retry, nothing heavier"):
 *   1. a first-try success never retries or logs;
 *   2. a fail-then-succeed retry recovers silently (no alert — the write
 *      landed, nothing to page on);
 *   3. a fail-then-fail exhausts exactly one retry, then logs exactly ONE
 *      structured `moe.metering.write_failed` event (not the site's own
 *      bespoke message) carrying both the retry error and the original;
 *   4. the backoff between attempts is honored (skippable via the
 *      `backoffMs` param so tests run instantly).
 */
import { describe, expect, it, vi } from "vitest";
import { METERING_RETRY_BACKOFF_MS, withMeteringRetry } from "../metering-write-guard.js";

function makeLogger() {
  return { warn: vi.fn(), error: vi.fn() };
}

const baseContext = {
  site: "test.site",
  operation: "test.op",
  providerCostUsd: 0.05,
  idempotencyKey: "test:abc123",
};

describe("withMeteringRetry", () => {
  it("a first-try success returns the result and never retries or logs", async () => {
    const fn = vi.fn().mockResolvedValue({ ledgerId: "ledger-1" });
    const logger = makeLogger();

    const result = await withMeteringRetry(fn, baseContext, logger, 0);

    expect(result).toEqual({ ledgerId: "ledger-1" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("a fail-then-succeed retry recovers the write with no alert", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce({ ledgerId: "ledger-2" });
    const logger = makeLogger();

    const result = await withMeteringRetry(fn, baseContext, logger, 0);

    expect(result).toEqual({ ledgerId: "ledger-2" });
    expect(fn).toHaveBeenCalledTimes(2);
    // The write landed on retry — nothing lost, nothing to page on.
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("a fail-then-fail exhausts one retry and logs ONE unified structured event", async () => {
    const firstErr = new Error("connection reset");
    const secondErr = new Error("connection reset again");
    const fn = vi.fn().mockRejectedValueOnce(firstErr).mockRejectedValueOnce(secondErr);
    const logger = makeLogger();

    const result = await withMeteringRetry(fn, baseContext, logger, 0);

    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
    const [payload, message] = logger.error.mock.calls[0] as [Record<string, unknown>, string];
    expect(payload).toMatchObject({
      event: "moe.metering.write_failed",
      site: baseContext.site,
      operation: baseContext.operation,
      providerCostUsd: baseContext.providerCostUsd,
      idempotencyKey: baseContext.idempotencyKey,
      err: secondErr,
      firstErr: "connection reset",
    });
    expect(message).toMatch(/permanently unrecorded/);
  });

  it("honors the backoff between attempts (default export value)", async () => {
    expect(METERING_RETRY_BACKOFF_MS).toBeGreaterThan(0);

    vi.useFakeTimers();
    try {
      const fn = vi
        .fn()
        .mockRejectedValueOnce(new Error("blip"))
        .mockResolvedValueOnce({ ledgerId: "ledger-3" });
      const logger = makeLogger();

      const promise = withMeteringRetry(fn, baseContext, logger);
      // First attempt has failed and we're now waiting out the backoff —
      // the retry must NOT have fired yet.
      await vi.advanceTimersByTimeAsync(METERING_RETRY_BACKOFF_MS - 1);
      expect(fn).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      const result = await promise;

      expect(result).toEqual({ ledgerId: "ledger-3" });
      expect(fn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a logger missing .error (MinimalLogger contract) never throws on final failure", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("down"));
    const result = await withMeteringRetry(fn, baseContext, {}, 0);
    expect(result).toBeNull();
  });
});
