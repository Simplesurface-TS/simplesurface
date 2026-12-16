import { sql } from "drizzle-orm";
import type { Db } from "../db.js";
import { WORLD_BANK_PROVIDER_ID } from "../provider.js";
import { countries, indicators, sources } from "../schema.js";
import { computeFamilyStem, computeUndottedFamilyStems } from "../search/families.js";
import type { WbClient } from "../wb/client.js";
import type { WbCountryRow, WbIndicatorRow, WbSourceRow } from "../wb/types.js";
import { computeVariantLabels, disambiguateDuplicateLabels, extractUnit } from "./labels.js";

const CHUNK_SIZE = 1000;

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

const ARCHIVE_PATTERN = /archive/i;
// Slice A enables 2/3/40/6. Slice B adds 15/20 once the frequency migration is present.
const DEFAULT_SOURCE_IDS = new Set(["2", "3", "40", "6", "15", "20"]);
const SOURCE_FREQUENCIES: Record<string, "A" | "Q" | "M"> = { "15": "M", "20": "Q" };

/**
 * De-duplicate by key before a bulk upsert — Postgres' ON CONFLICT DO UPDATE
 * errors if the same key appears twice in one statement. Last-wins by default.
 */
function dedupeByKey<T, K>(items: T[], keyOf: (item: T) => K): T[] {
  const map = new Map<K, T>();
  for (const item of items) map.set(keyOf(item), item);
  return Array.from(map.values());
}

/**
 * VERIFIED LIVE (2026-07-30): the WB `/indicator` catalog is not globally
 * unique by code — 54 codes are reused across two different source databases
 * (e.g. `CoCA_fexp` exists under both source 88 "Food Prices for Nutrition"
 * and source 93 "FPN Datahub Archive"). None of the 54 collisions involve
 * source=2 (WDI), so the default corpus is unaffected either way — but picking
 * a survivor by arbitrary fetch order is nondeterministic. Prefer the
 * default-corpus row, then the non-archived row, so re-running sync is stable.
 */
export function indicatorKey(datasetId: string, code: string): string {
  return `${datasetId}:${code}`;
}

/** A World Bank code is unique only within its source database. */
function dedupeIndicatorRows(rows: WbIndicatorRow[]): WbIndicatorRow[] {
  return dedupeByKey(rows, (row) => indicatorKey(row.source.id, row.id));
}

export interface CatalogSyncResult {
  indicatorCount: number;
  sourceCount: number;
  countryCount: number;
  defaultCorpusCount: number;
  aggregateCount: number;
}

export function buildIndicatorRow(row: WbIndicatorRow, syncedAt: Date, inDefaultCorpus = false) {
  const datasetName = row.source.value ?? "";
  return {
    providerId: WORLD_BANK_PROVIDER_ID,
    code: row.id,
    name: row.name,
    // WB's own `unit` field is empty on virtually every indicator; the real
    // unit lives inside `name` (see sync/labels.ts). variantLabel needs the
    // whole family in hand, so it's filled in by applyVariantLabels below,
    // once familyStem (incl. undotted clustering) is final.
    unit: extractUnit(row.name),
    variantLabel: "",
    datasetId: row.source.id,
    datasetName,
    // A WB indicator binds no dimension at the concept level — country is a
    // query-time parameter, never baked into identity (brief §6.2).
    dimensions: {},
    topics: row.topics ?? [],
    inDefaultCorpus,
    isArchived: ARCHIVE_PATTERN.test(datasetName),
    familyStem: computeFamilyStem(row.id),
    // Same lookup upsertSources uses for `sources.native_frequency` — moved
    // here too because frequency is a series/indicator property, not a
    // dataset one (see schema.ts). Both must stay in sync with the same
    // SOURCE_FREQUENCIES map so a WB indicator's advertised frequency always
    // matches its dataset's.
    nativeFrequency: SOURCE_FREQUENCIES[row.source.id] ?? "A",
    syncedAt,
  };
}

/**
 * computeFamilyStem is a pure per-code function and can't see sibling codes,
 * so undotted-code clustering (see computeUndottedFamilyStems) has to run as
 * a batch pass over already-built rows, scoped per source — a code in one
 * source must never influence clustering in another. Dotted codes are left
 * exactly as buildIndicatorRow already computed them.
 */
export function applyUndottedFamilyClustering<
  T extends { datasetId: string; code: string; familyStem: string },
>(rows: T[]): void {
  const bySource = new Map<string, T[]>();
  for (const row of rows) {
    if (row.code.includes(".")) continue;
    const existing = bySource.get(row.datasetId);
    if (existing) existing.push(row);
    else bySource.set(row.datasetId, [row]);
  }

  for (const sourceRows of bySource.values()) {
    const stems = computeUndottedFamilyStems(sourceRows.map((r) => r.code));
    for (const row of sourceRows) row.familyStem = stems.get(row.code)!;
  }
}

/**
 * variant_label needs the whole family in hand (brief §2.1), which only
 * exists once familyStem is final — after undotted clustering. Runs over
 * every row (dotted and undotted alike), grouped by (datasetId, familyStem),
 * then a second pass (brief `SPRINTER-BRIEF-SIMPLE-DATA-FIXUPS.md` §2)
 * disambiguates any label that collides with a sibling — under that same
 * (datasetId, familyStem) key, because that is the group the UI renders as
 * one row. Both passes must agree on the key; see the note on
 * `disambiguateDuplicateLabels` for what went wrong when they didn't.
 */
export function applyVariantLabels<
  T extends {
    datasetId: string;
    code: string;
    name: string;
    familyStem: string;
    variantLabel: string;
  },
>(rows: T[]): void {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.datasetId}:${row.familyStem}`;
    const existing = groups.get(key);
    if (existing) existing.push(row);
    else groups.set(key, [row]);
  }

  for (const group of groups.values()) {
    const labels = computeVariantLabels(group.map((r) => ({ code: r.code, name: r.name })));
    for (const row of group) row.variantLabel = labels.get(row.code)!;
  }

  disambiguateDuplicateLabels(rows);
}

export function buildCountryRow(row: WbCountryRow, syncedAt: Date) {
  return {
    iso3: row.id,
    iso2: row.iso2Code,
    name: row.name,
    regionId: row.region.id,
    regionName: row.region.value ?? "",
    incomeLevel: row.incomeLevel?.value ?? "",
    isAggregate: row.region.id === "NA",
    syncedAt,
  };
}

/**
 * Pulls all indicators, sources, and countries from the WB catalog and upserts them.
 * Idempotent: safe to re-run, row counts are stable across repeated calls.
 */
export async function syncCatalog(db: Db, wb: WbClient): Promise<CatalogSyncResult> {
  const [rawIndicatorRows, sourceRows, rawCountryRows] = await Promise.all([
    wb.fetchIndicators(),
    wb.fetchSources(),
    wb.fetchCountries(),
  ]);

  // Concurrent, cache-busted pagination can occasionally observe overlapping
  // snapshots across page boundaries; de-duplicate before counting/upserting.
  // Indicators additionally need a priority tie-break: see dedupeIndicatorRows.
  const countryRows = dedupeByKey(rawCountryRows, (r) => r.id);
  const dedupedSourceRows = dedupeByKey(sourceRows, (r) => r.id);

  const syncedAt = new Date();

  await upsertSources(db, dedupedSourceRows, syncedAt);
  const configuredSources = await db.query.sources.findMany({
    where: (t, { eq }) => eq(t.includeByDefault, true),
    columns: { id: true },
  });
  const defaultSourceIds = configuredSources.map((source) => source.id);
  const defaultSourceCatalogs = await Promise.all(
    defaultSourceIds.map(async (sourceId) => ({
      sourceId,
      rows: await wb.fetchIndicators({ source: sourceId }),
    }))
  );
  const defaultIndicatorKeys = new Set(
    defaultSourceCatalogs.flatMap(({ rows }) =>
      rows.map((row) => indicatorKey(row.source.id, row.id))
    )
  );
  // The global /indicator endpoint currently omits some source databases
  // (including sources 6 and 40). Merge the explicitly fetched default-source
  // catalogs before upserting so the configured corpus is complete.
  const indicatorRows = dedupeIndicatorRows([
    ...rawIndicatorRows,
    ...defaultSourceCatalogs.flatMap(({ rows }) => rows),
  ]);

  await upsertIndicators(db, indicatorRows, defaultIndicatorKeys, syncedAt);
  await upsertCountries(db, countryRows, syncedAt);

  return {
    indicatorCount: indicatorRows.length,
    sourceCount: dedupedSourceRows.length,
    countryCount: countryRows.length,
    defaultCorpusCount: defaultIndicatorKeys.size,
    aggregateCount: countryRows.filter((r) => r.region.id === "NA").length,
  };
}

async function upsertIndicators(
  db: Db,
  indicatorRows: WbIndicatorRow[],
  defaultIndicatorKeys: Set<string>,
  syncedAt: Date
) {
  const rows = indicatorRows.map((r) =>
    buildIndicatorRow(r, syncedAt, defaultIndicatorKeys.has(indicatorKey(r.source.id, r.id)))
  );
  applyUndottedFamilyClustering(rows);
  applyVariantLabels(rows);
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    await db
      .insert(indicators)
      .values(batch)
      .onConflictDoUpdate({
        target: [indicators.providerId, indicators.datasetId, indicators.code],
        set: {
          name: sql`excluded.name`,
          unit: sql`excluded.unit`,
          variantLabel: sql`excluded.variant_label`,
          datasetId: sql`excluded.dataset_id`,
          datasetName: sql`excluded.dataset_name`,
          topics: sql`excluded.topics`,
          nativeFrequency: sql`excluded.native_frequency`,
          // Closeout brief item 4: while `wb_confirmed_missing_at` is set,
          // keep the current (excluded) value instead of the freshly synced
          // one — otherwise a routine catalog resync would silently flip a
          // confirmed-dead indicator's `in_default_corpus` back to true on
          // source-membership alone, undoing what `warmCoverage` proved.
          inDefaultCorpus: sql`CASE WHEN indicators.wb_confirmed_missing_at IS NOT NULL THEN indicators.in_default_corpus ELSE excluded.in_default_corpus END`,
          isArchived: sql`excluded.is_archived`,
          familyStem: sql`excluded.family_stem`,
          syncedAt: sql`excluded.synced_at`,
        },
      });
  }
}

async function upsertSources(db: Db, sourceRows: WbSourceRow[], syncedAt: Date) {
  const rows = sourceRows.map((row) => ({
    id: row.id,
    name: row.name,
    wbLastUpdated: toIsoDate(row.lastupdated),
    includeByDefault: DEFAULT_SOURCE_IDS.has(row.id),
    nativeFrequency: SOURCE_FREQUENCIES[row.id] ?? "A",
    syncedAt,
  }));
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    await db
      .insert(sources)
      .values(batch)
      .onConflictDoUpdate({
        target: sources.id,
        set: {
          name: sql`excluded.name`,
          wbLastUpdated: sql`excluded.wb_last_updated`,
          includeByDefault: sql`excluded.include_by_default`,
          nativeFrequency: sql`excluded.native_frequency`,
          syncedAt: sql`excluded.synced_at`,
        },
      });
  }
}

function toIsoDate(value: string | null | undefined): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

async function upsertCountries(db: Db, countryRows: WbCountryRow[], syncedAt: Date) {
  const rows = dedupeByKey(
    countryRows.map((r) => buildCountryRow(r, syncedAt)),
    (r) => r.iso3
  );
  for (const batch of chunk(rows, CHUNK_SIZE)) {
    await db
      .insert(countries)
      .values(batch)
      .onConflictDoUpdate({
        target: countries.iso3,
        set: {
          iso2: sql`excluded.iso2`,
          name: sql`excluded.name`,
          regionId: sql`excluded.region_id`,
          regionName: sql`excluded.region_name`,
          incomeLevel: sql`excluded.income_level`,
          isAggregate: sql`excluded.is_aggregate`,
          syncedAt: sql`excluded.synced_at`,
        },
      });
  }
}
