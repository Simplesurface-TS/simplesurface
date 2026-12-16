-- Migration 0104: org_memberships — persisted mirror of Clerk org
-- membership (enterprise-readiness Phase 0.4).
--
-- Clerk is the source of truth for org membership; before this table the
-- organizationMembership.created/deleted webhook handlers only LOGGED
-- (routes/webhooks/clerk.ts). Group credit provisioning + per-user
-- rationing (Phase 2) need to ENUMERATE an org's members, which the JWT
-- (org_id claim only) can't provide. This table is the queryable mirror,
-- written by those webhook handlers via adminDb.
--
-- Deny-by-default RLS, same posture as user_login_events (0094) /
-- access_requests (0048): FORCE RLS with NO grant to the runtime role
-- (blitz_api_app). Written only by the (signature-verified) Clerk
-- webhook via adminDb; read by admin / server routes via adminDb. A
-- later migration can add a per-user SELECT policy when a tenant
-- "list my orgs" path needs it.
--
-- No backfill here: existing memberships are backfilled from Clerk's API
-- out-of-band (same deploy-ahead-of-config posture as user_login_events'
-- session.created events). New memberships fill from the moment this
-- deploys AND the Clerk dashboard sends organizationMembership.* events.

CREATE TABLE IF NOT EXISTS org_memberships (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Clerk org role, normalised (the `org:` prefix stripped) — e.g.
  -- 'admin' | 'member'. Free text (Clerk allows custom roles).
  role                 TEXT NOT NULL DEFAULT 'member',
  -- Clerk's organization_membership id — informational + traceability.
  clerk_membership_id  TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- One membership row per (org, user) — the natural upsert key the
-- organizationMembership.created handler conflicts on.
CREATE UNIQUE INDEX IF NOT EXISTS org_memberships_org_user_uidx
  ON org_memberships (org_id, user_id);

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS org_memberships_user_idx
  ON org_memberships (user_id);

--> statement-breakpoint

-- Deny-by-default: no GRANT to blitz_api_app. Only adminDb
-- (blitz_migrator, BYPASSRLS) reads/writes this table.
ALTER TABLE org_memberships ENABLE ROW LEVEL SECURITY;

--> statement-breakpoint

ALTER TABLE org_memberships FORCE ROW LEVEL SECURITY;
