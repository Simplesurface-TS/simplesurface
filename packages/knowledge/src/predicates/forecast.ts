/**
 * Forecast skill predicates (entity = `company` OR `market`).
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §5.4 — 8 predicates.
 */

import { z } from "zod";

import { MoneyValueSchemaConcrete, PctValueSchema, PeriodSchema } from "../types.js";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────

const ScenarioSchema = z.enum(["base", "bull", "bear"]);

// ────────────────────────────────────────────────────────────────

export const forecastMetric = definePredicate({
  id: "forecast.metric",
  version: 1,
  description: "Metric being forecast (e.g. revenue, units shipped, market share).",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    name: z.string().min(2),
    kind: z.enum(["money", "count", "pct"]),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [
    { name: "revenue", kind: "money" },
    { name: "active_users", kind: "count" },
    { name: "gross_margin", kind: "pct" },
  ],
});

export const forecastMethod = definePredicate({
  id: "forecast.method",
  version: 1,
  description: "Methodology used to project the metric.",
  appliesTo: ["company", "market"],
  claimSchema: z.enum(["linear", "exponential", "scenario", "composite"]),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: ["scenario", "linear", "composite"],
});

export const forecastScenarioValue = definePredicate({
  id: "forecast.scenario.value",
  version: 1,
  description:
    "Forecasted value for a single (scenario, period) point. Synthesis fact (no direct source); links to assumptions + SWOT findings.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    scenario: ScenarioSchema,
    value: z.union([MoneyValueSchemaConcrete, z.object({ count: z.number() })]),
    period: PeriodSchema,
  }),
  unitKind: "mixed",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      scenario: "base",
      value: {
        amount: 320,
        currency: "USD",
        amount_unit: "million",
        period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
      },
      period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
    },
    {
      scenario: "bear",
      value: { count: 2_800_000 },
      period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
    },
  ],
});

export const forecastAssumptionGrowthRate = definePredicate({
  id: "forecast.assumption.growth_rate",
  version: 1,
  description: "Growth-rate assumption per scenario per period.",
  appliesTo: ["company", "market"],
  // PctValue with explicit scenario + applies_to_period framing.
  // Note: per spec §7, market.cagr + this predicate are the only ones
  // that allow negative pct values.
  claimSchema: z.object({
    scenario: ScenarioSchema,
    rate: PctValueSchema,
    applies_to_period: PeriodSchema,
  }),
  unitKind: "pct",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      scenario: "base",
      rate: { value: 14, confidence: "med" },
      applies_to_period: { kind: "range", from: "2025-01-01", to: "2027-12-31" },
    },
    {
      scenario: "bear",
      rate: { value: -2.5, confidence: "low" },
      applies_to_period: { kind: "range", from: "2025-01-01", to: "2027-12-31" },
    },
  ],
});

export const forecastAssumptionStartingValue = definePredicate({
  id: "forecast.assumption.starting_value",
  version: 1,
  description: "Base period anchor value for the forecast.",
  appliesTo: ["company", "market"],
  claimSchema: MoneyValueSchemaConcrete,
  unitKind: "money",
  periodKind: "instant",
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: 245,
      currency: "USD",
      amount_unit: "million",
      period: { kind: "fiscal", year: 2024, jurisdiction: "US" },
    },
  ],
});

export const forecastConfidenceBand = definePredicate({
  id: "forecast.confidence_band",
  version: 1,
  description: "Lower/upper confidence band per scenario per period.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    scenario: ScenarioSchema,
    lower: MoneyValueSchemaConcrete,
    upper: MoneyValueSchemaConcrete,
    period: PeriodSchema,
  }),
  unitKind: "mixed",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      scenario: "base",
      lower: {
        amount: 290,
        currency: "USD",
        amount_unit: "million",
        period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
      },
      upper: {
        amount: 350,
        currency: "USD",
        amount_unit: "million",
        period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
      },
      period: { kind: "fiscal", year: 2027, jurisdiction: "US" },
    },
  ],
});

export const forecastSensitivityInput = definePredicate({
  id: "forecast.sensitivity_input",
  version: 1,
  description:
    "One row in the sensitivity table — input variable, base, delta_pct, output_delta_pct.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    variable: z.string().min(2),
    base_value: z.number(),
    delta_pct: z.number(),
    output_delta_pct: z.number(),
  }),
  unitKind: "mixed",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    { variable: "ARPU", base_value: 49, delta_pct: 10, output_delta_pct: 8 },
    { variable: "churn_rate_pct", base_value: 4.5, delta_pct: 25, output_delta_pct: -12 },
  ],
});

export const forecastScenarioLink = definePredicate({
  id: "forecast.scenario_link",
  version: 1,
  description:
    "Links a forecast scenario to a SWOT finding (e.g. 'regulatory threat → bear case haircut').",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    scenario: ScenarioSchema,
    linked_swot_fact_id: z.string().uuid(),
    influence: z.enum(["amplifies", "mitigates", "caps", "floors"]),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      scenario: "bear",
      linked_swot_fact_id: "00000000-0000-0000-0000-000000000d01",
      influence: "amplifies",
    },
  ],
});

export const forecastPredicates = [
  forecastMetric,
  forecastMethod,
  forecastScenarioValue,
  forecastAssumptionGrowthRate,
  forecastAssumptionStartingValue,
  forecastConfidenceBand,
  forecastSensitivityInput,
  forecastScenarioLink,
];
