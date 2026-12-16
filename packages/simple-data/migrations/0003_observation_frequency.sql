ALTER TABLE indicator_coverage RENAME COLUMN latest_year TO latest_period;
--> statement-breakpoint
ALTER TABLE indicator_coverage ALTER COLUMN latest_period TYPE text USING latest_period::text;
--> statement-breakpoint
ALTER TABLE observations DROP CONSTRAINT observations_pkey;
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN year TYPE text USING year::text;
--> statement-breakpoint
ALTER TABLE observations RENAME COLUMN year TO period;
--> statement-breakpoint
ALTER TABLE observations ADD COLUMN frequency char(1) NOT NULL DEFAULT 'A';
--> statement-breakpoint
ALTER TABLE observations ALTER COLUMN frequency DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_pkey PRIMARY KEY (indicator_code, iso3, period, frequency);
--> statement-breakpoint
ALTER TABLE observations ADD CONSTRAINT observations_frequency_check CHECK (frequency IN ('A', 'Q', 'M'));
--> statement-breakpoint
ALTER TABLE series_cache DROP CONSTRAINT series_cache_pkey;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN period_start TYPE text USING period_start::text;
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN period_end TYPE text USING period_end::text;
--> statement-breakpoint
ALTER TABLE series_cache ADD COLUMN frequency char(1) NOT NULL DEFAULT 'A';
--> statement-breakpoint
ALTER TABLE series_cache ALTER COLUMN frequency DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_pkey PRIMARY KEY (indicator_code, iso3, frequency);
--> statement-breakpoint
ALTER TABLE series_cache ADD CONSTRAINT series_cache_frequency_check CHECK (frequency IN ('A', 'Q', 'M'));
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN period_start TYPE text USING period_start::text;
--> statement-breakpoint
ALTER TABLE user_favourites ALTER COLUMN period_end TYPE text USING period_end::text;
