-- A World Bank indicator code is only unique within a source. Preserve every
-- source-specific series instead of silently selecting one with the same code.
ALTER TABLE indicator_coverage ADD COLUMN source_id text;
--> statement-breakpoint
ALTER TABLE observations ADD COLUMN source_id text;
--> statement-breakpoint
ALTER TABLE series_cache ADD COLUMN source_id text;
--> statement-breakpoint
ALTER TABLE user_favourites ADD COLUMN source_id text;
--> statement-breakpoint
UPDATE indicator_coverage coverage
SET source_id = indicators.source_id
FROM indicators
WHERE indicators.code = coverage.indicator_code;
--> statement-breakpoint
UPDATE observations observation
SET source_id = indicators.source_id
FROM indicators
WHERE indicators.code = observation.indicator_code;
--> statement-breakpoint
UPDATE series_cache cache
SET source_id = indicators.source_id
FROM indicators
WHERE indicators.code = cache.indicator_code;
--> statement-breakpoint
UPDATE user_favourites favourite
SET source_id = indicators.source_id
FROM indicators
WHERE indicators.code = favourite.indicator_code;
--> statement-breakpoint
ALTER TABLE indicator_coverage ALTER COLUMN source_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN source_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN source_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN source_id SET NOT NULL;
--> statement-breakpoint
ALTER TABLE indicator_coverage DROP CONSTRAINT indicator_coverage_indicator_code_fkey;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_indicator_code_fkey;
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_indicator_code_fkey;
--> statement-breakpoint
ALTER TABLE user_favourites DROP CONSTRAINT user_favourites_indicator_code_fkey;
--> statement-breakpoint
ALTER TABLE indicator_coverage DROP CONSTRAINT indicator_coverage_pkey;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_pkey;
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_pkey;
--> statement-breakpoint
ALTER TABLE indicators DROP CONSTRAINT indicators_pkey;
--> statement-breakpoint
ALTER TABLE indicators ADD CONSTRAINT indicators_pkey PRIMARY KEY (source_id, code);
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD CONSTRAINT indicator_coverage_pkey PRIMARY KEY (source_id, indicator_code, iso3);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_pkey PRIMARY KEY (source_id, indicator_code, iso3, period, frequency);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_pkey PRIMARY KEY (source_id, indicator_code, iso3, frequency);
--> statement-breakpoint
ALTER TABLE indicator_coverage ADD CONSTRAINT indicator_coverage_indicator_fkey FOREIGN KEY (source_id, indicator_code) REFERENCES indicators(source_id, code);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_indicator_fkey FOREIGN KEY (source_id, indicator_code) REFERENCES indicators(source_id, code);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_indicator_fkey FOREIGN KEY (source_id, indicator_code) REFERENCES indicators(source_id, code);
--> statement-breakpoint
ALTER TABLE user_favourites ADD CONSTRAINT user_favourites_indicator_fkey FOREIGN KEY (source_id, indicator_code) REFERENCES indicators(source_id, code);
--> statement-breakpoint
CREATE INDEX indicators_code_idx ON indicators (code);
--> statement-breakpoint
CREATE INDEX indicator_coverage_source_code_has_data_idx ON indicator_coverage (source_id, indicator_code, has_data);
