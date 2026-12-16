-- Migration 0082: admin-published workspace templates + imported chat labels.
--
-- A workspace template references a live source workspace curated by an admin.
-- Instantiation deep-copies that workspace for a user; future template edits
-- affect future copies only. Imported Moe chats get a lightweight marker so the
-- UI can show "From template" until the user continues the cloned chat.

CREATE TABLE IF NOT EXISTS workspace_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name varchar(255) NOT NULL,
  description text,
  category varchar(100),
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workspace_templates_active_sort_idx
  ON workspace_templates (is_active, sort_order);

CREATE INDEX IF NOT EXISTS workspace_templates_source_workspace_idx
  ON workspace_templates (source_workspace_id);

ALTER TABLE workspace_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_templates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workspace_templates_select_active ON workspace_templates;
CREATE POLICY workspace_templates_select_active ON workspace_templates
  FOR SELECT TO blitz_api_app
  USING (is_active = true);

GRANT SELECT ON workspace_templates TO blitz_api_app;

ALTER TABLE moe_runs
  ADD COLUMN IF NOT EXISTS template_source_run_id uuid,
  ADD COLUMN IF NOT EXISTS template_imported_at timestamptz,
  ADD COLUMN IF NOT EXISTS template_label_cleared_at timestamptz;

CREATE INDEX IF NOT EXISTS moe_runs_template_source_idx
  ON moe_runs (template_source_run_id)
  WHERE template_source_run_id IS NOT NULL;
