-- 0086 — bundle/top-up bucket split + drop the dead USD cost-budget
-- columns (redesign PR-1, LOCKED 2026-07-03).
--
-- Buckets: the single displayed balance decomposes as
--   balance_credits = bundle_balance_credits + topup_balance_credits.
-- bundle = monthly plan allowance (RESET each paid cycle; may go negative
-- from the bounded in-loop grace overdraft); topup = purchased packs
-- (NEVER expire; never driven below 0). Spend order: bundle first.
--
-- Backfill: existing positive balances are treated as TOP-UP credits
-- (never expire — the safe promise for anything users already hold);
-- negative balances (grace overdraft) land on bundle, which the next
-- cycle reset wipes.

ALTER TABLE credit_accounts
  ADD COLUMN bundle_balance_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN topup_balance_credits integer NOT NULL DEFAULT 0;

UPDATE credit_accounts
SET topup_balance_credits = GREATEST(balance_credits, 0),
    bundle_balance_credits = LEAST(balance_credits, 0);

-- The USD cost-budget meter was cut over to the credit ledger in 0081 and
-- its enforcement path deleted in code (metering-mode.ts, decideCostBudget,
-- debitAccountCostMeter, resetCostBudget all removed). Drop the dormant
-- columns; raw provider USD lives on metered_usage_events + ledger cost_usd.
ALTER TABLE credit_accounts
  DROP COLUMN balance_cost_usd,
  DROP COLUMN granted_cost_usd,
  DROP COLUMN spent_cost_usd,
  DROP COLUMN monthly_grant_cost_usd;
