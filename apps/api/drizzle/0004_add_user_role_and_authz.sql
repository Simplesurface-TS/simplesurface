-- Migration 0004: app-level user roles + workspace-role hardening.
--
-- Adds `users.role` for app-level privileges ("member" vs "admin").
-- Hardens `workspace_members.role` by adding a CHECK constraint
-- that restricts values to the three we actually allow.
--
-- Backfill strategy:
--   - All existing users are backfilled as "member" by the column
--     default. Granting the first admin is a manual UPDATE after
--     this migration lands — see docs/runbooks/grant-admin.md
--     (runbook landing alongside this migration).
--   - All existing workspace_members rows already use valid values
--     ("owner" / "editor") so the CHECK constraint won't reject
--     any current data.

ALTER TABLE "users"
  ADD COLUMN "role" varchar(20) NOT NULL DEFAULT 'member';

--> statement-breakpoint

ALTER TABLE "users"
  ADD CONSTRAINT "users_role_check"
  CHECK ("role" IN ('member', 'admin'));

--> statement-breakpoint

-- workspace_members.role existed as a loose varchar; lock it down.
-- If any row somehow has an unexpected value we want the migration
-- to fail loudly rather than silently coerce.
ALTER TABLE "workspace_members"
  ADD CONSTRAINT "workspace_members_role_check"
  CHECK ("role" IN ('owner', 'editor', 'viewer'));

--> statement-breakpoint

-- Index for the authorization helper's hot path: "does user U
-- have any role in workspace W?" is a single-row lookup by
-- (workspace_id, user_id). The primary key covers this already
-- since the PK is (workspace_id, user_id), but we add a
-- reverse index so "what workspaces does user U belong to?"
-- (used by GET /workspaces) is also a single index scan.
CREATE INDEX "workspace_members_user_idx"
  ON "workspace_members" ("user_id");
