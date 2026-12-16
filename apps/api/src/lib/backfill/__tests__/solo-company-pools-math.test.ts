/**
 * 11 Nov — the solo company-pool backfill's money, worked out exactly (pure; no database).
 * The DB-backed run is solo-company-pools.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  fractionToUnits,
  planPoolMove,
  shownCredits,
  unitsToFraction,
  type AccountMoney,
} from "../solo-company-pools.js";
import { netBalanceUsd } from "../../credits/balance-usd.js";

const money = (m: Partial<AccountMoney> & { bundle: number; topup: number }): AccountMoney => ({
  balance: m.bundle + m.topup,
  pending: "0.0000000000",
  hasPurchased: false,
  ...m,
});

/** What Billing shows, in dollars (balance-usd.ts), at 10 cents a credit. */
const shownUsd = (a: AccountMoney) =>
  netBalanceUsd(
    { balance: a.balance, bundle: a.bundle, topup: a.topup, pending: Number(a.pending) },
    0.1
  ).balanceUsd;

describe("carried fractions", () => {
  it("round-trip numeric(20,10) exactly", () => {
    for (const v of ["0", "0.0000000000", "0.1234567890", "0.9999999999", "0.5"]) {
      expect(unitsToFraction(fractionToUnits(v))).toBe(
        `0.${(v.split(".")[1] ?? "").padEnd(10, "0")}`
      );
    }
    expect(fractionToUnits("0.25") + fractionToUnits("0.75")).toBe(10_000_000_000);
  });
});

describe("planPoolMove", () => {
  it("the staging case: a $10 company pool and a 30¢ personal account become one $10.30 balance", () => {
    const pool = money({ bundle: 0, topup: 100, hasPurchased: true });
    const personal = money({ bundle: 3, topup: 0 });
    const move = planPoolMove(pool, personal);
    expect(move.credits).toBe(100);
    expect(move.carriedCreditTaken).toBe(0);
    expect(move.poolAfter).toMatchObject({
      balance: 0,
      bundle: 0,
      topup: 0,
      pending: "0.0000000000",
    });
    // Top-ups stay top-ups (never expire); the starting part stays the starting part.
    expect(move.personalAfter).toMatchObject({
      balance: 103,
      bundle: 3,
      topup: 100,
      hasPurchased: true,
    });
    expect(shownUsd(move.personalAfter)).toBe(10.3);
  });

  it("moves the exact amount shown, carried fractions included, when they stay under a credit", () => {
    const pool = money({ bundle: 0, topup: 57, pending: "0.4000000000" });
    const personal = money({ bundle: 2, topup: 1, pending: "0.3500000000" });
    const before = shownCredits(pool) + shownCredits(personal);
    const move = planPoolMove(pool, personal);
    expect(move.carriedCreditTaken).toBe(0);
    expect(move.personalAfter).toMatchObject({ balance: 60, pending: "0.7500000000" });
    expect(shownCredits(move.personalAfter)).toBeCloseTo(before, 10);
    expect(shownCredits(move.poolAfter)).toBe(0);
    expect(shownUsd(move.personalAfter)).toBeCloseTo(shownUsd(pool) + shownUsd(personal), 6);
  });

  it("takes a whole credit when the two carried fractions make one, so the shown amount still matches", () => {
    const pool = money({ bundle: 0, topup: 57, pending: "0.6000000000" });
    const personal = money({ bundle: 2, topup: 1, pending: "0.7000000000" });
    const before = shownCredits(pool) + shownCredits(personal);
    const move = planPoolMove(pool, personal);
    expect(move.credits).toBe(57);
    expect(move.carriedCreditTaken).toBe(1);
    // 3 + 57 − 1 whole credits, carrying 0.3: shows 58.7, exactly 2.3 + 56.4, the sum before.
    expect(move.personalAfter).toMatchObject({ balance: 59, pending: "0.3000000000" });
    // The carried credit comes off the starting part first, as a debit would.
    expect(move.personalAfter).toMatchObject({ bundle: 1, topup: 58 });
    expect(shownCredits(move.personalAfter)).toBeCloseTo(before, 10);
    expect(shownUsd(move.personalAfter)).toBeCloseTo(shownUsd(pool) + shownUsd(personal), 6);
  });

  it("the ledger rows balance: what leaves the pool is what arrives, the carry is its own row", () => {
    const pool = money({ bundle: 0, topup: 45, pending: "0.9000000000" });
    const personal = money({ bundle: 0, topup: 0, pending: "0.2000000000" });
    const move = planPoolMove(pool, personal);
    const fromRow = -move.credits;
    const toRow = move.credits;
    expect(fromRow + toRow).toBe(0);
    // balance_after on each side equals the account's balance: before + its rows.
    expect(pool.balance + fromRow).toBe(move.poolAfter.balance);
    expect(personal.balance + toRow - move.carriedCreditTaken).toBe(move.personalAfter.balance);
    // An account at $0 pays the carried credit from the top-ups (nothing in the starting part).
    expect(move.personalAfter).toMatchObject({ bundle: 0, topup: 44, balance: 44 });
  });

  it("a pending (never paid) pool moves nothing and is simply retired", () => {
    const move = planPoolMove(money({ bundle: 0, topup: 0 }), money({ bundle: 20, topup: 0 }));
    expect(move.credits).toBe(0);
    expect(move.pendingMoved).toBe("0.0000000000");
    expect(move.personalAfter).toMatchObject({ balance: 20, bundle: 20, topup: 0 });
  });

  it("refuses an overdrawn pool and buckets that don't add up (the run skips them before writing)", () => {
    expect(() =>
      planPoolMove(money({ bundle: -5, topup: 0 }), money({ bundle: 0, topup: 0 }))
    ).toThrow("pool_overdrawn");
    expect(() =>
      planPoolMove(
        { ...money({ bundle: 0, topup: 10 }), balance: 11 },
        money({ bundle: 0, topup: 0 })
      )
    ).toThrow("buckets_do_not_add_up");
  });
});
