-- Migration 0139: first-step guides (Comms track).
--
-- user_guides: one row per person per guide they closed with "Got it" (packages/shared/src/guides.ts names the three
-- guides). Server-side, so a dismissed guide stays gone on every device. Whether the person has already done the thing
-- is read from their own record when the web asks (routes/user-account/guides.ts), so nothing else is stored here.
--
-- RLS: a person reads and writes only their own rows. No DELETE for the runtime roles: a guide never comes back.
--
-- Additive and online: one new empty table and its policy. Re-runnable: IF NOT EXISTS, DROP POLICY IF EXISTS before
-- CREATE POLICY.

CREATE TABLE IF NOT EXISTS user_guides (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guide         text NOT NULL,
  dismissed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, guide),
  CONSTRAINT user_guides_guide_chk CHECK (guide IN ('first-question', 'simpledoc', 'invite'))
);

--> statement-breakpoint

ALTER TABLE user_guides ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE user_guides FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS user_guides_own ON user_guides;

--> statement-breakpoint

CREATE POLICY user_guides_own ON user_guides
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON user_guides TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE DELETE ON user_guides FROM blitz_app, blitz_api_app;
