/**
 * Research sub-skill predicates (entity = `company` OR `market`).
 *
 * Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §5.5 — 3 predicates.
 */

import { z } from "zod";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────

export const researchIdentifiedPlayer = definePredicate({
  id: "research.identified_player",
  version: 1,
  description:
    "A player surfaced for inclusion in a market — links to the entity row, ranks by search relevance, justifies inclusion.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    entity_id: z.string().uuid(),
    rank_in_search: z.number().int().nonnegative(),
    justification: z.string().min(10),
  }),
  unitKind: "qualitative",
  periodKind: null,
  // Phase 3 / Inc 1: floor lowered med→low. Confidence is now derived from
  // claim⊨source entailment at write time (skills/_verify); an
  // unverified-but-surfaced player legitimately carries 'low'. The old
  // 'med' floor was the very value the research handler used to hardcode.
  confidenceFloor: "low",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      entity_id: "00000000-0000-0000-0000-000000001001",
      rank_in_search: 1,
      justification:
        "Top result across 4 industry-report queries; Crisil + IBEF both name as market leader by FY24 station count.",
    },
  ],
});

export const researchPlayerBrief = definePredicate({
  id: "research.player_brief",
  version: 1,
  description: "One-line description of a company.",
  appliesTo: ["company"],
  claimSchema: z.object({
    summary: z.string().min(20).max(300),
  }),
  unitKind: "qualitative",
  periodKind: null,
  // Phase 3 / Inc 1: floor lowered med→low (see research.identified_player).
  confidenceFloor: "low",
  supersedingPolicy: "auto",
  fixtures: [
    {
      summary:
        "Mumbai-based public-fast-charging operator with ~120 stations across Tier-1 metros; backed by Tata Power; FY24 revenue ₹85 Cr.",
    },
  ],
});

export const researchPlayerExcluded = definePredicate({
  id: "research.player_excluded",
  version: 1,
  description: "Analyst-removed player record + reason.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    entity_id: z.string().uuid(),
    reason: z.string().min(10),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "med",
  supersedingPolicy: "append-only",
  fixtures: [
    {
      entity_id: "00000000-0000-0000-0000-000000001002",
      reason: "Out of geographic scope — operates only in EU; analyst confirmed exclusion.",
    },
  ],
});

export const researchPredicates = [
  researchIdentifiedPlayer,
  researchPlayerBrief,
  researchPlayerExcluded,
];
