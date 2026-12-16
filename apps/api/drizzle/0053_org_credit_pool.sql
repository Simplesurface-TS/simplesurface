-- Migration 0053: org credit pool — per-seat attribution + caps (Phase 5).
--
-- The $5K/yr org plan shares ONE pooled credit_account
-- (owner_type='org', plan='org'), billed by every member's runs. Two
-- additions make per-analyst governance possible against that pool:
--
--   1. credit_ledger.spent_by_user_id — WHICH user incurred a debit.
--      For a personal account the owner IS the user, but an org-pool
--      debit would otherwise lose attribution. Nullable; the runtime
--      sets it = the running user on every debit. Indexed for the
--      per-seat cycle-spend sum.
--   2. org_seat_caps — an admin-set monthly credit ceiling per
--      (org, user), downward from the pool (the Slack/Linear
--      seat-and-budget pattern). The enforcement pre-check sums a
--      user's cycle-to-date org-pool spend and blocks/warns when the
--      next run would exceed their cap.

ALTER TABLE credit_ledger ADD COLUMN spent_by_user_id UUID REFERENCES users(id);

--> statement-breakpoint

-- Per-user org-pool cycle-spend lookup (the seat-cap check).
CREATE INDEX credit_ledger_spent_by_user_idx
  ON credit_ledger (account_id, spent_by_user_id, created_at DESC)
  WHERE spent_by_user_id IS NOT NULL;

--> statement-breakpoint

CREATE TABLE org_seat_caps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Monthly credit ceiling for this analyst against the org pool.
  monthly_cap_credits INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

CREATE UNIQUE INDEX org_seat_caps_org_user_uidx ON org_seat_caps (org_id, user_id);

--> statement-breakpoint

-- RLS: org members may READ caps for their active org (so an analyst
-- can see their own ceiling). Writes are admin-only via adminDb
-- (BYPASSRLS) — no INSERT/UPDATE/DELETE policy for the runtime role.
ALTER TABLE org_seat_caps ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_seat_caps FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY org_seat_caps_select ON org_seat_caps
  FOR SELECT
  USING (org_id = app_current_org_id());

--> statement-breakpoint

GRANT SELECT ON org_seat_caps TO blitz_api_app;
