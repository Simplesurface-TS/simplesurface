"use client";

/**
 * Sidebar balance chip - Phase 3 (credit meter).
 *
 * The analyst's live balance, in US dollars (decision 7 Oct: dollars only
 * on screen, no plans or trial), as the API states it net of the part of a
 * charge the ledger carries (money M2: it moves by the cents each line says,
 * never in 10¢ steps). Renders a low-attention sidebar-footer row:
 *
 *   "$24.00 left"
 *
 * Hits GET /user/credits on mount. Hidden when:
 *   - Clerk hasn't loaded yet (race protection),
 *   - the account isn't provisioned yet (the daily sweep is
 *     eventually-consistent - render nothing rather than a zero),
 *   - the fetch errors (silent - sidebar real estate is precious).
 *
 * Low balance (< ~3 deep-research runs) tints amber as a soft nudge.
 * Collapsed-sidebar variant shows just the amount.
 */

import { useEffect } from "react";
import { CREDIT_OVERAGE_EXPLANATION, formatBalanceDisplay } from "@/lib/credit-balance-display";
import { formatDollars } from "@/lib/money-format";
import { useCreditBalance } from "@/lib/use-credit-balance";

/** LOCKED 2026-07-03 copy spec: amber "Low balance" nudge below $2 (a few scoped research sessions). */
const LOW_BALANCE_USD = 2;

export function CreditChip({
  collapsed = false,
  onScopeChange,
}: {
  collapsed?: boolean;
  /** Org-truthful-billing (PR1): reports the resolved pool scope up to the
   * parent so sibling chrome (e.g. the "Top up" affordance, which
   * must never appear for an org member) can react without a second
   * fetch. Called with `null` before the first load resolves. */
  onScopeChange?: (scope: "user" | "org" | null) => void;
}) {
  const data = useCreditBalance();
  const scope = data ? (data.scope ?? "user") : null;

  useEffect(() => {
    if (scope) onScopeChange?.(scope);
  }, [scope, onScopeChange]);

  if (!data || !data.provisioned) return null;

  const isOrgScope = data.scope === "org";

  if (typeof data.balanceUsd !== "number") return null;

  const { display, overage } = formatBalanceDisplay(data.balanceUsd);
  const low = data.balanceUsd < LOW_BALANCE_USD;
  // `accent-amber-dark` is the palette's readable amber (it already
  // carries its own dark-mode value in globals.css @theme), so the
  // low-balance tone no longer needs raw Tailwind amber-600/500.
  const toneClass = low ? "text-accent-amber-dark" : "text-ink-light";
  const amount = formatDollars(display);
  const left = isOrgScope ? "left (company)" : "left";
  const title =
    overage !== null
      ? `${formatDollars(overage)} over — ${CREDIT_OVERAGE_EXPLANATION}`
      : `${amount} ${left}`;
  const ariaLabel = isOrgScope ? "Your company's balance" : "Your balance";

  if (collapsed) {
    return (
      <div
        className={`flex h-7 w-7 items-center justify-center rounded-md text-[10px] font-mono ${toneClass}`}
        title={title}
        aria-label={ariaLabel}
      >
        {amount}
      </div>
    );
  }

  return (
    <div
      className={`flex h-7 min-w-0 items-center overflow-hidden whitespace-nowrap text-[11px] ${toneClass}`}
      title={title}
      aria-label={ariaLabel}
    >
      <span className="truncate font-mono">{amount}</span>
      <span className="ml-1 text-ink-light">{left}</span>
      {overage !== null && (
        <span className="ml-1 text-[10px]">({formatDollars(overage)} over)</span>
      )}
    </div>
  );
}
