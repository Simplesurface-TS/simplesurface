-- Migration 0120: moe_source_figures — the figure ledger of one session source (wave 1 batch 1).
--
-- One row per source of a Moe thread: the figures read from the page Moe kept (moe_sources.body_text), each with its
-- sentence, period, table cell and place on the page (packages/shared/src/figures). A DERIVATIVE of the body plus an
-- extractor version: a row whose `extractor` is older than the code's is rebuilt from the body, and a source with no row
-- (a forked or cloned workspace, a source read before this migration) is rebuilt on first use, so no backfill runs here.
--
--   state   full | cut | search | excerpt   how much of the source the body is (the body's own read_status says the same)
--   chars   length of the text the figures' offsets refer to
--   head    {title, site, h1, lead, shown}  what the page says it is; `shown` = the passages Moe was shown, so a later
--                                           turn is handed the same passages it was before
--   figures [Figure]                         at most 1,500 (the extractor's cap)
--
-- RLS copied from moe_sources (0010, 0031): a workspace member, USING and WITH CHECK alike; ENABLE + FORCE (0012).
-- session_id is the Moe run (thread) id, not a foreign key, like moe_sources; the row goes with its workspace.
--
-- Idempotency: CREATE ... IF NOT EXISTS; the policy is created only when absent.

CREATE TABLE IF NOT EXISTS moe_source_figures (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id    uuid NOT NULL,
  source_id     text NOT NULL,
  extractor     integer NOT NULL,
  state         text NOT NULL,
  chars         integer NOT NULL DEFAULT 0,
  head          jsonb NOT NULL DEFAULT '{}'::jsonb,
  figures       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT moe_source_figures_state_chk CHECK (state IN ('full', 'cut', 'search', 'excerpt'))
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_source_figures_session_source_unique
  ON moe_source_figures (session_id, source_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_source_figures_workspace_session_idx
  ON moe_source_figures (workspace_id, session_id);

--> statement-breakpoint

ALTER TABLE moe_source_figures ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_source_figures FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_source_figures'
      AND policyname = 'moe_source_figures_isolation'
  ) THEN
    CREATE POLICY moe_source_figures_isolation ON moe_source_figures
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
  END IF;
END
$$;

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_source_figures TO blitz_app, blitz_api_app;
