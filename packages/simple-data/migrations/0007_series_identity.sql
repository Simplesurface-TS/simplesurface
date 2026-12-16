-- Gate 1 (series identity): generalizes indicators/observations/indicator_coverage/
-- series_cache/user_favourites from a WB-only (source_id, ..., iso3 NOT NULL) shape
-- to (provider_id, dataset_id, ..., dimensions/dimension_hash) so a provider with no
-- country dimension (FRED) is a first-class row instead of being forced through a
-- NOT NULL iso3 column with nowhere honest to point it.
--
-- In-place backfill, not truncate-and-resync (approved 2026-08-20): preserves warmed
-- coverage/series-cache data, which is the expensive thing to rebuild (re-hits the
-- World Bank for hours). Zero data loss for the existing World Bank rows.
--
-- dataset_id keeps World Bank's existing meaning (source database id, e.g. "2" = WDI)
-- for world-bank rows. For the fred provider it will hold the FRED *release* id, not
-- a synthetic "fred" constant — release matches WB's source-database granularity, is
-- free to obtain during the Gate 2 catalog walk (which already fetches
-- /release/series per release), and is the dedup signal for the FRED/WB/OECD/IMF
-- overlap problem (FPCPITOTLZGIND is release 234 = World Development Indicators =
-- the same World Bank indicator under a mangled id). The upstream publisher (BLS,
-- OECD, US BEA, ...) is a separate fact from the release and is recorded in
-- `upstream_source_name`, left NULL here and populated by Gate 2 from
-- /fred/release/sources.
--
-- dimension_hash is a GENERATED column, not application-computed: deriving it from
-- `dimensions` inside Postgres, rather than a hand-rolled hash duplicated in SQL and
-- TypeScript, makes drift between the backfill and future application writes
-- structurally impossible. It is safe to key identity on `dimensions::text` because
-- jsonb (unlike json) does not preserve input key order or whitespace — object keys
-- are canonicalized on storage — so two dimension objects that are semantically
-- equal always serialize identically regardless of how they were built.

-- ============================================================
-- 1. indicators — add provider_id, dimensions, native_frequency,
--    upstream_source_name; rename source_id/source_name.
-- ============================================================
ALTER TABLE indicators ADD COLUMN provider_id text;
--> statement-breakpoint
UPDATE indicators SET provider_id = 'world-bank';
--> statement-breakpoint
ALTER TABLE indicators ALTER COLUMN provider_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE indicators ALTER COLUMN provider_id SET DEFAULT 'world-bank';
--> statement-breakpoint
ALTER TABLE indicators RENAME COLUMN source_id TO dataset_id;
--> statement-breakpoint
ALTER TABLE indicators RENAME COLUMN source_name TO dataset_name;
--> statement-breakpoint
-- Dimensions bound INTO the concept itself (brief required change 2). World Bank
-- indicators bind none (country is supplied at query time): always '{}'. A FRED
-- series like DEXINUS binds {"iso3": "IND"} at the catalog level, because FRED's
-- geography lives in the series id/tags, not in a query parameter.
ALTER TABLE indicators ADD COLUMN dimensions jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE indicators ADD COLUMN upstream_source_name text;
--> statement-breakpoint
-- Frequency moves from the dataset (`sources.native_frequency`, one value per WB
-- source database) onto the series itself: WB's placement was a modelling shortcut
-- that happens to hold because one WB source database is internally one frequency,
-- but FRED's frequency is per-series (D/W/BW/M/Q/SA/A can all appear inside one
-- release). Backfilled from the existing `sources` join so this is a pure
-- relocation, not a value change, for every existing row.
ALTER TABLE indicators ADD COLUMN native_frequency varchar(2);
--> statement-breakpoint
-- No silent 'A' fallback (review fix): sources.native_frequency is itself
-- NOT NULL DEFAULT 'A', so a COALESCE here was dead code — the only way this
-- backfill could produce a guess is an indicator whose dataset_id has no
-- matching sources row. That must not happen silently; fail loudly instead
-- of mislabelling a possibly-non-annual series as annual.
DO $$
DECLARE
  orphan_count integer;
BEGIN
  SELECT count(*) INTO orphan_count
  FROM indicators i
  WHERE NOT EXISTS (SELECT 1 FROM sources s WHERE s.id = i.dataset_id);
  IF orphan_count > 0 THEN
    RAISE EXCEPTION 'migration 0007: % indicators reference a dataset_id with no matching sources row; native_frequency backfill has no honest value for them', orphan_count;
  END IF;
END $$;
--> statement-breakpoint
UPDATE indicators i
SET native_frequency = s.native_frequency
FROM sources s
WHERE s.id = i.dataset_id;
--> statement-breakpoint
ALTER TABLE indicators ALTER COLUMN native_frequency SET NOT NULL;
--> statement-breakpoint
ALTER TABLE indicators ADD CONSTRAINT indicators_native_frequency_check CHECK (native_frequency IN ('D','W','BW','M','Q','SA','A'));
--> statement-breakpoint

-- ============================================================
-- 2. indicator_coverage — add provider_id, dimensions, dimension_hash;
--    rename source_id.
-- ============================================================
ALTER TABLE indicator_coverage ADD COLUMN provider_id text;
--> statement-breakpoint
UPDATE indicator_coverage SET provider_id = 'world-bank';
--> statement-breakpoint
ALTER TABLE indicator_coverage ALTER COLUMN provider_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE indicator_coverage ALTER COLUMN provider_id SET DEFAULT 'world-bank';
--> statement-breakpoint
ALTER TABLE indicator_coverage RENAME COLUMN source_id TO dataset_id;
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD COLUMN dimensions jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
UPDATE indicator_coverage SET dimensions = jsonb_build_object('iso3', iso3) WHERE iso3 IS NOT NULL;
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD COLUMN dimension_hash text GENERATED ALWAYS AS (md5(dimensions::text)) STORED;
--> statement-breakpoint

-- ============================================================
-- 3. observations — same shape as indicator_coverage, plus widen frequency
--    to fit FRED's D/W/BW/SA codes (char(1) physically cannot hold "BW"/"SA").
-- ============================================================
ALTER TABLE observations ADD COLUMN provider_id text;
--> statement-breakpoint
UPDATE observations SET provider_id = 'world-bank';
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN provider_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN provider_id SET DEFAULT 'world-bank';
--> statement-breakpoint
ALTER TABLE observations RENAME COLUMN source_id TO dataset_id;
--> statement-breakpoint
ALTER TABLE observations ADD COLUMN dimensions jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
UPDATE observations SET dimensions = jsonb_build_object('iso3', iso3) WHERE iso3 IS NOT NULL;
--> statement-breakpoint
ALTER TABLE observations ADD COLUMN dimension_hash text GENERATED ALWAYS AS (md5(dimensions::text)) STORED;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_frequency_check;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN frequency TYPE varchar(2) USING frequency::varchar(2);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_frequency_check CHECK (frequency IN ('D','W','BW','M','Q','SA','A'));
--> statement-breakpoint

-- ============================================================
-- 4. series_cache — same shape as observations.
-- ============================================================
ALTER TABLE series_cache ADD COLUMN provider_id text;
--> statement-breakpoint
UPDATE series_cache SET provider_id = 'world-bank';
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN provider_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN provider_id SET DEFAULT 'world-bank';
--> statement-breakpoint
ALTER TABLE series_cache RENAME COLUMN source_id TO dataset_id;
--> statement-breakpoint
ALTER TABLE series_cache ADD COLUMN dimensions jsonb NOT NULL DEFAULT '{}';
--> statement-breakpoint
UPDATE series_cache SET dimensions = jsonb_build_object('iso3', iso3) WHERE iso3 IS NOT NULL;
--> statement-breakpoint
ALTER TABLE series_cache ADD COLUMN dimension_hash text GENERATED ALWAYS AS (md5(dimensions::text)) STORED;
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_frequency_check;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN frequency TYPE varchar(2) USING frequency::varchar(2);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_frequency_check CHECK (frequency IN ('D','W','BW','M','Q','SA','A'));
--> statement-breakpoint

-- ============================================================
-- 5. user_favourites — add provider_id, rename source_id. No dimensions/PK
--    change: `id` stays the primary key, iso3_list is a data column, not a
--    key column, so it has no NULL-in-PK problem to solve.
-- ============================================================
ALTER TABLE user_favourites ADD COLUMN provider_id text;
--> statement-breakpoint
UPDATE user_favourites SET provider_id = 'world-bank';
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN provider_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN provider_id SET DEFAULT 'world-bank';
--> statement-breakpoint
ALTER TABLE user_favourites RENAME COLUMN source_id TO dataset_id;
--> statement-breakpoint

-- ============================================================
-- 6. Drop every FK/PK that depends on indicators' old (source_id, code) PK,
--    relax iso3 to nullable now that it's leaving those PKs, then rebuild
--    indicators' PK first (children FK to it) and children's PKs/FKs after.
--    Same drop-everything-then-rebuild-parent-first order as 0004.
-- ============================================================
ALTER TABLE indicator_coverage DROP CONSTRAINT indicator_coverage_indicator_fkey;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_indicator_fkey;
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_indicator_fkey;
--> statement-breakpoint
ALTER TABLE user_favourites DROP CONSTRAINT user_favourites_indicator_fkey;
--> statement-breakpoint
ALTER TABLE indicator_coverage DROP CONSTRAINT indicator_coverage_pkey;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_pkey;
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_pkey;
--> statement-breakpoint
ALTER TABLE indicators DROP CONSTRAINT indicators_pkey;
--> statement-breakpoint

-- iso3 stays a real, indexable, FK'd column (kept for the ~48 call sites in
-- series.ts that are correctly WB-shaped and unchanged by this migration) but
-- can no longer be NOT NULL now that a zero-dimension FRED row has nothing to
-- put there. A nullable FK column is simply unchecked when NULL, so World
-- Bank rows keep full referential integrity and FRED rows are unconstrained —
-- a relaxation of where integrity is enforced, not a loss of it.
ALTER TABLE indicator_coverage ALTER COLUMN iso3 DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN iso3 DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN iso3 DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE indicators ADD CONSTRAINT indicators_pkey PRIMARY KEY (provider_id, dataset_id, code);
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD CONSTRAINT indicator_coverage_pkey PRIMARY KEY (provider_id, dataset_id, indicator_code, dimension_hash);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_pkey PRIMARY KEY (provider_id, dataset_id, indicator_code, dimension_hash, period, frequency);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_pkey PRIMARY KEY (provider_id, dataset_id, indicator_code, dimension_hash, frequency);
--> statement-breakpoint

ALTER TABLE indicator_coverage ADD CONSTRAINT indicator_coverage_indicator_fkey FOREIGN KEY (provider_id, dataset_id, indicator_code) REFERENCES indicators(provider_id, dataset_id, code);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_indicator_fkey FOREIGN KEY (provider_id, dataset_id, indicator_code) REFERENCES indicators(provider_id, dataset_id, code);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_indicator_fkey FOREIGN KEY (provider_id, dataset_id, indicator_code) REFERENCES indicators(provider_id, dataset_id, code);
--> statement-breakpoint
ALTER TABLE user_favourites ADD CONSTRAINT user_favourites_indicator_fkey FOREIGN KEY (provider_id, dataset_id, indicator_code) REFERENCES indicators(provider_id, dataset_id, code);
--> statement-breakpoint

-- ============================================================
-- 7. Indexes: drop the ones keyed by the old column names, add equivalents
--    on the new columns (provider_id leads, since it's now part of identity).
-- ============================================================
DROP INDEX IF EXISTS indicators_source_id_idx;
--> statement-breakpoint
CREATE INDEX indicators_provider_dataset_idx ON indicators (provider_id, dataset_id);
--> statement-breakpoint
DROP INDEX IF EXISTS indicator_coverage_source_code_has_data_idx;
--> statement-breakpoint
CREATE INDEX indicator_coverage_dataset_code_has_data_idx ON indicator_coverage (provider_id, dataset_id, indicator_code, has_data);
--> statement-breakpoint

-- iso3 was only ever indexed as part of the old PKs (0001/0004); dropping it
-- from the PK in section 6 above leaves it completely unindexed. Without this,
-- every WB read filtering (indicator_code, iso3) — the ~48 call sites in
-- series.ts that stayed WB-shaped on purpose — degrades from an exact PK hit
-- to a (provider_id, dataset_id) range scan filtered in memory: for
-- observations, roughly one indicator's full country x year grid (~16,000
-- rows) scanned to return the ~65 rows for one country (review fix 1).
-- indicator_coverage keeps its existing has_data index and is small per
-- indicator (~250 rows) either way, so it's deliberately left alone here.
CREATE INDEX observations_dataset_code_iso3_idx ON observations (provider_id, dataset_id, indicator_code, iso3);
--> statement-breakpoint
CREATE INDEX series_cache_dataset_code_iso3_idx ON series_cache (provider_id, dataset_id, indicator_code, iso3);
--> statement-breakpoint

-- ============================================================
-- 8. Constraints: iso3 and dimensions->>'iso3' must never drift apart
--    (review fix 3). A WB write path that sets one and forgets the other
--    is the exact failure mode that silently collapses every country's
--    rows for an indicator onto one PK via a shared '{}' hash — this makes
--    that a rejected write instead of a corrupted one. IS NOT DISTINCT FROM
--    passes the NULL/NULL case, so a zero-dimension FRED row is unaffected.
-- ============================================================
ALTER TABLE observations ADD CONSTRAINT observations_iso3_dimensions_check CHECK (iso3 IS NOT DISTINCT FROM (dimensions ->> 'iso3'));
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_iso3_dimensions_check CHECK (iso3 IS NOT DISTINCT FROM (dimensions ->> 'iso3'));
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD CONSTRAINT indicator_coverage_iso3_dimensions_check CHECK (iso3 IS NOT DISTINCT FROM (dimensions ->> 'iso3'));
--> statement-breakpoint

-- ============================================================
-- 9. Drop provider_id defaults now that every existing row is backfilled
--    (review fix 2). The default's only remaining effect after backfill is
--    to silently mislabel a future insert that forgets provider_id as a
--    World Bank row — precisely the provider dimension this gate exists to
--    create, corrupted with no constraint to catch it. Every future writer
--    must state its provider explicitly, exactly as every WB write site
--    already states `dimensions: {iso3}` explicitly rather than leaning on
--    that column's own '{}' default.
-- ============================================================
ALTER TABLE indicators ALTER COLUMN provider_id DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE indicator_coverage ALTER COLUMN provider_id DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN provider_id DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN provider_id DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN provider_id DROP DEFAULT;
