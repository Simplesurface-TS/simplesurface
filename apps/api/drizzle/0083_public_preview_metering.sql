-- Migration 0083: allow anonymous pre-auth Moe preview COGS recording.
--
-- Public preview runs have no user/org/workspace yet, but they still incur
-- provider COGS and should appear in Admin profitability as internal spend.
-- This policy is deliberately narrow: it only admits nonbillable
-- public_moe_preview events with no tenant/user/run references.

DROP POLICY IF EXISTS metered_usage_events_insert_public_preview ON metered_usage_events;
DROP POLICY IF EXISTS metered_usage_events_select_public_preview ON metered_usage_events;

CREATE POLICY metered_usage_events_insert_public_preview ON metered_usage_events
  FOR INSERT TO blitz_api_app
  WITH CHECK (
    user_id IS NULL
    AND org_id IS NULL
    AND workspace_id IS NULL
    AND account_id IS NULL
    AND moe_run_id IS NULL
    AND legacy_skill_run_id IS NULL
    AND operation = 'public_moe_preview'
    AND billable = false
    AND free_reason = 'public_preview'
    AND status IN ('succeeded', 'failed', 'aborted')
  );

CREATE POLICY metered_usage_events_select_public_preview ON metered_usage_events
  FOR SELECT TO blitz_api_app
  USING (
    user_id IS NULL
    AND org_id IS NULL
    AND workspace_id IS NULL
    AND account_id IS NULL
    AND moe_run_id IS NULL
    AND legacy_skill_run_id IS NULL
    AND operation = 'public_moe_preview'
    AND billable = false
    AND free_reason = 'public_preview'
  );
