/**
 * Credit balance display shape (E3, CEO eval sweep 2026-07-18).
 *
 * A running in-run turn is never cut off mid-token just because it
 * crosses the account's remaining balance — `debitAccountCredits`
 * (lib/credits/ledger.ts) deliberately lets the bundle bucket "absorb
 * the remainder (and any overdraft)", so `balanceCredits` can go
 * negative. That's accepted, deliberate product behavior, not a bug.
 *
 * There is no separate "debt"/invoice concept for that overdraft: the
 * NEXT credit grant — a monthly cycle reset (`provisionAccount`'s
 * `balance - bundle + newCredits`) or a top-up/admin grant (plain
 * `balance + credits`) — nets straight against whatever the balance
 * already is, negative or not. So "owed" framing would be inaccurate;
 * it just self-corrects on the next grant. The bug this fixes is purely
 * that the raw negative number was rendered unexplained ("-1 credits")
 * in both the sidebar chip and Settings → Billing.
 */

export interface BalanceDisplay {
  /** Never negative — the headline number shown to the user. */
  display: number;
  /** How far over, in the balance's own unit, or null when the account isn't over. */
  overage: number | null;
}

/**
 * A balance split into what is shown and how far over it is. In the balance's own unit: dollars on the chip, the
 * account menu and Billing (money M2, balanceUsd); the company pages still pass credits.
 */
export function formatBalanceDisplay(balance: number): BalanceDisplay {
  if (balance >= 0) return { display: balance, overage: null };
  return { display: 0, overage: -balance };
}

/** Said beside an overage (money M3: there are no estimates, so it names what happened). */
export const CREDIT_OVERAGE_EXPLANATION =
  "work that was already running finished past the balance — this is covered automatically when you next add funds, nothing to pay separately";
