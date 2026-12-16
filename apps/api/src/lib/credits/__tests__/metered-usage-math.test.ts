import { describe, expect, it } from "vitest";
import { donePriceUsd, floorCreditFraction } from "../metered-usage-math.js";

describe("floorCreditFraction", () => {
  it("floors a genuine fraction below one credit to zero, carrying it whole", () => {
    const result = floorCreditFraction(0.6);
    expect(result.creditsCharged).toBe(0);
    expect(result.remainder).toBeCloseTo(0.6, 9);
  });

  it("floors a genuine fraction above one credit, carrying the leftover", () => {
    const result = floorCreditFraction(1.2);
    expect(result.creditsCharged).toBe(1);
    expect(result.remainder).toBeCloseTo(0.2, 9);
  });

  /**
   * 2026-09-04 — caught in CI, not locally (no Docker means the
   * DB-gated settlement suites never ran on this machine before push).
   * `0.3 / 0.1 === 2.9999999999999996` in JS, not `3`. `Math.ceil`
   * forgave that undershoot by rounding up regardless; a bare
   * `Math.floor` does not, and silently shaved a whole credit off an
   * exact-multiple settlement (`settleUsageForRun`'s "3 credits"
   * turn-1 test went to 2 credits before this guard existed).
   */
  it("does not lose a whole credit to floating-point division error (0.3 / 0.1 !== 3 in IEEE-754)", () => {
    const fpUndershoot = 0.3 / 0.1;
    expect(fpUndershoot).not.toBe(3); // documents the JS quirk itself
    expect(fpUndershoot).toBeLessThan(3);

    const result = floorCreditFraction(fpUndershoot);
    expect(result.creditsCharged).toBe(3);
    expect(result.remainder).toBeCloseTo(0, 9);
  });

  it("clamps the remainder to a non-negative value even when the epsilon nudge overshoots the floor", () => {
    // due is JUST under 3 (FP noise); creditsCharged becomes 3 via the
    // epsilon, which makes the naive `due - creditsCharged` a tiny
    // NEGATIVE number. The remainder must never go negative — a
    // negative `pending_credit_fraction` would corrupt every
    // subsequent settlement on the account.
    const result = floorCreditFraction(2.9999999999999996);
    expect(result.creditsCharged).toBe(3);
    expect(result.remainder).toBeGreaterThanOrEqual(0);
  });

  it("does not let the epsilon manufacture an extra credit from a genuine near-integer fraction", () => {
    // 0.999999 credits is a REAL amount just under a full credit — the
    // epsilon (1e-9) must not be large enough to round this up to 1.
    const result = floorCreditFraction(0.999999);
    expect(result.creditsCharged).toBe(0);
    expect(result.remainder).toBeCloseTo(0.999999, 6);
  });

  it("carries an account's remainder across two settlements to the same total a single combined settlement would produce", () => {
    const first = floorCreditFraction(0 + 0.6);
    const second = floorCreditFraction(first.remainder + 0.6);
    const combined = floorCreditFraction(0.6 + 0.6);

    expect(first.creditsCharged + second.creditsCharged).toBe(combined.creditsCharged);
    expect(second.remainder).toBeCloseTo(combined.remainder, 9);
  });
});

describe("donePriceUsd (the done line's figure, from the turn's metered events)", () => {
  const policy = { marginPct: 20, creditValueUsd: 0.1 };
  it("metered: what was charged, as recorded", () => {
    expect(
      donePriceUsd({ providerCostUsd: 0.011, customerCostUsd: 0.0132 }, { charged: true, policy })
    ).toBe(0.0132);
  });

  it("unmetered: the provider cost through the same pricing, never the in-memory estimate", () => {
    expect(
      donePriceUsd({ providerCostUsd: 0.011, customerCostUsd: 0 }, { charged: false, policy })
    ).toBe(0.0132);
  });

  it("nothing recorded: zero", () => {
    expect(
      donePriceUsd({ providerCostUsd: 0, customerCostUsd: 0 }, { charged: true, policy })
    ).toBe(0);
  });
});
