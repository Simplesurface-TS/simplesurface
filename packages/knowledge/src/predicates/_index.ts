/**
 * Predicate registry — aggregator.
 *
 * Auto-loads all predicate definitions from the 5 namespace files;
 * exposes a `Map<id, PredicateDef>` for runtime lookup + validation.
 *
 * **The TS-side definition is the source of truth** (per spec §4 +
 * Q8). The `predicates` Postgres table is populated at app boot via
 * `apps/api/src/db/seed-predicates.ts` reading from this aggregator
 * and running INSERT … ON CONFLICT (id) DO UPDATE for each row.
 *
 * Adding a predicate = TS-only change in one of the namespace files
 * + redeploy. No migration churn.
 *
 * Namespaces:
 *   - `market.*`, `competitor.*`, `swot.*`, `forecast.*`,
 *     `research.*` — skill-written predicates (skills own them).
 *   - `analyst.*` (M3, 2026-05-22) — analyst-asserted facts via
 *     Moe's `assert_fact` tool. Skills don't read these by default;
 *     opt-in via `run_skill`'s `includeAnalystFacts` parameter.
 */

import { analystPredicates } from "./analyst.js";
import { competitorPredicates } from "./competitor.js";
import { forecastPredicates } from "./forecast.js";
import { marketPredicates } from "./market.js";
import { researchPredicates } from "./research.js";
import { swotPredicates } from "./swot.js";

import type { PredicateDef } from "./_types.js";

export type { PredicateDef } from "./_types.js";

const all: PredicateDef[] = [
  ...marketPredicates,
  ...competitorPredicates,
  ...swotPredicates,
  ...forecastPredicates,
  ...researchPredicates,
  ...analystPredicates,
];

// Boot-time uniqueness assertion — predicate-id collision across files
// is a defect, not a runtime ambiguity to live with. Throws on app
// startup so it surfaces in the Cloud Run logs immediately.
const seen = new Set<string>();
for (const p of all) {
  if (seen.has(p.id)) {
    throw new Error(
      `predicate_registry_duplicate_id: ${p.id} appears in multiple predicate namespace files. ` +
        `Each predicate id must be globally unique across the registry.`
    );
  }
  seen.add(p.id);
}

export const predicateRegistry: ReadonlyMap<string, PredicateDef> = new Map(
  all.map((p) => [p.id, p])
);

export function getPredicate(id: string): PredicateDef | undefined {
  return predicateRegistry.get(id);
}

export function listPredicateIds(): string[] {
  return Array.from(predicateRegistry.keys());
}

export const ALL_PREDICATES: ReadonlyArray<PredicateDef> = all;
