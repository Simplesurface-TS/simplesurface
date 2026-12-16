-- Migration 0049: make official Moe experts readable under RLS.
--
-- BUG (observed in prod 2026-05-26): GET /api/experts returns
-- officialCount: 0 for every normal user, even though migration 0035
-- seeded 5 active official experts (confirmed present + active in the
-- DB via a BYPASSRLS query: total=5, active=5).
--
-- Root cause: moe_experts has FORCE ROW LEVEL SECURITY with a single
-- policy `moe_experts_owner_access`:
--     USING (owner_user_id = app_current_user_id())
-- The list handler's "official pass" selects WHERE is_official = true,
-- but RLS ANDs its USING predicate onto that query, yielding
--     is_official = true AND owner_user_id = <caller>
-- Official experts are owned by the sentinel `simplesurface-system`
-- user, so owner_user_id never equals the caller and the official pass
-- always returns zero rows. Migration 0034's note assumed the explicit
-- is_official pass would surface them; it cannot, because a WHERE clause
-- does not bypass RLS.
--
-- Fix: an additive, SELECT-only permissive policy that makes
-- is_official rows readable to every authenticated caller. Permissive
-- policies are OR'd, so SELECT visibility becomes
--     (owner_user_id = app_current_user_id()) OR (is_official = true)
-- Writes (INSERT/UPDATE/DELETE) remain governed solely by
-- moe_experts_owner_access (owner-only), so official experts stay
-- read-only to everyone but the sentinel owner — matching the app-layer
-- assertOwnership gate.
--
-- Cascade: moe_expert_variables and moe_steps gate on
--     EXISTS (SELECT 1 FROM moe_experts e WHERE e.id = expert_id)
-- That inner SELECT is itself subject to moe_experts RLS, so once
-- official parents are readable, official variables + steps become
-- readable too — no separate child policy needed.
--
-- Idempotent: guarded by a pg_policies existence check.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'moe_experts'
      AND policyname = 'moe_experts_official_readable'
  ) THEN
    CREATE POLICY moe_experts_official_readable
      ON moe_experts
      FOR SELECT
      USING (is_official = true);
  END IF;
END
$$;
