-- Migration 0051: credit_accounts + credit_ledger — the durable,
-- transactional credit ledger that replaces the Redis day-keyed token
-- cap. The skill-runtime cost-cap header
-- (apps/api/src/skills/_runtime/cost-cap-credit.ts) calls this out:
-- "Phase 18 (billing) will replace this with a transactional ledger".
--
-- This migration is PHASE 1 — OBSERVATIONAL. The runtime writes a
-- 'debit' row on every COMPLETED skill run, atomically inside the
-- run's withRLS transaction. It does NOT yet block runs on a zero
-- balance (enforcement = Phase 2), nor handle monthly grants / top-ups
-- (RazorPay) / the org pool. The schema supports all of them up front.
--
-- Two tables:
--   credit_accounts — one per billing owner: a user (individual plan)
--     or an org ($5K/yr pooled plan). Holds the cached running balance.
--     Source of truth is SUM(credit_ledger.credits); balance_credits is
--     a transactionally-maintained cache for fast reads + cheap
--     enforcement checks.
--   credit_ledger — append-only. Every grant / debit / refund / topup /
--     reset / adjustment is one row. `cost_usd` snapshots the real COGS
--     for a debit (per-account credit accounting); `credits` is the
--     signed, user-facing amount (debits NEGATIVE).
--
-- Privilege model (defense in depth, on top of application logic):
--   - The runtime role (blitz_api_app, NO BYPASSRLS) may SELECT/INSERT/
--     UPDATE only its OWN account, and may INSERT ledger rows of kind
--     'debit'/'refund' for its own account ONLY. There is NO RLS path
--     for it to write 'grant'/'topup'/'reset'/'adjustment' → a user can
--     never self-grant credits.
--   - Grants / top-ups / resets / provisioning are privileged writes
--     performed with a BYPASSRLS handle (adminDb / blitz_migrator) — see
--     apps/api/src/lib/credits/provisioning.ts.
--   - The ledger has NO UPDATE/DELETE policy → append-only for the
--     runtime role (mirrors admin_audit_log, migration 0039).

CREATE TABLE credit_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  -- 'user' (individual plan) | 'org' ($5K/yr pooled plan).
  owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'org')),
  -- users.id when owner_type='user'; orgs.id when owner_type='org'.
  -- No FK (polymorphic owner); integrity is held by the partial unique
  -- indexes below + application logic.
  owner_id UUID NOT NULL,

  -- 'trial' | 'individual' | 'org' | 'free'. Drives the monthly grant +
  -- trial window. Free-text (not an enum) so plan names can evolve
  -- without a migration, matching orgs.plan.
  plan TEXT NOT NULL DEFAULT 'trial',

  -- Cached running balance. Maintained transactionally with every
  -- ledger insert. May dip negative briefly under the Phase-2 in-flight
  -- grace window.
  balance_credits INTEGER NOT NULL DEFAULT 0,

  -- Lifetime counters (never reset) for analytics + the profitability
  -- dashboard. granted = sum of positive entries; spent = abs(debits).
  lifetime_granted_credits INTEGER NOT NULL DEFAULT 0,
  lifetime_spent_credits INTEGER NOT NULL DEFAULT 0,

  -- Bundled credits refilled at each monthly cycle (0 for trial). The
  -- Phase-2 reset job tops the balance up to this figure.
  monthly_grant INTEGER NOT NULL DEFAULT 0,
  -- Start of the current monthly cycle (for the reset job).
  cycle_anchor TIMESTAMPTZ,
  -- Trial expiry (NULL once converted to a paid plan).
  trial_ends_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- One account per owner. Partial unique indexes keep user + org owners
-- in separate namespaces without a composite-uniqueness surprise.
CREATE UNIQUE INDEX credit_accounts_user_owner_uidx
  ON credit_accounts (owner_id) WHERE owner_type = 'user';

--> statement-breakpoint

CREATE UNIQUE INDEX credit_accounts_org_owner_uidx
  ON credit_accounts (owner_id) WHERE owner_type = 'org';

--> statement-breakpoint

CREATE TABLE credit_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  account_id UUID NOT NULL REFERENCES credit_accounts(id) ON DELETE CASCADE,

  -- 'grant'      — bundled/manual credit addition (positive)
  -- 'debit'      — spend on a billable action (negative)
  -- 'refund'     — reversal of a debit (positive)
  -- 'topup'      — purchased credits via RazorPay (positive)
  -- 'reset'      — monthly cycle reset adjustment (signed)
  -- 'adjustment' — manual ops correction (signed)
  kind TEXT NOT NULL CHECK (kind IN ('grant', 'debit', 'refund', 'topup', 'reset', 'adjustment')),

  -- Signed user-facing credit delta. Debits are NEGATIVE.
  credits INTEGER NOT NULL,
  -- Account balance AFTER applying this entry — gives the history view
  -- a running balance without a window function and anchors the audit.
  balance_after INTEGER NOT NULL,

  -- Real COGS in USD for this entry (NUMERIC for exact SUM in the
  -- profitability dashboard). Set on 'debit' rows from the skill run's
  -- cost_usd; NULL for grants/top-ups/resets.
  cost_usd NUMERIC(14, 6),

  -- Provenance. skill_run_id links a debit to its skill_runs row;
  -- action is the billable-action key ('research','swot','chat',...).
  skill_run_id UUID,
  action TEXT,

  description TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- History query: "this account's ledger, newest first".
CREATE INDEX credit_ledger_account_created_idx
  ON credit_ledger (account_id, created_at DESC);

--> statement-breakpoint

-- Idempotency + refund lookup: AT MOST ONE debit per skill run. The
-- runtime debit relies on this (a duplicate insert raises 23505, which
-- the data-access layer maps to a no-op "already debited").
CREATE UNIQUE INDEX credit_ledger_skill_run_debit_uidx
  ON credit_ledger (skill_run_id) WHERE kind = 'debit' AND skill_run_id IS NOT NULL;

--> statement-breakpoint

-- Profitability dashboard time-bucketing across all accounts.
CREATE INDEX credit_ledger_kind_created_idx
  ON credit_ledger (kind, created_at DESC);

--> statement-breakpoint

-- ── RLS ────────────────────────────────────────────────────────────
-- FORCE prevents table-owner bypass (the migrator owns the table);
-- only roles with explicit BYPASSRLS (migrator / adminDb) skip policies.
ALTER TABLE credit_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_accounts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE credit_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_ledger FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Account policies. Owner = the current user (personal account) or a
-- member of the org that owns an org account. No DELETE policy → the
-- runtime role cannot delete accounts.
CREATE POLICY credit_accounts_select ON credit_accounts
  FOR SELECT
  USING (
    (owner_type = 'user' AND owner_id = app_current_user_id())
    OR (owner_type = 'org' AND owner_id = app_current_org_id())
  );

--> statement-breakpoint

CREATE POLICY credit_accounts_insert ON credit_accounts
  FOR INSERT
  WITH CHECK (
    (owner_type = 'user' AND owner_id = app_current_user_id())
    OR (owner_type = 'org' AND owner_id = app_current_org_id())
  );

--> statement-breakpoint

CREATE POLICY credit_accounts_update ON credit_accounts
  FOR UPDATE
  USING (
    (owner_type = 'user' AND owner_id = app_current_user_id())
    OR (owner_type = 'org' AND owner_id = app_current_org_id())
  )
  WITH CHECK (
    (owner_type = 'user' AND owner_id = app_current_user_id())
    OR (owner_type = 'org' AND owner_id = app_current_org_id())
  );

--> statement-breakpoint

-- Ledger policies. The current user can READ rows for accounts they
-- own, and INSERT only 'debit'/'refund' rows for those accounts. There
-- is no write path for 'grant'/'topup'/'reset'/'adjustment' under the
-- runtime role — those are privileged (BYPASSRLS) writes only. No
-- UPDATE/DELETE policy → append-only for the runtime role.
CREATE POLICY credit_ledger_select ON credit_ledger
  FOR SELECT
  USING (
    account_id IN (
      SELECT ca.id FROM credit_accounts ca
      WHERE (ca.owner_type = 'user' AND ca.owner_id = app_current_user_id())
         OR (ca.owner_type = 'org' AND ca.owner_id = app_current_org_id())
    )
  );

--> statement-breakpoint

CREATE POLICY credit_ledger_insert ON credit_ledger
  FOR INSERT
  WITH CHECK (
    kind IN ('debit', 'refund')
    AND account_id IN (
      SELECT ca.id FROM credit_accounts ca
      WHERE (ca.owner_type = 'user' AND ca.owner_id = app_current_user_id())
         OR (ca.owner_type = 'org' AND ca.owner_id = app_current_org_id())
    )
  );

--> statement-breakpoint

-- Runtime role privileges (RLS still applies on top). Current-era
-- convention grants to blitz_api_app only (see migrations 0027+).
-- No DELETE on accounts; no UPDATE/DELETE on the append-only ledger.
GRANT SELECT, INSERT, UPDATE ON credit_accounts TO blitz_api_app;

--> statement-breakpoint

GRANT SELECT, INSERT ON credit_ledger TO blitz_api_app;
