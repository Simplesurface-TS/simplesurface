/**
 * Money on screen, in US dollars only (decision 7 Oct; money M3): never credits, never rupees. Amounts a piece of work
 * ended with use the house format (formatUsd, packages/shared/src/money.ts); a balance the API states in dollars uses
 * formatDollars. The ledger still keeps credits: the few screens that read them (what a top-up adds, the company
 * pages) convert them here, at the flat credit value.
 */

/** USD value of one credit — mirrors DEFAULT_CREDIT_VALUE_USD (api). Display only. */
export const USD_PER_CREDIT = 0.1;

/**
 * What was spent, in dollars and cents (release #73: money on screen is US dollars or cents only): "20¢", "$1.20".
 * Credits stay the ledger's unit; this is display only.
 */
export function formatSpentUsd(credits: number): string {
  const exact = Number.isFinite(credits) ? Math.max(0, credits) * USD_PER_CREDIT * 100 : 0;
  const cents = Math.round(exact);
  // A spend over zero never reads "0¢".
  if (exact > 0 && cents === 0) return "<1¢";
  return cents < 100
    ? `${cents}¢`
    : `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * A balance in US dollars, as the API states it (money M2: /user/credits balanceUsd, net of the part of a charge the
 * ledger carries): 3.8 → "$3.80", 400 → "$400.00". Zero and below read "$0.00" (an overdraft is shown apart, see
 * credit-balance-display.ts); a positive balance under one cent reads "<$0.01", never "$0.00".
 */
export function formatDollars(usd: number): string {
  const v = Number.isFinite(usd) ? Math.max(0, usd) : 0;
  if (v > 0 && v < 0.005) return "<$0.01";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * A whole number of credits in US dollars, for the screens that still read the ledger's unit (what a top-up adds, the
 * company pages): 38 credits → "$3.80". A balance on screen reads balanceUsd through formatDollars instead.
 */
export function formatBalanceUsd(credits: number): string {
  return formatDollars(Number.isFinite(credits) ? credits * USD_PER_CREDIT : 0);
}

/**
 * A price in US dollars, as the chat shows it: 0.13 → "13¢"; 4.82 → "$4.82". A price over zero never reads "0¢". The
 * house format (money M1) lives in packages/shared/src/money.ts, beside costText, so the API's lines and the web's
 * read one function.
 */
export { formatUsd } from "@simplesurface/shared";
