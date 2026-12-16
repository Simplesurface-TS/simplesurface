/**
 * Knowledge layer — shared types.
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §3 type system. Imported
 * by predicate definitions, the repository, and skill code.
 *
 * Branded primitive aliases are documentation-only (TypeScript erases
 * the brand at runtime); the goal is to make function signatures
 * self-documenting without enforcement overhead.
 */

import { z } from "zod";

// ────────────────────────────────────────────────────────────────
// Branded primitives (documentation-only)
// ────────────────────────────────────────────────────────────────

export type Uuid = string & { readonly __uuid: unique symbol };
export type Iso8601 = string & { readonly __iso8601: unique symbol };
export type Iso4217 = string & { readonly __iso4217: unique symbol };
export type Iso3166 = string & { readonly __iso3166: unique symbol };
export type PredicateId = string & { readonly __predicateId: unique symbol };

// ────────────────────────────────────────────────────────────────
// Confidence
// ────────────────────────────────────────────────────────────────

export const ConfidenceSchema = z.enum(["high", "med", "low", "unknown"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

// ────────────────────────────────────────────────────────────────
// MoneyValue
// ────────────────────────────────────────────────────────────────

export const Iso4217Schema = z
  .string()
  .length(3)
  .regex(/^[A-Z]{3}$/, "ISO-4217 currency code (3 uppercase letters)");

export const MoneyAmountUnitSchema = z.enum([
  "unit",
  "thousand",
  "million",
  "billion",
  "crore",
  "lakh",
]);

// Forward-declare PeriodSchema reference; concrete schema below.
const _PeriodSchemaPlaceholder = z.unknown();

export const MoneyValueSchema = z.object({
  amount: z.number(),
  currency: Iso4217Schema,
  amount_unit: MoneyAmountUnitSchema.optional(),
  // Period — populated by the actual schema after declaration via .extend
  period: _PeriodSchemaPlaceholder,
  raw_label: z.string().optional(),
  normalized_usd: z.number().optional(),
  fx_rate_at_write: z.number().optional(),
});

// MoneyValue: same brand-vs-plain trade-off as Period. Currency uses
// plain `string` here; runtime Zod ensures it's a valid ISO-4217 code.
export type MoneyValue = {
  amount: number;
  currency: string;
  amount_unit?: "unit" | "thousand" | "million" | "billion" | "crore" | "lakh";
  period: Period;
  raw_label?: string;
  normalized_usd?: number;
  fx_rate_at_write?: number;
};

// ────────────────────────────────────────────────────────────────
// Period
// ────────────────────────────────────────────────────────────────

export const FiscalJurisdictionSchema = z.enum(["US", "IN", "EU", "JP"]);
export type FiscalJurisdiction = z.infer<typeof FiscalJurisdictionSchema>;

export const PeriodInstantSchema = z.object({
  kind: z.literal("instant"),
  at: z.string(),
});

export const PeriodRangeSchema = z.object({
  kind: z.literal("range"),
  from: z.string(),
  to: z.string(),
});

export const PeriodFiscalSchema = z.object({
  kind: z.literal("fiscal"),
  year: z.number().int(),
  quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  jurisdiction: FiscalJurisdictionSchema.optional(),
});

export const PeriodSchema = z.discriminatedUnion("kind", [
  PeriodInstantSchema,
  PeriodRangeSchema,
  PeriodFiscalSchema,
]);

// Note: Period uses plain `string` for ISO timestamps rather than the
// branded `Iso8601` alias — the literal-construction surface is too
// hot to require casting. Runtime Zod validation in PeriodSchema is
// the authoritative shape check.
export type Period =
  | { kind: "instant"; at: string }
  | { kind: "range"; from: string; to: string }
  | { kind: "fiscal"; year: number; quarter?: 1 | 2 | 3 | 4; jurisdiction?: FiscalJurisdiction };

// Bind PeriodSchema into MoneyValueSchema retroactively. This dance
// avoids a forward-reference compile error (z.lazy in the parent type
// works but produces awkward inferred types).
export const MoneyValueSchemaConcrete = MoneyValueSchema.extend({
  period: PeriodSchema,
});

// ────────────────────────────────────────────────────────────────
// PctValue
// ────────────────────────────────────────────────────────────────

export const PctValueSchema = z.object({
  // 0–100 scale. Negative allowed for growth-rate predicates only;
  // predicate-level validation enforces tighter bounds where applicable.
  value: z.number(),
  period: PeriodSchema.optional(),
  confidence: ConfidenceSchema,
});
export type PctValue = z.infer<typeof PctValueSchema>;

// ────────────────────────────────────────────────────────────────
// Geography
// ────────────────────────────────────────────────────────────────

export const Iso3166Schema = z
  .string()
  .min(2)
  .max(3)
  .regex(/^[A-Z]{2,3}$/, "ISO-3166 country code (2 or 3 uppercase letters)");

/**
 * Explicit worldwide / not-country-specific scope sentinel.
 *
 * ISO-3166 has no "global" code, and forcing every skill call to name a
 * country made the model silently narrow an open request ("the global EV
 * market", "top note-taking apps") to whatever country its examples primed
 * (US / IN) — a real defect the Moe UX audit surfaced. `GLOBAL` is a distinct
 * literal (NOT a 2-letter pseudo-code like "WW" that could collide with a
 * real ISO code), so call sites can branch on it unambiguously
 * (`isGlobalGeography`) and never treat it as a place to query.
 */
export const GLOBAL_GEOGRAPHY = "GLOBAL" as const;

export const GeographySchema = z.object({
  // Either a real ISO-3166 country OR the explicit global sentinel. The model
  // is told (run_skill description + persona) to use GLOBAL when the analyst
  // did not specify a country — rather than guessing one.
  country: z.union([z.literal(GLOBAL_GEOGRAPHY), Iso3166Schema]),
  region: z.string().optional(),
  cities: z.array(z.string()).optional(),
});
export type Geography = z.infer<typeof GeographySchema>;

/** True when the geography is the worldwide / not-country-specific sentinel. */
export function isGlobalGeography(geo?: { country?: string | null } | null): boolean {
  return !!geo && geo.country === GLOBAL_GEOGRAPHY;
}

/**
 * Human-readable scope label for prompts + progress messages. Renders the
 * GLOBAL sentinel as plain words so the model researches worldwide instead of
 * misreading "GLOBAL" as a country code; renders a real geography as
 * `country[/region][ (cities: …)]`.
 */
export function formatGeographyScope(
  geo?: { country?: string | null; region?: string; cities?: string[] } | null
): string {
  if (!geo || !geo.country) return "Global (worldwide)";
  if (geo.country === GLOBAL_GEOGRAPHY) {
    return "Global (worldwide — not restricted to any single country)";
  }
  const region = geo.region ? ` / ${geo.region}` : "";
  const cities = geo.cities && geo.cities.length > 0 ? ` (cities: ${geo.cities.join(", ")})` : "";
  return `${geo.country}${region}${cities}`;
}

// ────────────────────────────────────────────────────────────────
// SourceRef (used inside facts and artifacts)
// ────────────────────────────────────────────────────────────────

export const RegionRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  page_index: z.number().int(),
});

export const SourceRefSchema = z.object({
  source_id: z.string(),
  locator: z
    .object({
      page: z.number().int().optional(),
      region_rect: RegionRectSchema.optional(),
      // Copyright-safe quote: <15 words enforced by the predicate-spec
      // narrative; runtime validation accepts any string and skill code
      // is responsible for the word-count limit.
      quote: z.string().optional(),
    })
    .optional(),
  confidence: ConfidenceSchema,
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

// ────────────────────────────────────────────────────────────────
// Refusal envelope
// ────────────────────────────────────────────────────────────────

/**
 * Five model-authored Refusal reasons + one runtime-only reason.
 * Per Phase 1 plan + AGENT_OPERATING_RULES v1.0.0:
 *
 *   - Skill code MAY use: ambiguous_input | insufficient_data |
 *     insufficient_public_data | out_of_scope | user_overridable_block
 *   - Runtime sets `tool_failure` on infrastructure outages (Anthropic
 *     unavailable, Firecrawl down, OnlyOffice DS unreachable). Skill
 *     code MUST NOT author this reason.
 */
export const RefusalReasonSchema = z.enum([
  "ambiguous_input",
  "insufficient_data",
  "insufficient_public_data",
  "out_of_scope",
  "tool_failure",
  "user_overridable_block",
]);
export type RefusalReason = z.infer<typeof RefusalReasonSchema>;

export const RefusalSchema = z.object({
  kind: z.literal("refusal"),
  reason: RefusalReasonSchema,
  clarification: z.string().optional(),
  suggestions: z.array(z.string()).optional(),
  // Skill-specific partial output; not validated at the type-system
  // level since it varies per skill.
  partialOutput: z.unknown().optional(),
});
export type Refusal = z.infer<typeof RefusalSchema>;

// ────────────────────────────────────────────────────────────────
// EntityType
// ────────────────────────────────────────────────────────────────

export const EntityTypeSchema = z.enum(["company", "market", "segment", "geography", "product"]);
export type EntityType = z.infer<typeof EntityTypeSchema>;

// ────────────────────────────────────────────────────────────────
// Magnitude (used in growth_driver, swot.*, etc.)
// ────────────────────────────────────────────────────────────────

export const MagnitudeSchema = z.enum(["high", "med", "low"]);
export type Magnitude = z.infer<typeof MagnitudeSchema>;
