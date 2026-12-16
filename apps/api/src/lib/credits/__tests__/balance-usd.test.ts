import { describe, expect, it } from "vitest";
import { netBalanceUsd } from "../balance-usd.js";

describe("netBalanceUsd: a balance in dollars, net of the part of a credit the ledger carries", () => {
  it("takes the carried part off the whole balance, to the cent", () => {
    // 19 whole credits, 0.2 of one carried: $1.88, never $1.90 (and never 1.8800000000000001).
    expect(netBalanceUsd({ balance: 19, bundle: 4, topup: 15, pending: 0.2 }, 0.1)).toEqual({
      balanceUsd: 1.88,
      bundleUsd: 0.38,
      topupUsd: 1.5,
    });
  });

  it("takes it off the bundle first, then the top-ups, as a debit draws", () => {
    // Nothing left in the bundle: the top-ups carry it.
    expect(netBalanceUsd({ balance: 10, bundle: 0, topup: 10, pending: 0.5 }, 0.1)).toEqual({
      balanceUsd: 0.95,
      bundleUsd: 0,
      topupUsd: 0.95,
    });
    // A bundle smaller than what is carried: the bundle to zero, the rest off the top-ups.
    expect(netBalanceUsd({ balance: 10.3, bundle: 0.3, topup: 10, pending: 0.5 }, 0.1)).toEqual({
      balanceUsd: 0.98,
      bundleUsd: 0,
      topupUsd: 0.98,
    });
  });

  it("an account over: the bundle holds the overdraft, the balance reads below zero", () => {
    // The screens show $0.00 with the overage apart (web credit-balance-display.ts).
    expect(netBalanceUsd({ balance: -1, bundle: -1, topup: 0, pending: 0.5 }, 0.1)).toEqual({
      balanceUsd: -0.15,
      bundleUsd: -0.15,
      topupUsd: 0,
    });
    // An overdrawn bundle never takes more off the top-ups than is carried.
    const over = netBalanceUsd({ balance: 8, bundle: -2, topup: 10, pending: 0.5 }, 0.1);
    expect(over).toEqual({ balanceUsd: 0.75, bundleUsd: -0.2, topupUsd: 0.95 });
  });

  it("nothing carried, or nonsense carried: whole credits at the credit's value", () => {
    expect(netBalanceUsd({ balance: 38, bundle: 38, topup: 0, pending: 0 }, 0.1).balanceUsd).toBe(
      3.8
    );
    expect(
      netBalanceUsd({ balance: 38, bundle: 38, topup: 0, pending: Number.NaN }, 0.1).balanceUsd
    ).toBe(3.8);
  });
});
