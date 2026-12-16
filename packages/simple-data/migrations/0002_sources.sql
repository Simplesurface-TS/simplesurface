CREATE TABLE sources (
  id text PRIMARY KEY,
  name text NOT NULL,
  wb_last_updated date,
  include_by_default boolean NOT NULL DEFAULT false,
  native_frequency char(1) NOT NULL DEFAULT 'A',
  synced_at timestamptz NOT NULL,
  CONSTRAINT sources_native_frequency_check CHECK (native_frequency IN ('A', 'Q', 'M'))
);
--> statement-breakpoint
CREATE INDEX sources_include_by_default_idx ON sources (include_by_default);
