/**
 * Market Sizing skill predicates (entity = `market`).
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §5.1 — 12 predicates.
 */

import { z } from "zod";

import {
  GeographySchema,
  MagnitudeSchema,
  MoneyValueSchemaConcrete,
  PctValueSchema,
  PeriodSchema,
} from "../types.js";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────
// Scope predicates (analyst-confirmed; manual policy)
// ────────────────────────────────────────────────────────────────

export const marketScopeDefinition = definePredicate({
  id: "market.scope.definition",
  version: 1,
  description: "The canonical scope description, frozen once user confirms ambiguity check.",
  appliesTo: ["market"],
  claimSchema: z.string().min(3),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [
    "Public-fast-charging stations in Indian Tier-1 cities (FY25)",
    "AI-native business intelligence software for SMBs in North America (2025)",
  ],
});

export const marketScopeGeography = definePredicate({
  id: "market.scope.geography",
  version: 1,
  description: "Geographic scope of the market sizing.",
  appliesTo: ["market"],
  claimSchema: GeographySchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [
    { country: "IN", region: "Tier-1 cities" },
    { country: "US", cities: ["San Francisco", "New York", "Boston"] },
  ],
});

export const marketScopeSegment = definePredicate({
  id: "market.scope.segment",
  version: 1,
  description: "Segment qualifiers applied to the market scope.",
  appliesTo: ["market"],
  claimSchema: z.array(z.string().min(2)).min(1),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [
    ["public-fast-charging", "Tier-1 cities"],
    ["AI-native", "SMB"],
  ],
});

export const marketScopeTimeHorizon = definePredicate({
  id: "market.scope.time_horizon",
  version: 1,
  description: "Range over which TAM is computed.",
  appliesTo: ["market"],
  claimSchema: PeriodSchema,
  unitKind: "duration",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [
    { kind: "fiscal", year: 2025, jurisdiction: "IN" },
    { kind: "range", from: "2025-01-01", to: "2030-12-31" },
  ],
});

// ────────────────────────────────────────────────────────────────
// TAM/SAM/SOM
// ────────────────────────────────────────────────────────────────

export const marketTamValue = definePredicate({
  id: "market.tam.value",
  version: 1,
  description: "Total addressable market value for a defined market scope.",
  appliesTo: ["market"],
  claimSchema: MoneyValueSchemaConcrete,
  unitKind: "money",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: 4200,
      currency: "INR",
      amount_unit: "crore",
      period: { kind: "fiscal", year: 2025, jurisdiction: "IN" },
      raw_label: "₹4,200 Cr",
      normalized_usd: 504_000_000,
      fx_rate_at_write: 0.012,
    },
    {
      amount: 14.1,
      currency: "USD",
      amount_unit: "billion",
      period: { kind: "fiscal", year: 2025 },
      raw_label: "$14.1B",
    },
  ],
});

export const marketSamValue = definePredicate({
  id: "market.sam.value",
  version: 1,
  description: "Serviceable addressable market value.",
  appliesTo: ["market"],
  claimSchema: MoneyValueSchemaConcrete,
  unitKind: "money",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: 1800,
      currency: "INR",
      amount_unit: "crore",
      period: { kind: "fiscal", year: 2025, jurisdiction: "IN" },
    },
  ],
});

export const marketSomValue = definePredicate({
  id: "market.som.value",
  version: 1,
  description: "Serviceable obtainable market value.",
  appliesTo: ["market"],
  claimSchema: MoneyValueSchemaConcrete,
  unitKind: "money",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: 600,
      currency: "INR",
      amount_unit: "crore",
      period: { kind: "fiscal", year: 2025, jurisdiction: "IN" },
    },
  ],
});

// ────────────────────────────────────────────────────────────────
// Growth rate
// ────────────────────────────────────────────────────────────────

export const marketCagr = definePredicate({
  id: "market.cagr",
  version: 1,
  description: "Compound annual growth rate over a period range.",
  appliesTo: ["market"],
  // Negative allowed — markets can shrink. predicate-spec §7 names
  // market.cagr explicitly as growth-rate-allowed-negative.
  claimSchema: PctValueSchema,
  unitKind: "pct",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      value: 18,
      period: { kind: "range", from: "2025-04-01", to: "2030-03-31" },
      confidence: "med",
    },
    {
      value: -3.5,
      period: { kind: "range", from: "2024-01-01", to: "2026-12-31" },
      confidence: "low",
    },
  ],
});

// ────────────────────────────────────────────────────────────────
// Methodology + drivers
// ────────────────────────────────────────────────────────────────

export const marketSizeMethodology = definePredicate({
  id: "market.size_methodology",
  version: 1,
  description: "Last-used methodology for the market.tam.value fact.",
  appliesTo: ["market"],
  claimSchema: z.enum(["top_down", "bottom_up", "reconciled"]),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: ["top_down", "reconciled"],
});

export const marketSizeInput = definePredicate({
  id: "market.size_input",
  version: 1,
  description: "One driver (numeric input) in the bottom-up sizing tree.",
  appliesTo: ["market"],
  claimSchema: z.object({
    driver: z.string().min(2),
    value: z.number(),
    unit: z.string().min(1),
    contributes_to: z.enum(["top_down", "bottom_up"]),
  }),
  unitKind: "mixed",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    { driver: "EV registrations", value: 1_200_000, unit: "vehicles", contributes_to: "bottom_up" },
    {
      driver: "Average ARPU per public-fast-charging session",
      value: 350,
      unit: "INR",
      contributes_to: "bottom_up",
    },
  ],
});

export const marketGrowthDriver = definePredicate({
  id: "market.growth_driver",
  version: 1,
  description: "Qualitative driver pushing market growth (positive direction).",
  appliesTo: ["market"],
  claimSchema: z.object({
    statement: z.string().min(10),
    magnitude: MagnitudeSchema,
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement: "PLI scheme expansion accelerates EV adoption in Tier-1 cities",
      magnitude: "high",
    },
    {
      statement: "Battery cost decline (~12% YoY) compresses TCO gap with ICE vehicles",
      magnitude: "med",
    },
  ],
});

export const marketGrowthInhibitor = definePredicate({
  id: "market.growth_inhibitor",
  version: 1,
  description: "Qualitative inhibitor slowing market growth.",
  appliesTo: ["market"],
  claimSchema: z.object({
    statement: z.string().min(10),
    magnitude: MagnitudeSchema,
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement: "Grid capacity bottlenecks in metro areas delay charger commissioning",
      magnitude: "high",
    },
    { statement: "Tariff structure ambiguity creates buyer indecision", magnitude: "med" },
  ],
});

export const marketPredicates = [
  marketScopeDefinition,
  marketScopeGeography,
  marketScopeSegment,
  marketScopeTimeHorizon,
  marketTamValue,
  marketSamValue,
  marketSomValue,
  marketCagr,
  marketSizeMethodology,
  marketSizeInput,
  marketGrowthDriver,
  marketGrowthInhibitor,
];
