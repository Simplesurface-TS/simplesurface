CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TABLE indicators (
  code text PRIMARY KEY,
  name text NOT NULL,
  unit text NOT NULL DEFAULT '',
  source_id text NOT NULL,
  source_name text NOT NULL,
  topics jsonb NOT NULL DEFAULT '[]',
  in_default_corpus boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  family_stem text NOT NULL,
  synced_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX indicators_name_fts_idx ON indicators USING gin (to_tsvector('english', name));
--> statement-breakpoint
CREATE INDEX indicators_name_trgm_idx ON indicators USING gin (name gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX indicators_family_stem_idx ON indicators (family_stem);
--> statement-breakpoint
CREATE INDEX indicators_source_id_idx ON indicators (source_id);
--> statement-breakpoint
CREATE TABLE countries (
  iso3 text PRIMARY KEY,
  iso2 text NOT NULL,
  name text NOT NULL,
  region_id text NOT NULL,
  region_name text NOT NULL,
  income_level text NOT NULL,
  is_aggregate boolean NOT NULL DEFAULT false,
  synced_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE indicator_coverage (
  indicator_code text NOT NULL REFERENCES indicators(code),
  iso3 text NOT NULL REFERENCES countries(iso3),
  latest_year integer,
  has_data boolean NOT NULL DEFAULT false,
  warmed_at timestamptz NOT NULL,
  PRIMARY KEY (indicator_code, iso3)
);
--> statement-breakpoint
CREATE INDEX indicator_coverage_code_has_data_idx ON indicator_coverage (indicator_code, has_data);
--> statement-breakpoint
CREATE TABLE observations (
  indicator_code text NOT NULL REFERENCES indicators(code),
  iso3 text NOT NULL REFERENCES countries(iso3),
  year integer NOT NULL,
  value double precision,
  PRIMARY KEY (indicator_code, iso3, year)
);
--> statement-breakpoint
CREATE TABLE series_cache (
  indicator_code text NOT NULL REFERENCES indicators(code),
  iso3 text NOT NULL REFERENCES countries(iso3),
  wb_last_updated date,
  fetched_at timestamptz NOT NULL,
  period_start integer NOT NULL,
  period_end integer NOT NULL,
  PRIMARY KEY (indicator_code, iso3)
);
--> statement-breakpoint
CREATE TABLE user_favourites (
  id serial PRIMARY KEY,
  user_id text NOT NULL,
  label text NOT NULL,
  indicator_code text NOT NULL REFERENCES indicators(code),
  iso3_list text[] NOT NULL,
  period_start integer NOT NULL,
  period_end integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX user_favourites_user_id_idx ON user_favourites (user_id);
--> statement-breakpoint
CREATE TABLE search_history (
  id serial PRIMARY KEY,
  user_id text NOT NULL,
  query text NOT NULL,
  chosen_indicator_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX search_history_user_id_idx ON search_history (user_id);
