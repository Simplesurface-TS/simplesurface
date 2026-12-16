import { z } from "zod";

export const wbMetaSchema = z.object({
  page: z.coerce.number(),
  pages: z.coerce.number(),
  per_page: z.coerce.number(),
  total: z.coerce.number(),
  // Verified live 2026-08-05 (fix-up brief §4): mrv=5 pagination started hitting
  // pages 2+ for the first time (mrv=1's fetchMrv only ever fetched page 1), and
  // WB's meta on those later pages sometimes returns `sourceid: null` explicitly
  // rather than omitting it — `.optional()` alone rejects that as a validation
  // error, which killed the whole indicator's warm pass on a single bad page.
  sourceid: z.string().nullable().optional(),
  lastupdated: z.string().nullable().optional(),
});
export type WbMeta = z.infer<typeof wbMetaSchema>;

const wbCodeValue = z.object({
  id: z.string(),
  value: z.string().nullable(),
});

// The `topics` array on some indicator rows contains a bare `{}` placeholder
// when no topic is assigned, instead of omitting the entry entirely.
const wbTopicValue = z.object({
  id: z.string().optional(),
  value: z.string().nullable().optional(),
});

export const wbIndicatorRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  unit: z.string().nullable().default(""),
  source: z.object({ id: z.string(), value: z.string().nullable() }),
  sourceNote: z.string().nullable().optional(),
  sourceOrganization: z.string().nullable().optional(),
  topics: z.array(wbTopicValue).nullable().optional().default([]),
});
export type WbIndicatorRow = z.infer<typeof wbIndicatorRowSchema>;

export const wbSourceRowSchema = z.object({
  id: z.string(),
  lastupdated: z.string().nullable().optional(),
  name: z.string(),
  code: z.string().optional(),
  description: z.string().nullable().optional(),
});
export type WbSourceRow = z.infer<typeof wbSourceRowSchema>;

export const wbCountryRowSchema = z.object({
  id: z.string(),
  iso2Code: z.string(),
  name: z.string(),
  region: wbCodeValue,
  adminregion: wbCodeValue.optional(),
  incomeLevel: wbCodeValue.optional(),
  lendingType: wbCodeValue.optional(),
  capitalCity: z.string().nullable().optional(),
  longitude: z.string().nullable().optional(),
  latitude: z.string().nullable().optional(),
});
export type WbCountryRow = z.infer<typeof wbCountryRowSchema>;

export const wbObservationRowSchema = z.object({
  indicator: z.object({ id: z.string(), value: z.string().nullable() }),
  country: z.object({ id: z.string(), value: z.string().nullable() }),
  countryiso3code: z.string().optional().default(""),
  date: z.string(),
  value: z.number().nullable(),
  unit: z.string().nullable().optional(),
  obs_status: z.string().nullable().optional(),
  decimal: z.number().nullable().optional(),
});
export type WbObservationRow = z.infer<typeof wbObservationRowSchema>;

/**
 * WDI (source 2) populates countryiso3code directly. Live probing (2026-08-03,
 * confirmed again 2026-08-05 in the coverage warm path) found Global Economic
 * Monitor (source 15) leaves it as an empty string and instead puts the ISO3
 * code in country.id — unlike WDI, where country.id is the ISO2 code. Falling
 * back to country.id only when it's ISO3-shaped avoids ever mistaking a real
 * ISO2 value for one. Lives here (the schema module, the shared parsing
 * boundary both the observation-fetch path and the coverage-warm path import
 * from) so the two paths can't drift into fixing this bug twice more.
 *
 * This resolves the CODE only — it does not know which resolved codes are
 * real countries vs. WB aggregates (e.g. GEM's "AME" / Advanced Economies,
 * which is a valid 3-letter code but not in our countries table). Callers
 * that write rows keyed by iso3 must filter against known real countries
 * separately; this function only undoes WB's inconsistent field placement.
 */
export function resolveObservationIso3(row: WbObservationRow): string | null {
  if (row.countryiso3code) return row.countryiso3code;
  return /^[A-Z]{3}$/.test(row.country.id) ? row.country.id : null;
}

/**
 * Every WB payload is `[meta, rows]`, and rows is `null` (not `[]`) when there is no data.
 * This wraps a row schema into the full tuple response schema, normalizing `null` to `[]`.
 */
export function wbResponseSchema<T extends z.ZodTypeAny>(rowSchema: T) {
  return z
    .tuple([wbMetaSchema, z.union([z.array(rowSchema), z.null()])])
    .transform(([meta, rows]) => ({ meta, rows: rows ?? [] }));
}

export type WbResponse<T> = { meta: WbMeta; rows: T[] };
