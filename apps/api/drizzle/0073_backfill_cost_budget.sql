-- Migration 0073: backfill USD cost budgets for existing accounts
-- (METERING_MODE=cost cutover).
--
-- Accounts provisioned before the cost meter went live have
-- balance_cost_usd = 0 (the column default). The moment METERING_MODE
-- flips to 'cost' with CREDIT_ENFORCEMENT=enforce, decideCostBudget would
-- block every such account (balance ≤ 0). This one-time, idempotent
-- backfill seeds each account its plan's ₹-of-tokens allowance in USD at
-- the INR→USD peg (90, burn-table.INR_PER_USD), so the flip is a no-op for
-- existing users rather than a mass lockout.
--
--   individual → ₹500 / 90 = 5.555556 USD (also the monthly reset amount)
--   trial      → ₹150 / 90 = 1.666667 USD
--   org / free → 0 (no cost budget; org pool is a later increment)
--
-- Idempotent: only touches rows still at the 0 default, so a re-run (or an
-- account already seeded under cost-mode provisioning) is skipped. A
-- generous full-allowance grant on cutover (not pro-rated from remaining
-- credits) — simplest + user-friendly for the pre-launch base.

--> statement-breakpoint

UPDATE credit_accounts
SET
  balance_cost_usd = ROUND(500.0 / 90, 6),
  granted_cost_usd = ROUND(500.0 / 90, 6),
  monthly_grant_cost_usd = ROUND(500.0 / 90, 6),
  updated_at = now()
WHERE plan = 'individual' AND balance_cost_usd = 0;

--> statement-breakpoint

UPDATE credit_accounts
SET
  balance_cost_usd = ROUND(150.0 / 90, 6),
  granted_cost_usd = ROUND(150.0 / 90, 6),
  updated_at = now()
WHERE plan = 'trial' AND balance_cost_usd = 0;
