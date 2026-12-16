/**
 * Analyst-asserted predicates (M3 — 2026-05-22).
 *
 * The first non-skill predicate namespace. Skills own the typed
 * vocabulary they generate (`research.*`, `market.*`, `swot.*`,
 * `competitor.*`, `forecast.*`); analyst-asserted facts live in this
 * smaller, deliberate vocabulary. Three predicates to start:
 *
 *   - `analyst.note` — free-form observation about an entity.
 *   - `analyst.tag` — categorical label (competitor / incumbent /
 *     disruptor / partner / customer / distributor / other).
 *   - `analyst.preference` — analyst-set priority for downstream
 *     attention (high / med / low) + optional rationale.
 *
 * # Why a separate namespace
 *
 * Skill predicates encode the AI's typed projections. Analysts assert
 * different things — short notes, categorical tags, priority rankings —
 * and conflating them into the skill predicate space would let analyst
 * typos pollute predicates that downstream skills assume are curated
 * AI output.
 *
 * # Provenance encoding
 *
 * `workspace_facts.created_by` already encodes provenance as a text
 * prefix:
 *   - `skill_run:<uuid>` — written by a skill run (existing convention)
 *   - `moe:<sessionId>` — written by Moe's `assert_fact` tool on the
 *     analyst's behalf (new in M3)
 *   - `user:<userId>` — written by a future analyst-facing UI
 *     (reserved; not used in M3)
 *
 * Skills' default `getFacts` reads `created_by LIKE 'skill_run:%'` so
 * analyst-asserted facts don't auto-pollute downstream skill runs.
 * The `run_skill` tool's `includeAnalystFacts: true` parameter opts
 * in.
 *
 * # Expansion path
 *
 * If a follow-up sprint needs analyst-typed company data ("the
 * analyst is naming three competitors that web_search missed"),
 * we'll add `analyst.identified_competitor` etc. as deliberate
 * additions. Keeping the surface small now means each addition gets
 * a real design pass, not the slow-bleed accretion that bigger
 * predicate spaces invite.
 */

import { z } from "zod";

import { definePredicate } from "./_types.js";

// ────────────────────────────────────────────────────────────────

export const analystNote = definePredicate({
  id: "analyst.note",
  version: 1,
  description:
    "Free-form observation an analyst recorded about an entity. Not summarized or transformed — verbatim analyst voice.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    text: z.string().min(3).max(2000),
  }),
  unitKind: "qualitative",
  periodKind: null,
  // Confidence is "high" by default for analyst-asserted facts —
  // the human in the loop is the most reliable source we have.
  // Moe's `assert_fact` tool clamps to "high" unless the analyst
  // explicitly signaled uncertainty (e.g. "I think Reliance might be
  // entering this space").
  confidenceFloor: "low",
  // Append-only — multiple notes on one entity are common; we want
  // the analyst's note history, not a single overwriting blob.
  supersedingPolicy: "append-only",
  fixtures: [
    {
      text: "Analyst observed that Reliance JioMart entered the 10-minute delivery space in Q4 FY24 via partnership with Dunzo — not surfaced by web_search.",
    },
  ],
});

// Restricted controlled-vocabulary tag set. Lives in code (not free-
// text) so the analyst surface stays predictable + the UI can render
// chips/colors per kind. Add categories deliberately, not via typo.
export const ANALYST_TAG_KINDS = [
  "competitor",
  "incumbent",
  "disruptor",
  "partner",
  "customer",
  "distributor",
  "other",
] as const;

export const analystTag = definePredicate({
  id: "analyst.tag",
  version: 1,
  description:
    "Categorical label the analyst applied to an entity — defines the role the entity plays in the workspace's analysis.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    kind: z.enum(ANALYST_TAG_KINDS),
    /** Optional analyst-supplied note about why this tag applies. */
    note: z.string().min(1).max(500).optional(),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "high",
  // Append-only — one entity can carry multiple tags ("competitor"
  // AND "incumbent" both apply to Walmart in a quick-commerce
  // analysis). De-duplication on (entity, kind) is enforced at the
  // `assert_fact` tool layer, not the predicate.
  supersedingPolicy: "append-only",
  fixtures: [
    { kind: "competitor", note: "Top market-share player in Tier-1 metros." },
    { kind: "incumbent" },
  ],
});

export const analystPreference = definePredicate({
  id: "analyst.preference",
  version: 1,
  description:
    "Analyst-set priority for an entity. Used to weight downstream attention — e.g. which players Market-Sizing should focus on first.",
  appliesTo: ["company", "market"],
  claimSchema: z.object({
    priority: z.enum(["high", "med", "low"]),
    rationale: z.string().min(1).max(500).optional(),
  }),
  unitKind: "qualitative",
  periodKind: null,
  confidenceFloor: "high",
  // Auto-supersede — the analyst's latest priority replaces any
  // earlier one. Priority is monotemporal: it's a current state, not
  // a history.
  supersedingPolicy: "auto",
  fixtures: [
    {
      priority: "high",
      rationale: "Largest revenue share + most aggressive 2025 expansion plans.",
    },
  ],
});

export const analystPredicates = [analystNote, analystTag, analystPreference];
