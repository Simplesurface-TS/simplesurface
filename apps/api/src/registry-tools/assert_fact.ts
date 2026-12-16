/**
 * Moe tool: `assert_fact` — record an analyst-asserted fact about an
 * entity in the workspace knowledge graph (M3, 2026-05-22).
 *
 * # Why this exists
 *
 * Pre-M3, only skill runs could write to `workspace_facts`. Analyst
 * observations ("note that Reliance is a top competitor", "tag
 * Walmart as incumbent") had no place to live — they bounced around
 * in chat history but the knowledge graph never saw them.
 *
 * The audit's open Q1 (confidence/predicate model for non-skill
 * writes) was settled in M3: same `workspace_facts` table, restricted
 * predicate vocabulary (the `analyst.*` namespace), `created_by`
 * prefix encoding provenance (`moe:<sessionId>`).
 *
 * # When Moe should call this
 *
 * - Analyst tells Moe something to remember about a company / market
 *   ("note that JioMart entered Q4 FY24", "tag Walmart as incumbent",
 *   "Reliance should be high priority for the market sizing").
 * - Moe is summarizing a piece of research and the analyst confirms a
 *   key conclusion ("yes, treat Amazon as the top competitor here").
 *
 * # When Moe should NOT call this
 *
 * - Pulling out a fact from web_search — that's skill-territory; use
 *   `run_skill('research', ...)` if the analyst wants structured
 *   research output, or stay in chat with `cite` if they want a
 *   one-off answer.
 * - Recording things the analyst said but is asking Moe a question
 *   about, not asserting. "Is Reliance a competitor?" doesn't merit
 *   an assertion; "Reliance IS a competitor, note that" does.
 *
 * # Predicate vocabulary
 *
 * Three predicates today (see `packages/knowledge/src/predicates/
 * analyst.ts`):
 *   - `analyst.note` — free-form text observation
 *   - `analyst.tag` — categorical label (competitor / incumbent /
 *     disruptor / partner / customer / distributor / other)
 *   - `analyst.preference` — priority (high / med / low) for
 *     downstream attention
 *
 * # Downstream chaining
 *
 * Skills don't read these by default. `run_skill` exposes
 * `includeAnalystFacts: true` for the analyst to opt their assertions
 * into the next skill run.
 */

import { z } from "zod";
import { createWorkspaceKnowledge } from "@simplesurface/knowledge";

import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";

const ENTITY_TYPES = ["company", "market"] as const;
const CONFIDENCES = ["high", "med", "low", "unknown"] as const;

/**
 * Top-level Zod schema. Per the Anthropic 2020-12 validator
 * constraint (documented in run_skill 16.10-A2 + spawn_canvas_block),
 * the `claim` field stays a permissive open record — per-predicate
 * shape is re-validated inside `recordFact` via the predicate's own
 * Zod schema (which throws `FactValidationError` for the wrong shape).
 */
const assertFactInputSchema = z.object({
  entity_type: z
    .enum(ENTITY_TYPES)
    .describe(
      "The kind of entity the fact attaches to. 'company' for individual organizations (e.g. Amazon, Reliance), 'market' for industry/segment-level entities (e.g. quick-commerce-india)."
    ),
  entity_name: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "Canonical name of the entity. If the entity doesn't exist yet, it'll be created. Idempotent on (entity_type, name) — repeated calls return the same entity row."
    ),
  predicate_id: z
    .enum(["analyst.note", "analyst.tag", "analyst.preference"])
    .describe(
      "Which analyst predicate to write. 'analyst.note' for free-form observations; 'analyst.tag' for categorical labels; 'analyst.preference' for priority rankings."
    ),
  claim: z
    .record(z.string(), z.unknown())
    .describe(
      "The claim payload. Shape depends on predicate_id: " +
        "for 'analyst.note' → { text: string (3-2000 chars) }; " +
        "for 'analyst.tag' → { kind: 'competitor' | 'incumbent' | 'disruptor' | 'partner' | 'customer' | 'distributor' | 'other', note?: string }; " +
        "for 'analyst.preference' → { priority: 'high' | 'med' | 'low', rationale?: string }."
    ),
  confidence: z
    .enum(CONFIDENCES)
    .optional()
    .describe(
      "Optional confidence in the claim. Defaults to 'high' — analyst assertions are the strongest source we have. Lower it ('med' / 'low') if the analyst signalled uncertainty ('I think', 'maybe')."
    ),
});

type AssertFactInput = z.infer<typeof assertFactInputSchema>;

interface AssertFactOutput {
  ok: boolean;
  fact_id?: string;
  entity_id?: string;
  predicate_id?: string;
  code?: string;
  message?: string;
}

async function execute(
  input: AssertFactInput,
  context: ToolExecutionContext
): Promise<{ output: AssertFactOutput; resultForClaude: AssertFactOutput }> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId, sessionId } = context;
  if (!db || !userId || !workspaceId || !sessionId) {
    const payload: AssertFactOutput = {
      ok: false,
      code: "context_not_wired",
      message:
        "Fact assertion is unavailable in this context (no DB / userId / workspaceId / sessionId).",
    };
    return { output: payload, resultForClaude: payload };
  }

  addSpanAttributes({
    "moe.assert_fact.predicate_id": input.predicate_id,
    "moe.assert_fact.entity_type": input.entity_type,
  });

  try {
    const result = await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      const knowledge = createWorkspaceKnowledge({ db: tx, workspaceId });
      // 1. Upsert the entity (idempotent on canonical name within
      //    the workspace + type). Returns the entity row.
      const entity = await knowledge.upsertEntity({
        type: input.entity_type,
        canonicalName: input.entity_name,
      });
      // 2. Record the fact with the moe: provenance prefix. The
      //    predicate's own Zod schema validates `claim` shape; an
      //    invalid claim throws `FactValidationError` which we map
      //    to a structured error below.
      const fact = await knowledge.recordFact({
        entityId: entity.id,
        predicateId: input.predicate_id,
        claim: input.claim,
        sourceId: null,
        confidence: input.confidence ?? "high",
        validFrom: new Date().toISOString(),
        createdBy: `moe:${sessionId}`,
      });
      return { entity, fact };
    });

    addSpanAttributes({
      "moe.assert_fact.entity_id": result.entity.id,
      "moe.assert_fact.fact_id": result.fact.id,
    });

    const payload: AssertFactOutput = {
      ok: true,
      fact_id: result.fact.id,
      entity_id: result.entity.id,
      predicate_id: input.predicate_id,
      message: `Recorded the assertion. Don't restate it back to the analyst — they already know what they told you. Briefly acknowledge ("→ Noted.") and move on.`,
    };
    return { output: payload, resultForClaude: payload };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // `FactValidationError` and `PredicateNotFoundError` from the
    // knowledge layer surface here. We don't need to import them —
    // the message is meaningful as-is, and Moe gets enough context
    // to either fix and retry or surface to the analyst.
    const isValidation = /FactValidationError|predicate.*not.*found/i.test(message);
    context.logger.warn("assert_fact failed", {
      workspaceId,
      predicateId: input.predicate_id,
      error: message,
    });
    const payload: AssertFactOutput = {
      ok: false,
      code: isValidation ? "invalid_claim" : "assert_failed",
      message: isValidation
        ? `The claim didn't match the predicate's shape: ${message}. Re-emit with the documented shape.`
        : `Couldn't record the fact: ${message}.`,
    };
    return { output: payload, resultForClaude: payload };
  }
}

const description =
  "Record an analyst-asserted fact about an entity (company or market) in the workspace knowledge graph. Use when the analyst explicitly tells you something to remember — a note, a categorical tag, or a priority ranking. " +
  "\n\n" +
  "Three predicates available:\n" +
  "  - 'analyst.note' — free-form observation. claim = { text: string }.\n" +
  "  - 'analyst.tag' — categorical role label. claim = { kind: 'competitor'|'incumbent'|'disruptor'|'partner'|'customer'|'distributor'|'other', note?: string }.\n" +
  "  - 'analyst.preference' — priority for downstream attention. claim = { priority: 'high'|'med'|'low', rationale?: string }.\n" +
  "\n" +
  "When the analyst's intent is unambiguous ('note that Reliance entered the space in Q4', 'tag Walmart as incumbent', 'make Amazon high priority'), call this tool. When they're asking you a question or thinking out loud, don't. " +
  "\n\n" +
  "Returns { ok: true, fact_id, entity_id } on success. On failure, { ok: false, code, message }:\n" +
  "  - 'invalid_claim': the claim shape didn't match the predicate. Re-emit with the documented shape.\n" +
  "  - 'context_not_wired': out-of-orchestrator context (eval harness, smoke endpoint).\n" +
  "  - 'assert_failed': DB / knowledge-layer failure.\n" +
  "\n" +
  "After a successful assertion, acknowledge BRIEFLY in chat (e.g. \"→ Noted.\") — don't restate the analyst's claim back to them. They told you; they know what they said.";

export default {
  name: "assert_fact",
  description,
  schema: assertFactInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: false,
  },
};
