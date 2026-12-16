-- Sprint M3-E (E2) — widen credit_ledger.kind CHECK to add 'admin_grant'.
--
-- The per-user admin credit-grant remedy (POST /admin/credits/user/grant,
-- routes/admin/index.ts) needs its own ledger kind, distinct from the
-- generic 'adjustment', so the profitability/reconciliation dashboards and
-- the audit trail can tell "an admin manually granted this account
-- credits" apart from a routine ops correction at a glance
-- (credit_ledger_kind_created_idx already time-buckets by kind).

ALTER TABLE credit_ledger
  DROP CONSTRAINT IF EXISTS credit_ledger_kind_check;

ALTER TABLE credit_ledger
  ADD CONSTRAINT credit_ledger_kind_check
  CHECK (kind IN ('grant', 'debit', 'refund', 'topup', 'reset', 'adjustment', 'admin_grant'));
