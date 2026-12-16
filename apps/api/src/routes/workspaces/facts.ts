/**
 * POST /workspaces/:workspaceId/facts/:factId/reconcile — Sprint 16 §3.12.
 *
 * Backs the ReconciliationCard UI primitive (per prompt §6.4). When
 * an analyst sees a "Disagreement detected" card on canvas — multiple
 * active facts for the same (entity, predicate) — they pick one of:
 *
 *   - Use option A     → record the chosen fact's claim as the resolution
 *   - Use option B     → same, with the other fact
 *   - Average          → record a frontend-computed mean as the resolution
 *   - Override custom  → record an analyst-supplied claim
 *
 * The frontend computes the chosen claim + confidence + source
 * attribution and POSTs the result here. The route's job is to:
 *
 *   1. Look up the URL-path fact to recover its (entity_id,
 *      predicate_id) — these are the "what we're reconciling about"
 *      anchors. The new fact must reference the same pair.
 *   2. Call `recordFact` with `supersedesFactId = :factId` so the
 *      bi-temporal supersession chain captures the resolution.
 *      `recordFact` also marks the prior fact's valid_to = now.
 *   3. Stamp `created_by: 'user:<email>'` per spec §8 example 4 —
 *      analyst overrides are first-class facts, not silent edits.
 *
 * Auth: editor role required. Reconciliation mutates state; viewers
 * cannot fork the supersession chain.
 *
 * Response: the new fact row in snake_case JSON.
 *
 * Out-of-scope (per plan §3.12 + diagnostic §2.7):
 *   - Multi-fact invalidation (the reconciliation may suppress N>1
 *     conflicting facts; for Phase 1 we record one supersession edge
 *     and rely on the predicate's superseding policy to set valid_to
 *     on the prior. If a predicate is `manual` policy with N>1
 *     active facts simultaneously, the analyst reconciles them in
 *     sequence — Phase 2 may add a bulk variant if the UX needs it).
 *   - Canvas Cmd+Z does NOT undo a reconciliation. zundo handles
 *     canvas-block-level undo only; the analyst re-opens the card to
 *     amend. The ReconciliationCard.tsx JSDoc documents this.
 */

import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  workspaceFacts,
  type WorkspaceFactRow,
  createWorkspaceKnowledge,
} from "@simplesurface/knowledge";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";

const paramsSchema = z.object({
  workspaceId: z.string().uuid(),
  factId: z.string().uuid(),
});

const reconcileBodySchema = z.object({
  /**
   * The chosen claim — shape depends on the predicate. The route
   * passes it to recordFact, which validates against the predicate's
   * Zod schema; bad shapes return 400 with the validation issues.
   */
  claim: z.unknown(),
  confidence: z.enum(["high", "med", "low", "unknown"]),
  /**
   * UUID of a workspace_sources row backing the resolution. Null
   * permitted only for the "override custom" case where the
   * analyst's own judgment is the source — the predicate must
   * accept null source (matches the existing rule that swot.* and
   * forecast.scenario.value can be source-less synthesis facts).
   */
  sourceId: z.string().uuid().nullable(),
  /**
   * Optional rationale the analyst typed in the override path.
   * Stored as a sibling field on the fact's claim payload via
   * `_overrideNote`; predicate validation tolerates extra
   * properties (Zod's default object behavior).
   *
   * Phase 1 stores it; Phase 2 may surface it in the audit-trail UI
   * + supersession-chain reader. Sprint 17's eval harness can train
   * on these annotations.
   */
  note: z.string().min(1).max(2000).optional(),
});

/**
 * Public response shape — the new fact row, snake_case + ISO dates.
 */
export interface ReconcileApiResponse {
  id: string;
  workspace_id: string;
  entity_id: string;
  predicate_id: string;
  predicate_version: number;
  claim: unknown;
  source_id: string | null;
  confidence: string;
  valid_from: string;
  valid_to: string | null;
  invalid_at: string | null;
  supersedes_fact_id: string | null;
  created_by: string;
  created_at: string;
}

/**
 * Map a workspace_facts DB row to the public API shape.
 * Exposed for unit-test verification of the wire format.
 */
export function formatFactForApi(row: WorkspaceFactRow): ReconcileApiResponse {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    entity_id: row.entityId,
    predicate_id: row.predicateId,
    predicate_version: row.predicateVersion,
    claim: row.claim,
    source_id: row.sourceId,
    confidence: row.confidence,
    valid_from: row.validFrom.toISOString(),
    valid_to: row.validTo ? row.validTo.toISOString() : null,
    invalid_at: row.invalidAt ? row.invalidAt.toISOString() : null,
    supersedes_fact_id: row.supersedesFactId,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
  };
}

export default async function factsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post<{ Params: { workspaceId: string; factId: string } }>(
    "/workspaces/:workspaceId/facts/:factId/reconcile",
    async (request, reply) => {
      const parsedParams = paramsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply.status(400).send({ error: parsedParams.error.flatten() });
      }
      const parsedBody = reconcileBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        return reply.status(400).send({ error: parsedBody.error.flatten() });
      }
      const { workspaceId, factId } = parsedParams.data;
      const { claim, confidence, sourceId, note } = parsedBody.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;
      const userEmail = request.authUser!.email;

      const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        // Look up the prior fact to recover entity_id + predicate_id.
        // RLS already constrains to the analyst's workspace.
        const priorRows = await tx
          .select()
          .from(workspaceFacts)
          .where(and(eq(workspaceFacts.workspaceId, workspaceId), eq(workspaceFacts.id, factId)))
          .limit(1);
        const prior = priorRows[0];
        if (!prior) {
          reply.status(404).send({ error: "fact_not_found" });
          return null;
        }

        // Wrap the claim with the override note when present so the
        // audit trail captures the analyst's rationale alongside the
        // value. Predicate Zod schemas tolerate extra properties.
        const wrappedClaim =
          note !== undefined && typeof claim === "object" && claim !== null
            ? { ...(claim as Record<string, unknown>), _overrideNote: note }
            : claim;

        const knowledge = createWorkspaceKnowledge({
          db: tx as unknown as Parameters<typeof createWorkspaceKnowledge>[0]["db"],
          workspaceId,
        });
        try {
          const newFact = await knowledge.recordFact({
            entityId: prior.entityId,
            predicateId: prior.predicateId,
            claim: wrappedClaim,
            sourceId,
            confidence,
            validFrom: new Date().toISOString(),
            supersedesFactId: factId,
            createdBy: `user:${userEmail}`,
          });
          return newFact;
        } catch (err) {
          // FactValidationError → 400 with the Zod issues so the
          // ReconciliationCard can surface a clear correction prompt.
          // Anything else bubbles up as 500.
          if (err instanceof Error && err.name === "FactValidationError") {
            reply.status(400).send({
              error: "fact_validation_failed",
              message: err.message,
            });
            return null;
          }
          throw err;
        }
      });

      // requireWorkspaceAccess / 404 / 400 already replied; bail.
      if (result === null) return;
      return formatFactForApi(result);
    }
  );
}
