-- Migration 0048: access_requests — soft beta-gate email capture for
-- the public marketing site.
--
-- During limited beta the marketing apex (simplesurface.ai) routes
-- visitors to `/request-access` (an email-capture page) instead of
-- direct Clerk sign-up. This table holds the captured leads. The
-- gate is SOFT — the app subdomain keeps `/sign-up` open; this is the
-- lead-collection backing store, not an auth control.
--
-- Read/write boundary (deny-by-default):
--   RLS is ENABLED + FORCED with NO policy at all. Under the runtime
--   role (`blitz_api_app`, NO BYPASSRLS) every SELECT / INSERT /
--   UPDATE / DELETE is therefore blocked. There is no public read of
--   the lead list, and the public capture endpoint
--   (POST /landing/request-access) writes via `adminDb` (BYPASSRLS),
--   matching how every other unauthenticated write in this codebase
--   reaches a deny-by-default table. There is no user context on the
--   capture request, so withRLS is not applicable. Reading the leads
--   back out is an admin-only concern (adminDb).
--
-- FORCE prevents table-owner bypass; only roles with explicit
-- BYPASSRLS skip policies (the migrator / adminDb). Same
-- defense-in-depth posture as admin_audit_log + landing_copy.

CREATE TABLE "access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text,
	"email" text NOT NULL,
	"source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint

-- Case-insensitive unique index on email. Backs the endpoint's
-- soft-dedupe (onConflictDoNothing on lower(email)) so a repeated
-- address is a no-op and existence never leaks.
CREATE UNIQUE INDEX "access_requests_email_lower_unique" ON "access_requests" (lower("email"));

--> statement-breakpoint

ALTER TABLE "access_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "access_requests" FORCE ROW LEVEL SECURITY;

--> statement-breakpoint

-- Deny-by-default: NO SELECT / INSERT / UPDATE / DELETE policy. Under
-- the runtime role this blocks every operation; the public capture
-- endpoint writes through `adminDb` (BYPASSRLS), and lead readout is
-- admin-only (adminDb). The ESLint adminDb ban + the route boundary
-- are the higher layers; this is the load-bearing DB-level guarantee.
