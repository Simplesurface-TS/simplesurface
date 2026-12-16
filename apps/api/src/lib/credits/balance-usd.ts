/**
 * A balance in US dollars, net of what the ledger is carrying (money M2).
 *
 * The ledger debits whole credits and carries the rest of a charge as `pending_credit_fraction` (floor-and-carry,
 * metered-usage.ts settleAccountCreditFraction). That carried part is already spent: shown as whole credits alone,
 * the balance would move in 10¢ steps while every line says cents. So every balance on screen is
 * `(credits − carried) × the credit's value`, worked out here once. Nothing about a charge changes: this only reads.
 *
 * The carried part comes off the bundle first, then the top-ups, in the order a debit draws them (ledger.ts
 * debitAccountCredits), so the "starting / added" split adds up to the balance.
 */
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { creditAccounts } from "../../db/schema.js";

export interface BalanceUsd {
  /** The whole balance, net of what is carried. Below zero when the account is over. */
  balanceUsd: number;
  /** The plan's (or starting) part. */
  bundleUsd: number;
  /** What was added (top-ups). */
  topupUsd: number;
}

/** To the millionth of a dollar, the ledger's own precision: 18.8 × 0.1 reads 1.88, not 1.8800000000000001. */
const usd = (v: number): number => (Number.isFinite(v) ? Math.round(v * 1_000_000) / 1_000_000 : 0);

/** Pure: the account's credits and carried fraction, at the credit's value. */
export function netBalanceUsd(
  a: { balance: number; bundle: number; topup: number; pending: number },
  creditValueUsd: number
): BalanceUsd {
  const pending = Number.isFinite(a.pending) && a.pending > 0 ? a.pending : 0;
  // The debit's order (ledger.ts): the bundle while it holds anything, then the top-ups; whatever is left (an account
  // already over) stays on the bundle, where an overdraft lives. The two parts always add up to the balance.
  const fromBundle = Math.min(pending, Math.max(a.bundle, 0));
  const offTopup = Math.min(pending - fromBundle, Math.max(a.topup, 0));
  const offBundle = pending - offTopup;
  return {
    balanceUsd: usd((a.balance - pending) * creditValueUsd),
    bundleUsd: usd((a.bundle - offBundle) * creditValueUsd),
    topupUsd: usd((a.topup - offTopup) * creditValueUsd),
  };
}

/** One account's balance in dollars, read now. Null when there is no such account. */
export async function readBalanceUsd(
  db: Database,
  accountId: string,
  creditValueUsd: number
): Promise<BalanceUsd | null> {
  const [row] = await db
    .select({
      balance: creditAccounts.balanceCredits,
      bundle: creditAccounts.bundleBalanceCredits,
      topup: creditAccounts.topupBalanceCredits,
      pending: creditAccounts.pendingCreditFraction,
    })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .limit(1);
  if (!row) return null;
  return netBalanceUsd(
    { balance: row.balance, bundle: row.bundle, topup: row.topup, pending: Number(row.pending) },
    creditValueUsd
  );
}
