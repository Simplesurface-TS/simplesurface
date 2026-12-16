-- Migration 0111: moe_runs.awaiting_user — a chat action asked the
-- analyst a question and the turn is waiting on their answer.
--
-- Sprint: Doc-to-Deck / "ask the user" chat actions (PR1). A ChatAction's
-- `start`/`resume` can return `{ kind: "ask" }` instead of finishing the
-- turn outright; the orchestrator persists the question as a message
-- segment, parks the run in this new status, and the analyst's next
-- POST (carrying `answer`) resumes it. A test-only `echo` action proves
-- the mechanism this PR; `create_slides` plugs in next.
--
-- `pending_action` carries what `resume` needs to pick the conversation
-- back up: `{ kind, state, question: { questionId, options,
-- allowFreeText } }`. NULL whenever the run isn't awaiting an answer —
-- the orchestrator clears it the moment the run leaves that status
-- (answered, abandoned, finished, or errored).
--
-- `awaiting_user` is deliberately EXCLUDED from every "running" guard
-- (stale-run-reaper's cutoff, the concurrent-run cap's countRunningRuns)
-- — those key on the literal status='running' and a parked question is
-- not an in-flight, billable run.
--
-- Idempotency: ADD COLUMN IF NOT EXISTS; the CHECK constraint swap is a
-- DROP-IF-EXISTS + ADD so re-running on a caught-up DB is a no-op.

ALTER TABLE moe_runs ADD COLUMN IF NOT EXISTS pending_action jsonb;

--> statement-breakpoint

ALTER TABLE moe_runs DROP CONSTRAINT IF EXISTS moe_runs_status_check;

--> statement-breakpoint

ALTER TABLE moe_runs
  ADD CONSTRAINT moe_runs_status_check
    CHECK (status IN ('running', 'completed', 'errored', 'aborted', 'awaiting_user'));
