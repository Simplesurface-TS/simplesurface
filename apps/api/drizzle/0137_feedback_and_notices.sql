-- Migration 0137: feedback and notices (Comms track: cm-fb, cm-alert).
--
-- feedback: what a person tells us from inside the app, a sentence or more, with an optional picture. It carries the
-- workspace, and the chat (thread_id = moe_runs.id) and answer (message_id = moe_messages.id) it is about when sent
-- from an answer's "Something wrong?". The picture is stored in the files bucket at feedback/{id}.{ext}
-- (picture_path); only the admin reads it back. status: new → replied (the admin answered) or closed.
--
-- notices: what we tell people in the app. kind 'news' (product news), 'problem' (a service problem, shown as one
-- line under the top bar) or 'reply' (the admin's answer to one person's feedback). audience_user_id null = everyone,
-- else that one person. A notice shows from starts_at until ends_at (null = until ended). updated_at moves on every
-- edit, so a line someone dismissed comes back when the notice changes. emailed_at is set once the admin has emailed
-- it (only ever by the admin's explicit "Also email everyone?"), so it is never sent twice.
--
-- notice_states: one row per person per notice they have read (the bell) or dismissed (the line).
--
-- RLS: a person reads and writes their own feedback and their own notice states, and reads the notices meant for
-- everyone or for them. Notices are written only by the admin routes (adminDb, BYPASSRLS): the runtime roles may only
-- read them.
--
-- Additive and online: three new empty tables, their indexes and policies. Re-runnable: IF NOT EXISTS everywhere,
-- DROP POLICY IF EXISTS before CREATE POLICY.

CREATE TABLE IF NOT EXISTS feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id  uuid REFERENCES workspaces(id) ON DELETE SET NULL,
  thread_id     uuid REFERENCES moe_runs(id) ON DELETE SET NULL,
  message_id    uuid REFERENCES moe_messages(id) ON DELETE SET NULL,
  text          text NOT NULL,
  picture_path  text,
  picture_mime  text,
  page_path     text,
  status        text NOT NULL DEFAULT 'new',
  reply_text    text,
  replied_at    timestamptz,
  replied_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feedback_status_chk CHECK (status IN ('new', 'replied', 'closed'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS feedback_created_idx ON feedback (created_at DESC);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS feedback_new_idx ON feedback (created_at DESC) WHERE status = 'new';

--> statement-breakpoint

ALTER TABLE feedback ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE feedback FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS feedback_own ON feedback;

--> statement-breakpoint

CREATE POLICY feedback_own ON feedback
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT, INSERT ON feedback TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE UPDATE, DELETE ON feedback FROM blitz_app, blitz_api_app;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS notices (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind              text NOT NULL,
  title             text NOT NULL,
  body              text NOT NULL DEFAULT '',
  audience_user_id  uuid REFERENCES users(id) ON DELETE CASCADE,
  severity          text NOT NULL DEFAULT 'normal',
  starts_at         timestamptz NOT NULL DEFAULT now(),
  ends_at           timestamptz,
  feedback_id       uuid REFERENCES feedback(id) ON DELETE CASCADE,
  emailed_at        timestamptz,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notices_kind_chk CHECK (kind IN ('news', 'problem', 'reply')),
  CONSTRAINT notices_severity_chk CHECK (severity IN ('normal', 'serious'))
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS notices_audience_idx ON notices (audience_user_id, starts_at DESC);

--> statement-breakpoint

ALTER TABLE notices ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE notices FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS notices_select ON notices;

--> statement-breakpoint

CREATE POLICY notices_select ON notices
  FOR SELECT
  USING (audience_user_id IS NULL OR audience_user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT ON notices TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE INSERT, UPDATE, DELETE ON notices FROM blitz_app, blitz_api_app;

--> statement-breakpoint

CREATE TABLE IF NOT EXISTS notice_states (
  notice_id     uuid NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at       timestamptz,
  dismissed_at  timestamptz,
  PRIMARY KEY (notice_id, user_id)
);

--> statement-breakpoint

ALTER TABLE notice_states ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE notice_states FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

DROP POLICY IF EXISTS notice_states_own ON notice_states;

--> statement-breakpoint

CREATE POLICY notice_states_own ON notice_states
  FOR ALL
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());

--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON notice_states TO blitz_app, blitz_api_app;

--> statement-breakpoint

REVOKE DELETE ON notice_states FROM blitz_app, blitz_api_app;
