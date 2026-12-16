-- Migration 0050: access_requests approval state.
--
-- Sprint follow-up to 0048 (soft beta-gate lead capture). The public
-- `/request-access` page captures leads into access_requests; this
-- migration adds the columns the admin "Access requests" surface needs
-- to ACT on a lead — approve it (which sends a Clerk invitation) and
-- record who approved it and when.
--
--   status               'pending' (default) | 'approved'. A lead
--                        starts pending; the admin Approve action flips
--                        it to approved after the Clerk invitation is
--                        created. Plain text (not an enum) to match the
--                        codebase convention for low-cardinality status
--                        columns and to keep future states cheap to add.
--   approved_at          set to now() when the row is approved; NULL
--                        while pending.
--   approved_by_user_id  the platform admin (users.id) who approved.
--                        NULL while pending. No FK constraint — this is
--                        an audit pointer, and we never want a users-row
--                        deletion to block reading the lead history; the
--                        admin_audit_log row carries the durable record.
--
-- Soft gate UNCHANGED: this does NOT restrict Clerk sign-up. Approving a
-- lead is a convenience that emails them an invite link; sign-up stays
-- open on the app subdomain. RLS posture is unchanged (deny-by-default,
-- no policy) — every read/write still goes through adminDb (BYPASSRLS).
--
-- Idempotent: IF NOT EXISTS guards so a re-run is a no-op.

ALTER TABLE "access_requests" ADD COLUMN IF NOT EXISTS "status" text NOT NULL DEFAULT 'pending';

--> statement-breakpoint

ALTER TABLE "access_requests" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;

--> statement-breakpoint

ALTER TABLE "access_requests" ADD COLUMN IF NOT EXISTS "approved_by_user_id" uuid;
