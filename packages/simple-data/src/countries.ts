import { asc, eq } from "drizzle-orm";
import { countries } from "./schema.js";
import type { Db } from "./db.js";

export interface CatalogCountry {
  iso3: string;
  name: string;
}

/**
 * Real countries only — World Bank aggregates ("Africa", "World", "Arab
 * World", 78 of the catalog's 295 `countries` rows) are excluded here so
 * every caller gets the same true set by construction, rather than each
 * reimplementing the `is_aggregate = false` filter `warmCoverage` already
 * applies (countries brief §1).
 */
export async function listCountries(db: Db): Promise<CatalogCountry[]> {
  return db
    .select({ iso3: countries.iso3, name: countries.name })
    .from(countries)
    .where(eq(countries.isAggregate, false))
    .orderBy(asc(countries.name));
}
