# ADR-0005: Two-tier authorization (app-level + workspace-level)

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

Blitz stores analyst work inside **workspaces**. Each workspace holds
the canvas, the document editor state, uploaded files, and Moe's
activity history. Multiple users can belong to a workspace at
different permission levels ("I'm the analyst, my colleague is
reviewing"). Separately, Blitz needs a concept of _app administrators_
for operational tasks like user management, usage monitoring, and
forced session invalidation — these admins are NOT automatically
members of every workspace.

Before this ADR, authorization was:

- **App level**: nothing. Any signed-in user could reach any
  `/auth/*` route.
- **Workspace level**: ad-hoc `ownerId == userId` checks scattered
  across handlers. Invited members (editor/viewer) couldn't see the
  workspaces they were invited to — a real functional bug — because
  `GET /workspaces` only looked at `workspaces.ownerId`.

Both are broken shapes for a multi-tenant product.

## Decision

Two orthogonal authorization dimensions:

1. **App role** (`users.role`, values `member` | `admin`). Default
   `member`. `admin` unlocks cross-workspace admin endpoints.
   Granting an admin is a manual `UPDATE users SET role = 'admin'`
   against the DB (documented in the grant-admin runbook) until we
   build a proper admin-of-admins flow.

2. **Workspace role** (`workspace_members.role`, values `owner` |
   `editor` | `viewer`). Enforced with a CHECK constraint as of
   migration 0004. Numeric weights (owner=3, editor=2, viewer=1)
   power comparison checks like "this route needs editor or higher."

Every workspace-scoped route MUST call `requireWorkspaceAccess(...)`
before touching any workspace data. It:

- Returns 404 (not 403) if the user has no membership row. 404
  doesn't leak whether the workspace exists.
- Returns 403 if the user is a member but the role is insufficient
  (e.g. a viewer hitting a write route). 403 is correct here
  because the UI needs to distinguish "hidden" from "read-only".

Every admin route MUST call `requireAdmin(...)`, which returns 403 on
non-admin callers.

## Rationale

- **Two dimensions, not one.** Conflating app-admin with workspace-
  owner would mean every admin needed to be added to every workspace
  — operationally clumsy and a privacy footgun.
- **404 beats 403 at the outer boundary.** If we 403 on "you're not
  a member", an attacker who knows a workspaceId can confirm its
  existence. 404 keeps that closed.
- **403 inside the boundary.** Once membership is established, the
  UI needs to know "you have access, but read-only" so it can render
  disabled edit controls. 403 with role metadata is the right shape.
- **Helper in a single file.** Centralising `requireWorkspaceAccess`
  in `apps/api/src/lib/authz.ts` means changes to the authz shape
  (e.g. adding audit logging, adding a "pending member" state) land
  in one place, not 15.
- **CHECK constraints at the DB level.** The CHECK on
  `workspace_members.role` means even a rogue migration or direct
  DB edit can't insert a bogus role value.

## Consequences

- Every new workspace-scoped route goes through `requireWorkspaceAccess`.
  Reviewer checklist; CI will catch it indirectly via integration
  tests once we add them.
- Adding a new workspace role (e.g. `commenter`) requires:
  1. Updating `WorkspaceRole` in schema.ts
  2. Bumping the CHECK constraint in a new migration
  3. Adding to `WORKSPACE_ROLE_WEIGHT` in authz.ts
  4. Updating every `minRole:` call site if the new role fits
     between existing ones.
- Adding a new app role (e.g. `billing_admin`) follows the same
  pattern for `users.role`.
- **Deferred (next session):**
  - Postgres Row-Level Security (RLS) policies on `canvas_states`,
    `document_states`, `files` as defense-in-depth. The application
    authz is the primary gate; RLS is the second wall.
  - Admin routes (`GET /admin/users`, `POST /admin/invalidate-session`).
  - UI for workspace member invitations + role management.
  - Session invalidation (JWT is stateless today; we'll need a
    server-side revocation list or short-TTL + refresh tokens).

## Alternatives considered

- **Keep using `ownerId == userId`.** Rejected — it's a functional
  bug (invited members can't see their workspaces).
- **Single role field spanning app + workspace.** Rejected — the two
  dimensions are genuinely independent. An admin-of-the-app who's
  only a viewer on workspace X should be able to administer users
  but not edit X's canvas.
- **Policy engine (OPA / Cedar).** Rejected for now. Our authz
  surface is small enough that a typed helper beats a policy DSL.
  Revisit when we have 10+ distinct permission checks.
- **RLS-first (skip app-layer authz).** Rejected. RLS gives us
  opaque errors ("row not found") when we want fine-grained HTTP
  codes. We'll add RLS as a second wall, not a first.

## References

- `apps/api/drizzle/0004_add_user_role_and_authz.sql`
- `apps/api/src/db/schema.ts` (`users.role`, `WorkspaceRole` type)
- `apps/api/src/lib/authz.ts` (`requireWorkspaceAccess`, `requireAdmin`)
- `apps/api/src/lib/authz.test.ts`
- `apps/api/src/routes/workspaces/index.ts` (pattern applied)
- `apps/api/src/routes/canvas/index.ts` (pattern applied)
- `apps/api/src/routes/documents/index.ts` (pattern applied)
- `apps/api/src/routes/files/index.ts` (pattern applied)
- `apps/api/src/routes/moe/orchestrator.ts` (pattern applied, gated
  at editor-or-higher since Moe mutates state)
