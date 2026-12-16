/**
 * Predicate definition shape.
 *
 * Each predicate is a TypeScript object (the source of truth) that gets
 * synchronized to the `predicates` Postgres table at app boot via
 * `apps/api/src/db/seed-predicates.ts` (per Q8 — runtime seed pattern).
 *
 * The TS-side definition pairs a Zod claim schema with metadata
 * (unit kind, period kind, superseding policy, confidence floor, etc.).
 * The repository's `recordFact` validates incoming claims against the
 * Zod schema; the seed serializes the schema to JSON Schema for the
 * `claim_schema` JSONB column.
 */

import { z } from "zod";

import type { EntityType } from "../types.js";

export type SupersedingPolicy = "auto" | "manual" | "append-only";

export type UnitKind = "money" | "pct" | "count" | "duration" | "qualitative" | "mixed";

export type PeriodKind = "instant" | "range" | "cumulative" | "fiscal" | null;

export type ConfidenceFloor = "high" | "med" | "low" | "unknown";

export interface PredicateDef<TClaim = unknown> {
  /** Stable predicate id, e.g. `market.tam.value`. Globally unique across the registry. */
  id: string;
  /** Predicate-spec version. Bumped on breaking changes to `claimSchema`. */
  version: number;
  /** Human-readable description. Surfaced in citation pills, eval fixtures, and the Sprint 17 harness. */
  description: string;
  /** Entity types this predicate may attach to. */
  appliesTo: EntityType[];
  /** Zod schema used for runtime claim validation in `recordFact`. */
  claimSchema: z.ZodType<TClaim>;
  /** Categorization for UI / cost / unit handling. */
  unitKind: UnitKind;
  /** Period semantics. `null` = no period applies. */
  periodKind: PeriodKind;
  /** Minimum acceptable confidence on write (loose enforcement). */
  confidenceFloor: ConfidenceFloor;
  /** Auto-supersede / manual-resolve / append-only behavior on conflicting writes. */
  supersedingPolicy: SupersedingPolicy;
  /** Worked-example fixtures from the spec §8. Non-empty; predicate test asserts schema accepts each. */
  fixtures: TClaim[];
}

/**
 * Helper that defines a predicate with type inference flowing from
 * `claimSchema` through to `fixtures`. Keeps the predicate registry
 * type-safe without manual generic ceremony at every call site.
 */
export function definePredicate<TClaim>(
  def: Omit<PredicateDef<TClaim>, "fixtures"> & { fixtures: TClaim[] }
): PredicateDef<TClaim> {
  return def;
}
