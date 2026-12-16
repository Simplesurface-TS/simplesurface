/**
 * Competitor Matrix skill predicates (entity = `company`).
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §5.2 — 13 predicates.
 */

import { z } from "zod";

import { GeographySchema, MoneyValueSchemaConcrete, PctValueSchema } from "../types.js";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────

export const competitorRevenue = definePredicate({
  id: "competitor.revenue",
  version: 1,
  description: "Annual revenue per fiscal period.",
  appliesTo: ["company"],
  claimSchema: MoneyValueSchemaConcrete,
  unitKind: "money",
  periodKind: "fiscal",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: 245_122,
      currency: "USD",
      amount_unit: "million",
      period: { kind: "fiscal", year: 2024, jurisdiction: "US" },
      raw_label: "$245.1B",
    },
  ],
});

export const competitorMarketShare = definePredicate({
  id: "competitor.market_share",
  version: 1,
  description: "Share of a specific market entity, expressed as a percentage.",
  appliesTo: ["company"],
  claimSchema: z.object({
    pct: PctValueSchema,
    market_id: z.string().uuid(),
  }),
  unitKind: "pct",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      pct: { value: 23.5, confidence: "med" },
      market_id: "00000000-0000-0000-0000-000000000001",
    },
  ],
});

export const competitorGeographicCoverage = definePredicate({
  id: "competitor.geographic_coverage",
  version: 1,
  description: "Geographic regions where the company operates.",
  appliesTo: ["company"],
  claimSchema: z.array(GeographySchema).min(1),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [[{ country: "IN" }, { country: "US" }, { country: "GB" }]],
});

export const competitorProductOffering = definePredicate({
  id: "competitor.product_offering",
  version: 1,
  description: "Product or service list (name + brief description).",
  appliesTo: ["company"],
  claimSchema: z
    .array(
      z.object({
        name: z.string().min(2),
        description: z.string().min(5),
      })
    )
    .min(1),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [
    [
      {
        name: "FastCharge Pro",
        description: "DC fast-charging stations for fleet operators",
      },
      {
        name: "ChargeOS",
        description: "Operating system for EV charging infrastructure management",
      },
    ],
  ],
});

export const competitorPricingModel = definePredicate({
  id: "competitor.pricing.model",
  version: 1,
  description: "Pricing model the company uses for its offerings.",
  appliesTo: ["company"],
  claimSchema: z.enum(["per_seat", "usage", "flat", "freemium", "tiered", "enterprise", "custom"]),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: ["tiered", "freemium", "enterprise"],
});

export const competitorPricingValue = definePredicate({
  id: "competitor.pricing.value",
  version: 1,
  description: "Specific pricing value (amount + unit, e.g. per_seat_per_month).",
  appliesTo: ["company"],
  claimSchema: z.object({
    amount: MoneyValueSchemaConcrete,
    unit: z.string().min(2),
  }),
  unitKind: "money",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [
    {
      amount: {
        amount: 49,
        currency: "USD",
        period: { kind: "instant", at: "2026-04-28T00:00:00Z" },
      },
      unit: "per_seat_per_month",
    },
  ],
});

export const competitorPartnership = definePredicate({
  id: "competitor.partnership",
  version: 1,
  description: "A single partnership the company holds.",
  appliesTo: ["company"],
  claimSchema: z.object({
    counterparty: z.string().min(2),
    kind: z.string().min(2),
    since: z.string().optional(),
  }),
  unitKind: "qualitative",
  periodKind: "range",
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    { counterparty: "Tata Power", kind: "channel", since: "2023-09-01" },
    { counterparty: "Bharat Petroleum", kind: "site_lease" },
  ],
});

export const competitorCapitalRaised = definePredicate({
  id: "competitor.capital_raised",
  version: 1,
  description: "Cumulative capital raised + optional last round detail.",
  appliesTo: ["company"],
  claimSchema: z.object({
    cumulative: MoneyValueSchemaConcrete,
    last_round: z
      .object({
        amount: MoneyValueSchemaConcrete,
        kind: z.string().min(2),
        at: z.string(),
      })
      .optional(),
  }),
  unitKind: "money",
  periodKind: "cumulative",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      cumulative: {
        amount: 250,
        currency: "USD",
        amount_unit: "million",
        period: { kind: "instant", at: "2026-01-15T00:00:00Z" },
      },
      last_round: {
        amount: {
          amount: 80,
          currency: "USD",
          amount_unit: "million",
          period: { kind: "instant", at: "2025-11-12T00:00:00Z" },
        },
        kind: "Series C",
        at: "2025-11-12T00:00:00Z",
      },
    },
  ],
});

export const competitorEmployeeCount = definePredicate({
  id: "competitor.employee_count",
  version: 1,
  description: "Reported employee count at a point in time.",
  appliesTo: ["company"],
  claimSchema: z.object({
    count: z.number().int().nonnegative(),
  }),
  unitKind: "count",
  periodKind: "instant",
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [{ count: 850 }, { count: 12_300 }],
});

export const competitorHeadquarters = definePredicate({
  id: "competitor.headquarters",
  version: 1,
  description: "Headquarters location.",
  appliesTo: ["company"],
  claimSchema: GeographySchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [
    { country: "IN", cities: ["Bengaluru"] },
    { country: "US", cities: ["Mountain View"] },
  ],
});

export const competitorFoundingYear = definePredicate({
  id: "competitor.founding_year",
  version: 1,
  description: "Year the company was founded.",
  appliesTo: ["company"],
  claimSchema: z.object({
    year: z.number().int().min(1800).max(new Date().getFullYear()),
  }),
  unitKind: "count",
  periodKind: "instant",
  confidenceFloor: "med",
  supersedingPolicy: "manual",
  fixtures: [{ year: 2018 }, { year: 1975 }],
});

export const competitorTargetSegment = definePredicate({
  id: "competitor.target_segment",
  version: 1,
  description: "Customer segments the company targets.",
  appliesTo: ["company"],
  claimSchema: z.array(z.string().min(2)).min(1),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "auto",
  fixtures: [
    ["fleet operators", "Tier-1 metros"],
    ["mid-market SMB", "agencies"],
  ],
});

export const competitorUnknownCell = definePredicate({
  id: "competitor.unknown_cell",
  version: 1,
  description:
    "First-class unknown cell — explicit 'we couldn't find this' record. Per spec §5.2 + Phase 6 cell-research.",
  appliesTo: ["company"],
  claimSchema: z.object({
    dimension: z.string().min(2),
    reason: z.string().min(5),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      dimension: "competitor.market_share",
      reason:
        "Private company; no published share data after 4 source attempts (Crunchbase, PitchBook, Bloomberg, ET).",
    },
  ],
});

export const competitorPredicates = [
  competitorRevenue,
  competitorMarketShare,
  competitorGeographicCoverage,
  competitorProductOffering,
  competitorPricingModel,
  competitorPricingValue,
  competitorPartnership,
  competitorCapitalRaised,
  competitorEmployeeCount,
  competitorHeadquarters,
  competitorFoundingYear,
  competitorTargetSegment,
  competitorUnknownCell,
];
