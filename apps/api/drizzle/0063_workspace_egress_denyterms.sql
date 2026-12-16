-- Phase 5 / Inc 5.3 — per-workspace confidential-term denylist.
--
-- Feeds the egress gateway's `assertOutboundTextAllowed({ denyTerms })`:
-- any of these terms appearing in an outbound third-party payload (chat
-- web_search query, skills Firecrawl query) blocks the call. Workspace-
-- membership RLS — any member can manage the list (no org-admin RBAC).
-- Mirrors the workspace_sources / workspace_facts RLS shape (migration
-- 0024) and the recent GRANT convention (blitz_api_app, the runtime role).

CREATE TABLE IF NOT EXISTS workspace_egress_denyterms (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  term                text NOT NULL,
  created_by_user_id  uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS workspace_egress_denyterms_workspace_idx
  ON workspace_egress_denyterms(workspace_id);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS workspace_egress_denyterms_unique
  ON workspace_egress_denyterms(workspace_id, term);

--> statement-breakpoint

ALTER TABLE workspace_egress_denyterms ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE workspace_egress_denyterms FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY workspace_egress_denyterms_isolation ON workspace_egress_denyterms
  USING (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT wm.workspace_id FROM workspace_members wm
      WHERE wm.user_id = app_current_user_id()
    )
  );

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_egress_denyterms TO blitz_api_app;
