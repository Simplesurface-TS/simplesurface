-- Gate 5.1 (provenance — licence storage): at Gate 0, excludeCopyrighted was set
-- to FALSE on the stated justification that the tag's obligation is CITATION and
-- "every series admitted here gets fredAttributionText attached and it is not
-- strippable downstream." That promise was never actually kept — fredLicence()
-- existed and was tested, but was never called anywhere in the sync, and no row
-- carried a licence value. This column is what makes the Gate 0 promise true.
--
-- Nullable, FRED-only: World Bank has no tag system and no analogous obligation —
-- a WB row's licence is not merely "unknown", it is a category that does not
-- apply, so NULL (not 'unrestricted') is the honest value for it.
--
-- Four values, not two (CPO review, 2026-08-23): verified live against
-- /tags?tag_group_id=cc that FRED's licence tags partition the catalog into
-- three groups, not one — 'public-domain-citation-requested' (the largest tier)
-- and 'pre-approval-required' (the most restrictive) both existed and were both
-- silently collapsed into "unrestricted" by the pre-Gate-5 fredLicence(). See
-- FRED_PUBLIC_DOMAIN_TAG / FRED_PREAPPROVAL_TAG (fred/types.ts) and fredLicence()
-- (fred/normalize.ts).
--
-- Existing FRED rows are backfilled to NULL here, not to a guessed value — this
-- migration cannot call the FRED API. A resync (sync:fred-catalog) populates the
-- real value for every existing row, from tags the sync already fetches per
-- release (no extra calls).
ALTER TABLE indicators ADD COLUMN licence text;
--> statement-breakpoint
ALTER TABLE indicators ADD CONSTRAINT indicators_licence_check CHECK (
  licence IS NULL OR licence IN (
    'unrestricted',
    'public-domain-citation-requested',
    'citation-required',
    'pre-approval-required'
  )
);
--> statement-breakpoint
ALTER TABLE indicators ADD CONSTRAINT indicators_licence_provider_check CHECK (
  provider_id = 'fred' OR licence IS NULL
);
