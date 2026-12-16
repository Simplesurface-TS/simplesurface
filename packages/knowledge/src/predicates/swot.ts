/**
 * SWOT skill predicates (entity = `company` OR `product`).
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §5.3 — 4 predicates.
 *
 * Important constraint (spec §5.3): swot.* claims with
 * `supporting_fact_ids = []` are rejected at write time. Every SWOT
 * item must reference at least one supporting fact OR a `user_input`-
 * typed source. The Zod `.min(1)` on the array enforces this at the
 * schema level; the repository's `recordFact` re-validates as a
 * defense-in-depth measure.
 *
 * Phase 3 / Inc 2a — `confidenceFloor` lowered "med" → "low" on all five
 * predicates, mirroring the Inc 1 research-predicate change. The trust-spine
 * claim⊨source verifier (`verifySwotClaims`) now sets each synthesis fact's
 * confidence from the entailment verdict (capped at "med" pre-calibration;
 * a weak-but-alive bullet is surfaced at "low" rather than dropped), and the
 * raw `swot.evidence` observation is persisted at "low" because Inc 2a does
 * NOT yet judge the evidence `summary` against its source body (only the
 * bullet `statement` is verified — summary-entailment verification is a
 * deferred enhancement). The old "med" floors declared a minimum the verifier
 * legitimately writes BELOW, so the declaration was dishonest. `confidenceFloor`
 * is advisory ("loose enforcement" — `recordFact` does not gate on it; it is
 * seeded into the `predicates` table for documentation/UI), so this is a pure
 * declaration-honesty change with no runtime behavior impact.
 */

import { z } from "zod";

import { MagnitudeSchema } from "../types.js";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────

const InternalSwotClaimSchema = z.object({
  statement: z.string().min(10),
  supporting_fact_ids: z.array(z.string().uuid()).min(1),
  magnitude: MagnitudeSchema,
});

const ExternalSwotClaimSchema = z.object({
  statement: z.string().min(10),
  supporting_fact_ids: z.array(z.string().uuid()).min(1),
  market_entity_id: z.string().uuid().optional(),
  magnitude: MagnitudeSchema,
});

// ────────────────────────────────────────────────────────────────

export const swotStrength = definePredicate({
  id: "swot.strength",
  version: 1,
  description:
    "Internal strength of the entity. Synthesis fact — must reference at least one supporting workspace fact.",
  appliesTo: ["company", "product"],
  claimSchema: InternalSwotClaimSchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement: "Strong unit economics — gross margin 68% vs. industry median 45%",
      supporting_fact_ids: [
        "00000000-0000-0000-0000-000000000a01",
        "00000000-0000-0000-0000-000000000a02",
      ],
      magnitude: "high",
    },
  ],
});

export const swotWeakness = definePredicate({
  id: "swot.weakness",
  version: 1,
  description:
    "Internal weakness of the entity. Synthesis fact — must reference at least one supporting workspace fact.",
  appliesTo: ["company", "product"],
  claimSchema: InternalSwotClaimSchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement: "Customer concentration — top 3 customers represent 58% of FY24 revenue",
      supporting_fact_ids: ["00000000-0000-0000-0000-000000000b01"],
      magnitude: "high",
    },
  ],
});

export const swotOpportunity = definePredicate({
  id: "swot.opportunity",
  version: 1,
  description:
    "External opportunity (market-driven). Optionally references a market entity. Synthesis fact.",
  appliesTo: ["company", "product"],
  claimSchema: ExternalSwotClaimSchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement: "PLI scheme expansion to fleet electrification opens new segment",
      supporting_fact_ids: ["00000000-0000-0000-0000-000000000c01"],
      market_entity_id: "00000000-0000-0000-0000-000000000c02",
      magnitude: "high",
    },
  ],
});

export const swotThreat = definePredicate({
  id: "swot.threat",
  version: 1,
  description:
    "External threat (market or regulatory). Optionally references a market entity. Synthesis fact.",
  appliesTo: ["company", "product"],
  claimSchema: ExternalSwotClaimSchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      statement:
        "Hyperscaler entry into AI-native BI compresses pricing power for SMB-focused vendors",
      supporting_fact_ids: ["00000000-0000-0000-0000-000000000d01"],
      magnitude: "high",
    },
  ],
});

// ────────────────────────────────────────────────────────────────
// Sprint 16.9 §3.1 addition: swot.evidence
//
// The 4 SWOT predicates above require `supporting_fact_ids.min(1)`.
// For a fresh workspace where SWOT runs first (no prior Research /
// Market-Sizing facts), the SWOT skill's handler needs a place to
// write the raw source observations BEFORE writing the SWOT
// synthesis facts that reference them. This predicate is that
// place: a free-text observation distilled from a public source,
// with provenance flowing through the source row (not the claim
// payload — sources are first-class).
//
// Pattern in the SWOT handler:
//   1. For each SWOT bullet's evidence array, create one swot.evidence
//      fact per evidence item (claim_value: { summary }), capturing
//      its UUID.
//   2. Create the swot.{strength|weakness|opportunity|threat} fact
//      with `supporting_fact_ids` populated by the UUIDs from step 1.
//
// This means every SWOT run writes 2× facts per bullet (1 evidence +
// 1 synthesis). With 12-bullet caps that's 24 facts max — comfortably
// under the per-skill-run budget.
//
// Why a separate predicate (vs reusing research.player_brief):
//   - research.player_brief = "one-line description of a company" —
//     entity-shaped semantic role.
//   - swot.evidence       = "observation supporting a SWOT bullet" —
//     synthesis-supporting semantic role.
//   Mixing them would muddy the audit trail when an analyst follows
//   `supporting_fact_ids` back to source claims.
// ────────────────────────────────────────────────────────────────

const SwotEvidenceClaimSchema = z.object({
  summary: z.string().min(20).max(300),
});

export const swotEvidence = definePredicate({
  id: "swot.evidence",
  version: 1,
  description:
    "Raw observation distilled from a public source that supports one or more SWOT bullets. Provenance flows through the source row.",
  appliesTo: ["company", "product"],
  claimSchema: SwotEvidenceClaimSchema,
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      summary:
        "Tata Motors EV passenger vehicle revenue grew 38% YoY in FY24 per the company's annual report; second consecutive year above 30% growth.",
    },
  ],
});

export const swotPredicates = [
  swotStrength,
  swotWeakness,
  swotOpportunity,
  swotThreat,
  swotEvidence,
];
