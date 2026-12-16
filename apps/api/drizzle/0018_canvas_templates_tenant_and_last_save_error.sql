-- Migration 0018: tenant-scope `canvas_templates` and add
-- `documents.last_save_error`. Bundles two unrelated additions
-- because they're both small, both touch the schema metadata
-- (column adds + RLS + indexes), and shipping them in one round
-- keeps the journal short.
--
-- Sprint 12.6 (D1.3 + D1.2 carrier).
--
-- Part A — canvas_templates org_id (D1.3, P0 security)
-- ----------------------------------------------------
-- Pre-12.6 the table had no tenant column. Any future query that
-- forgets `WHERE org_id = ...` would leak templates across orgs.
-- We make org_id NULLABLE (NULL = "global template, visible to
-- every org") so existing rows remain visible without a backfill,
-- and add an RLS policy that scopes SELECT/INSERT/UPDATE/DELETE to
-- `org_id IS NULL OR org_id = current_org`.
--
-- The existing `canvas_templates_isolation`-equivalent policy
-- doesn't exist yet (the table predates the RLS rollout in 0005);
-- we add one here. Future inserts from API routes set org_id from
-- request.authUser!.activeOrgId.
--
-- Part B — documents.last_save_error (D1.2)
-- ----------------------------------------------------
-- The OnlyOffice save callback now persists this on statuses 3
-- (save error) + 7 (force-save corruption) so the next editor
-- open can warn the user. Nullable + indexed only by id (we read
-- it on a single-row open, never list-scan).

-- ── Part A: canvas_templates org_id ──────────────────────────

ALTER TABLE canvas_templates
  ADD COLUMN org_id UUID REFERENCES orgs(id) ON DELETE CASCADE;
--> statement-breakpoint

-- Partial index — most templates are tenant-scoped post-12.6, but
-- the existing global-template rows (org_id IS NULL) shouldn't
-- pay an index entry they never need.
CREATE INDEX canvas_templates_org_id_idx
  ON canvas_templates (org_id)
  WHERE org_id IS NOT NULL;
--> statement-breakpoint

-- RLS. The pattern matches the existing `documents_isolation`
-- policy (migration 0006) — read app_current_user_id() and the
-- workspace_members link — but templates aren't workspace-scoped.
-- They're org-scoped. The matching session var is
-- `app.current_org_id` set by the same `withRLS` helper that sets
-- `app.current_user_id`; see `apps/api/src/db/with-rls.ts`.
--
-- Policy: a row is visible if it has no org_id (legacy global
-- template, visible to everyone) OR its org_id matches the
-- session's active org. Same predicate for USING + WITH CHECK so
-- INSERTs and UPDATEs can't write rows the inserter wouldn't see.
ALTER TABLE canvas_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE canvas_templates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY canvas_templates_isolation ON canvas_templates
  USING (
    org_id IS NULL
    OR org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  )
  WITH CHECK (
    org_id IS NULL
    OR org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
  );
--> statement-breakpoint

-- The blitz_app + blitz_api_app runtime roles need GRANTS on the
-- table; the migrator already has them via owner. Fold the GRANTs
-- into this migration so the RLS policy actually applies under
-- the runtime roles (without GRANT, queries fail at the privilege
-- layer before RLS even runs and we wouldn't notice the policy
-- works correctly).
GRANT SELECT, INSERT, UPDATE, DELETE ON canvas_templates TO blitz_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON canvas_templates TO blitz_api_app;
--> statement-breakpoint

-- ── Part B: documents.last_save_error ─────────────────────────

ALTER TABLE documents
  ADD COLUMN last_save_error TIMESTAMP WITH TIME ZONE;
