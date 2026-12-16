-- Migration 0146: founder_alerts, what the founder has been emailed (lib/founder-alerts.ts, 23 Nov 2026).
--
-- One row per event the founder is told about, keyed by (kind, subject): a sign-up (subject = the user's id), a used-up
-- starting balance (the user's id), a payment (the RazorPay order id), a piece of feedback (its id), a failed run (its
-- run or job id), a host (its name), a digest (its day). The insert is the de-duplication: a second insert of the same
-- key does nothing, so one event sends one email, whichever instance sees it, however often it is seen.
--
-- A few rows hold a clock instead of an event: `window:*` rows (the 15-minute run-failure window, the hourly sign-up
-- summary) and `host` rows (down since, last emailed). `state` is 'sent', 'pending' (held for the next summary),
-- 'down' or 'up'. `detail` holds ids and short facts only (a host's model, an error line): never a name, an email, a
-- document, a question or an answer. So the table holds no personal data, and erasure leaves it alone (an id of an
-- erased user points at a tombstone).
--
-- RLS on with no policy, and nothing granted to the runtime roles: only adminDb (BYPASSRLS) reads or writes it.
--
-- Additive and online: one new empty table and an index. Re-runnable: IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS founder_alerts (
  kind          text NOT NULL,
  subject       text NOT NULL,
  state         text NOT NULL DEFAULT 'sent',
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_sent_at  timestamptz,
  prev_sent_at  timestamptz,
  PRIMARY KEY (kind, subject)
);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS founder_alerts_pending_idx ON founder_alerts (kind, created_at) WHERE state = 'pending';

--> statement-breakpoint

ALTER TABLE founder_alerts ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE founder_alerts FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

REVOKE ALL ON founder_alerts FROM blitz_app, blitz_api_app;
