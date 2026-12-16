import { sql } from "drizzle-orm";
import type { Db } from "./db.js";

export interface IndicatorIdentity {
  providerId: string;
  datasetId: string;
  code: string;
  name: string;
  unit: string;
  datasetName: string;
  inDefaultCorpus: boolean;
  /** `FredLicence` (fred/normalize.ts) as a string, or NULL for a WB row — see indicators.licence. */
  licence: string | null;
}

export type IdentityResolution =
  | { kind: "resolved"; identity: IndicatorIdentity }
  | { kind: "ambiguous"; candidates: IndicatorIdentity[] }
  | { kind: "not_found" };

interface IdentityRow {
  code: string;
  name: string;
  unit: string;
  provider_id: string;
  dataset_id: string;
  dataset_name: string;
  in_default_corpus: boolean;
  licence: string | null;
  [key: string]: unknown;
}

/**
 * A code is unique only within its (provider, dataset) — see indicatorKey in
 * sync/catalog.ts — the same code can legitimately exist under more than one
 * dataset, or (once a second provider exists) under a different provider
 * entirely. Given a bare code with no provider/dataset, this looks up every
 * non-archived indicator carrying that code and lets the caller decide what
 * to do with zero, one, or several matches. It must never guess: picking a
 * dataset silently is the exact defect this exists to prevent (see brief
 * §2/§3).
 */
export async function resolveIndicatorIdentity(db: Db, code: string): Promise<IdentityResolution> {
  const result = await db.execute<IdentityRow>(sql`
    SELECT code, name, unit, provider_id, dataset_id, dataset_name, in_default_corpus, licence
    FROM indicators
    WHERE upper(code) = upper(${code})
      AND is_archived = false
  `);

  const candidates: IndicatorIdentity[] = result.rows.map((row) => ({
    providerId: row.provider_id,
    datasetId: row.dataset_id,
    code: row.code,
    name: row.name,
    unit: row.unit,
    datasetName: row.dataset_name,
    inDefaultCorpus: row.in_default_corpus,
    licence: row.licence,
  }));

  if (candidates.length === 0) return { kind: "not_found" };
  if (candidates.length === 1) return { kind: "resolved", identity: candidates[0]! };
  return { kind: "ambiguous", candidates };
}
