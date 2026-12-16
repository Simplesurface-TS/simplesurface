-- Migration 0081: credit-balance cutover from the retired USD cost budget.
--
-- Customer-facing budgets are now credit-based. `balance_cost_usd` remains as
-- historical/admin context, while future usage settlement debits
-- `balance_credits` through metered_usage_events -> credit_ledger.
--
-- This backfills accounts that were provisioned during METERING_MODE=cost:
-- they may have a positive USD budget and zero credits. Convert that remaining
-- provider-budget allowance into credits using the active billing policy so the
-- same future credit-debit formula preserves the remaining run capacity.

WITH policy AS (
  SELECT
    COALESCE(
      (SELECT margin_pct FROM billing_settings WHERE key = 'default'),
      20.0000
    )::numeric AS margin_pct,
    COALESCE(
      (SELECT credit_value_usd FROM billing_settings WHERE key = 'default'),
      0.055556
    )::numeric AS credit_value_usd
),
eligible AS (
  SELECT
    ca.id,
    ca.balance_cost_usd,
    policy.margin_pct,
    policy.credit_value_usd,
    CEIL(
      (ca.balance_cost_usd * (1 + policy.margin_pct / 100.0))
      / GREATEST(policy.credit_value_usd, 0.000001)
    )::integer AS converted_credits
  FROM credit_accounts ca
  CROSS JOIN policy
  WHERE ca.balance_credits = 0
    AND ca.balance_cost_usd > 0
    AND NOT EXISTS (
      SELECT 1
      FROM credit_ledger cl
      WHERE cl.account_id = ca.id
        AND cl.action = 'legacy_cost_budget_credit_cutover'
    )
),
updated AS (
  UPDATE credit_accounts ca
  SET
    balance_credits = eligible.converted_credits,
    lifetime_granted_credits = ca.lifetime_granted_credits + eligible.converted_credits,
    updated_at = now()
  FROM eligible
  WHERE ca.id = eligible.id
    AND eligible.converted_credits > 0
  RETURNING
    ca.id,
    eligible.balance_cost_usd,
    eligible.margin_pct,
    eligible.credit_value_usd,
    eligible.converted_credits
)
INSERT INTO credit_ledger (
  account_id,
  kind,
  credits,
  balance_after,
  cost_usd,
  action,
  description,
  metadata
)
SELECT
  updated.id,
  'adjustment',
  updated.converted_credits,
  updated.converted_credits,
  updated.balance_cost_usd,
  'legacy_cost_budget_credit_cutover',
  'Converted legacy USD budget to credits',
  jsonb_build_object(
    'source', 'migration_0081',
    'legacyBalanceCostUsd', updated.balance_cost_usd,
    'marginPct', updated.margin_pct,
    'creditValueUsd', updated.credit_value_usd,
    'convertedCredits', updated.converted_credits
  )
FROM updated;

UPDATE credit_accounts
SET
  monthly_grant = 300,
  updated_at = now()
WHERE plan = 'individual'
  AND monthly_grant = 0;
