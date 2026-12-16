-- Phase 5 / Inc 5.4 — per-conversation connector consent grants.
--
-- The connector leg of the egress mandate. A model-initiated connector
-- call (a custom agent calling the user's BYO `connector_<uuid>` tool)
-- pauses for an explicit consent card the FIRST time it fires in a
-- conversation; approval inserts a row here and every later call to that
-- connector in the same conversation flows without re-prompting. User-
-- initiated direct runs go through /api/connectors/:id/test (the click is
-- the consent) and never touch this table.
--
-- RLS by the granting user (`user_id = app_current_user_id()`): consent is
-- personal. `connector_id` is FK-less on purpose — the connectors table is
-- owned by @simplesurface/knowledge and soft-deletes, so a hard FK would
-- couple the packages for no benefit (a stale grant is simply never
-- consulted). `run_id` cascades on conversation hard-delete. GRANT follows
-- the recent convention (blitz_api_app, the runtime role).

CREATE TABLE IF NOT EXISTS moe_connector_consents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id        uuid NOT NULL REFERENCES moe_runs(id) ON DELETE CASCADE,
  connector_id  uuid NOT NULL,
  user_id       uuid NOT NULL REFERENCES users(id),
  granted_at    timestamptz NOT NULL DEFAULT now()
);

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS moe_connector_consents_unique
  ON moe_connector_consents(run_id, connector_id, user_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS moe_connector_consents_run_user_idx
  ON moe_connector_consents(run_id, user_id);

--> statement-breakpoint

ALTER TABLE moe_connector_consents ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE moe_connector_consents FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

CREATE POLICY moe_connector_consents_isolation ON moe_connector_consents
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON moe_connector_consents TO blitz_api_app;
