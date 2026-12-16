import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  date,
  doublePrecision,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

export const indicators = pgTable(
  "indicators",
  {
    /**
     * "world-bank" or "fred" — the seam a new provider extends without
     * touching WB rows. No `.default(...)` here (review fix 2): the DB
     * column has no default either, on purpose — a future insert that
     * forgets this field must fail to compile/write, not silently become a
     * World Bank row. State it explicitly at every write site.
     */
    providerId: text("provider_id").notNull(),
    /**
     * WB: the source database id (e.g. "2" = WDI), matching the pre-Gate-1
     * meaning exactly. FRED: the release id (e.g. "234" = World Development
     * Indicators) — release matches WB's source-database granularity and is
     * the dedup signal for the FRED/WB/OECD/IMF overlap problem, not a
     * synthetic "fred" constant.
     */
    datasetId: text("dataset_id").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    unit: text("unit").notNull().default(""),
    variantLabel: text("variant_label").notNull().default(""),
    datasetName: text("dataset_name").notNull(),
    /** The upstream publisher behind a re-published series (BLS, OECD, US BEA, ...). NULL for a WB row — WB is its own publisher. */
    upstreamSourceName: text("upstream_source_name"),
    /**
     * `FredLicence` (fred/normalize.ts) as a string, or NULL for a WB row —
     * WB has no tag system and no analogous obligation, so NULL means "not
     * applicable", not "unknown" (migration 0008, Gate 5).
     */
    licence: text("licence"),
    /**
     * Dimensions bound INTO the concept itself, not supplied at query time.
     * WB indicators bind none — country is a query parameter — so this is
     * always `{}`. A FRED series like DEXINUS bins {"iso3": "IND"} here
     * because FRED's geography lives in the series id/tags, not in a
     * request parameter; a genuinely global FRED series (DCOILWTICO) is
     * also `{}`. This is what lets country-relevance ranking treat both
     * providers with one rule instead of special-casing FRED.
     */
    dimensions: jsonb("dimensions").notNull().default({}),
    topics: jsonb("topics").notNull().default([]),
    inDefaultCorpus: boolean("in_default_corpus").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    familyStem: text("family_stem").notNull(),
    /**
     * Moved here from the dataset (`sources.native_frequency`, one value per
     * WB source database) because frequency is a SERIES property, not a
     * dataset one — FRED's D/W/BW/M/Q/SA/A can all appear inside a single
     * release. WB's old dataset-level placement was a modelling shortcut
     * that happened to hold, not a fact about frequency.
     */
    nativeFrequency: varchar("native_frequency", { length: 2 }).notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
    /**
     * Set when `warmCoverage` gets a definitive WB not-found for this
     * indicator (closeout brief item 4) — never guessed, never a hardcoded
     * list. Cleared the moment a later warm succeeds. `syncCatalog`
     * preserves `inDefaultCorpus` while this is set, so a routine resync
     * does not silently resurrect a confirmed-dead indicator.
     */
    wbConfirmedMissingAt: timestamp("wb_confirmed_missing_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.providerId, t.datasetId, t.code] })]
);

export const sources = pgTable("sources", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  wbLastUpdated: date("wb_last_updated"),
  includeByDefault: boolean("include_by_default").notNull().default(false),
  nativeFrequency: char("native_frequency", { length: 1 }).notNull().default("A"),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
});

export const countries = pgTable("countries", {
  iso3: text("iso3").primaryKey(),
  iso2: text("iso2").notNull(),
  name: text("name").notNull(),
  regionId: text("region_id").notNull(),
  regionName: text("region_name").notNull(),
  incomeLevel: text("income_level").notNull(),
  isAggregate: boolean("is_aggregate").notNull().default(false),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
});

/**
 * `dimensions` is the RESOLVED dimensions of the actual series (contrast
 * `indicators.dimensions`, which is what's bound into the concept). For a
 * WB row this is always `{"iso3": "..."}`; for a FRED row it mirrors
 * whatever `indicators.dimensions` bound, since a FRED series has nothing
 * left to resolve at read time. `dimensionHash` is a DB-GENERATED column
 * (`md5(dimensions::text)`), not application-computed — see the 0007
 * migration's header comment for why that's what keeps a future write from
 * silently drifting out of sync with the backfilled rows. `iso3` stays a
 * real, nullable, FK'd column alongside `dimensions` (not derived from it)
 * — the WB read path in series.ts is unchanged and keeps using it directly;
 * NULL for a zero-dimension FRED row, which a nullable FK simply doesn't
 * check.
 */
export const indicatorCoverage = pgTable(
  "indicator_coverage",
  {
    providerId: text("provider_id").notNull(),
    datasetId: text("dataset_id").notNull(),
    indicatorCode: text("indicator_code").notNull(),
    dimensions: jsonb("dimensions").notNull().default({}),
    dimensionHash: text("dimension_hash")
      .notNull()
      .generatedAlwaysAs(sql`md5(dimensions::text)`),
    iso3: text("iso3").references(() => countries.iso3),
    latestPeriod: text("latest_period"),
    hasData: boolean("has_data").notNull().default(false),
    warmedAt: timestamp("warmed_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.providerId, t.datasetId, t.indicatorCode, t.dimensionHash] })]
);

export const observations = pgTable(
  "observations",
  {
    providerId: text("provider_id").notNull(),
    datasetId: text("dataset_id").notNull(),
    indicatorCode: text("indicator_code").notNull(),
    dimensions: jsonb("dimensions").notNull().default({}),
    dimensionHash: text("dimension_hash")
      .notNull()
      .generatedAlwaysAs(sql`md5(dimensions::text)`),
    iso3: text("iso3").references(() => countries.iso3),
    period: text("period").notNull(),
    /** Widened from char(1) — FRED's "BW"/"SA" don't fit one character. */
    frequency: varchar("frequency", { length: 2 }).notNull(),
    value: doublePrecision("value"),
  },
  (t) => [
    primaryKey({
      columns: [t.providerId, t.datasetId, t.indicatorCode, t.dimensionHash, t.period, t.frequency],
    }),
  ]
);

export const seriesCache = pgTable(
  "series_cache",
  {
    providerId: text("provider_id").notNull(),
    datasetId: text("dataset_id").notNull(),
    indicatorCode: text("indicator_code").notNull(),
    dimensions: jsonb("dimensions").notNull().default({}),
    dimensionHash: text("dimension_hash")
      .notNull()
      .generatedAlwaysAs(sql`md5(dimensions::text)`),
    iso3: text("iso3").references(() => countries.iso3),
    wbLastUpdated: date("wb_last_updated"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    frequency: varchar("frequency", { length: 2 }).notNull(),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.providerId, t.datasetId, t.indicatorCode, t.dimensionHash, t.frequency],
    }),
  ]
);

export const userFavourites = pgTable("user_favourites", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  label: text("label").notNull(),
  indicatorCode: text("indicator_code").notNull(),
  providerId: text("provider_id").notNull(),
  datasetId: text("dataset_id").notNull(),
  iso3List: text("iso3_list").array().notNull(),
  periodStart: text("period_start").notNull(),
  periodEnd: text("period_end").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const searchHistory = pgTable("search_history", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  query: text("query").notNull(),
  chosenIndicatorCode: text("chosen_indicator_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
