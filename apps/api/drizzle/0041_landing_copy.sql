-- Migration 0041: landing_copy — admin-editable copy for the public
-- marketing landing page.
--
-- Sprint 19 follow-up: the App Owner needs to tune body copy on
-- simplesurface.ai without a redeploy. The marketing surface lives
-- in apps/web/components/marketing/landing-page.tsx (hardcoded
-- JSX, iterated heavily by the marketing branch family). To avoid
-- a CMS-shaped refactor that would collide with that work, we add
-- a slug → body override table: a small set of strings on the
-- landing page are wrapped in a `<Copy>` server component that
-- reads from this table at request time and falls back to the
-- hardcoded default when no row exists. Edits become live within
-- one Next.js revalidate cycle (~60s) — no deploy.
--
-- Read boundary:
--   The marketing landing is public — anyone can GET the copy map.
--   The public SELECT policy is `USING (true)` so the runtime role
--   (`blitz_api_app`, NO BYPASSRLS) can read every row without
--   needing the admin handle. There's no PII or business logic in
--   this table; the body is whatever the admin chose to publish.
--
-- Write boundary:
--   No INSERT / UPDATE / DELETE policy → under the runtime role,
--   writes are blocked. Edits only happen through the admin route
--   `PUT /admin/landing/copy/:slug`, which goes via `adminDb`
--   (BYPASSRLS) — same path every other admin write uses. The
--   `requirePlatformAdmin` preHandler audits every edit before the
--   route body runs.
--
-- Slug shape:
--   Dotted-namespace strings like `hero.h1.prefix`, `pillar.canvas.title`,
--   `cta.primary`. The frontend's `<Copy slug="..." fallback="..." />`
--   passes the same slugs; the API just stores whatever the admin saved.
--   No enum at the DB layer — the slug set is owned by the frontend
--   (so adding a new wrappable string doesn't require a migration).
--
-- Audit:
--   Edits write `admin.landing_copy.update` rows to admin_audit_log
--   via the standard `requirePlatformAdmin` preHandler. The audit
--   metadata carries `before` and `after` snapshots so the audit log
--   tab can show diff trails.

CREATE TABLE landing_copy (
  -- Frontend-owned slug. Length kept generous so future dotted
  -- namespaces (e.g. `pricing.tier.enterprise.bullet.3`) fit.
  slug TEXT PRIMARY KEY,

  -- The rendered body. Plain text + newlines — the frontend
  -- decides how to split multi-line slugs (rotations, bullet
  -- arrays) on newlines.
  body TEXT NOT NULL,

  -- Who last published. NOT NULL — every edit attributes to a
  -- real users row. Matches the actor_user_id column on
  -- admin_audit_log so the audit-log tab can join the two.
  updated_by_user_id UUID NOT NULL REFERENCES users(id),

  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

--> statement-breakpoint

-- Enable + FORCE RLS — same defense-in-depth posture as
-- admin_audit_log. FORCE prevents table-owner bypass; only roles
-- with explicit BYPASSRLS skip policies (the migrator / adminDb).
ALTER TABLE landing_copy ENABLE ROW LEVEL SECURITY;
ALTER TABLE landing_copy FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Public SELECT policy — the runtime role can read every row.
-- This is intentional: the marketing landing is public, so the
-- copy that renders on it is too.
CREATE POLICY landing_copy_public_read ON landing_copy
  FOR SELECT
  USING (true);

--> statement-breakpoint

-- No INSERT / UPDATE / DELETE policy. Under the runtime role this
-- blocks every write; admin edits go through `adminDb` (BYPASSRLS).
-- The ESLint adminDb ban + the route-level `requirePlatformAdmin`
-- preHandler are the higher layers that keep the write path
-- correct; this is the load-bearing DB-level guarantee.
