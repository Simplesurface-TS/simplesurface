-- 0085 — USD-native pricing re-peg (redesign PR-1, LOCKED 2026-07-03).
--
-- 1 credit = $0.10 flat (was 50/900 ≈ $0.0556). The billing policy row is
-- runtime config (billing_settings); re-point the live row AND the column
-- default so a fresh row starts at the new value. History is immune:
-- every metered_usage_events row snapshots the credit_value_usd it was
-- priced at, so settled events never rewrite.

ALTER TABLE billing_settings ALTER COLUMN credit_value_usd SET DEFAULT 0.100000;

UPDATE billing_settings
SET credit_value_usd = 0.100000,
    updated_at = now()
WHERE key = 'default';

-- Plan rename: the single ₹625 "individual" plan becomes the light tier
-- ($12/mo, 120 credits). No live users — only internal/test accounts.
UPDATE credit_accounts
SET plan = 'light',
    monthly_grant = 120,
    updated_at = now()
WHERE plan = 'individual';
