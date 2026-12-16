/**
 * Sprint 27.2.4 — POST /workspaces/:workspaceId/blocks/:blockId/summarize-if-missing
 *
 * Lazy backfill endpoint for pre-v3 oversized blocks. The Sprint 27.2.3
 * canvas-PUT trigger only summarizes blocks that get edited going
 * forward; this endpoint is the explicit handle the frontend (or an
 * admin tool) can call to populate a summary on demand for a block
 * that hasn't been touched since the v3 schema bump.
 *
 * Contract (idempotent + rate-limited per design doc §3.5 + §11):
 *
 *   1. Auth: workspace-scoped (Clerk middleware via fastify.authenticate).
 *      Caller must be at least a `viewer` of the workspace — read access
 *      is enough since the lazy-backfill summary is structurally a
 *      cache-warming write that benefits the analyst's NEXT Ask-Moe call.
 *      A separate decision (codified here): we do NOT gate on `editor+`
 *      because the analyst clicking Ask-Moe-on-an-oversized-block would
 *      otherwise see "summary unavailable" purely because they're a
 *      viewer, even though the workspace owner already enabled the
 *      feature. FIXES-AUDIT-2026-07-10 §Round 2 register (PR 7) — this
 *      comment used to say read-tier callers pay no LLM cost; that
 *      stopped being true once PR 1 metered this route (below): a
 *      viewer's call now bills the CALLER's own credit account, same as
 *      any other metered Moe spend. Whether a viewer should instead
 *      bill the workspace owner is a product decision nobody has made —
 *      left as-is here; flagged separately, not changed.
 *
 *   2. Look up the canvas state for the workspace; locate the block by id.
 *      Missing canvas / missing block → 404. Cross-tenant access
 *      (block belongs to a different workspace) is handled by the
 *      authz check above + the `canvas_states.workspace_id` filter.
 *
 *   3. If the block type is not summary-eligible (image, group, file,
 *      researchPrompt, skillRefusal) → 200 { kind: "skipped",
 *      reason: "unsupported_block_type" }. Distinct from `summarizeBlock`'s
 *      own internal skip — we surface this to the caller so the frontend
 *      knows not to retry.
 *
 *   4. If the block already has a fresh summary (model + promptVersion +
 *      sourceHash all match the projection-side staleness gate from
 *      packages/shared/src/types/block-context.ts) → 200
 *      { kind: "already_fresh", summary: block.data.summary }.
 *
 *   5. If a summarize call for this (workspaceId, blockId) is already
 *      in flight → 202 { kind: "in_progress" }. Prevents the frontend
 *      re-render loop from firing a thousand simultaneous summarize
 *      calls when the analyst scroll-bombs a workspace with N
 *      oversized blocks. Per design doc §3.5: "in-memory Set keyed
 *      by `${workspaceId}:${blockId}` is fine for V3."
 *
 *   6. Otherwise: invoke `summarizeBlock(block)`. On `kind: "summary"`,
 *      persist the summary back onto the block (RLS-scoped UPDATE on
 *      canvas_states) and return 200 { kind: "computed", summary }.
 *      On `kind: "skipped"` (too small / no text / unsupported block
 *      type): pass through 200 with the result discriminator. On
 *      `kind: "failed"`: return 200 with the failed envelope; the
 *      frontend falls back to truncation as the design doc §3.9
 *      specifies. We do NOT 5xx on failed — a summarize-API failure
 *      is a known-acceptable degradation, not a server error.
 *
 * # Concurrency
 *
 * The in-flight `Set<string>` is in-memory. On a multi-instance Cloud
 * Run deploy, two instances may race and both compute the summary —
 * benign (both produce the same summary; the second UPDATE wins, both
 * are correct). Migrating to Redis-backed locking is a follow-up;
 * per the sprint return-summary "the in-memory in-flight set won't
 * survive Cloud Run instance restarts; for production, swap to
 * Redis or DB-locking."
 *
 * # No write-conflict guard
 *
 * Unlike the canvas PUT (which has a version check), this endpoint
 * just patches the single block's `data.summary` field. If the block
 * is concurrently being edited via the canvas PUT, both writes target
 * different fields; the canvas PUT replaces the entire blocks array
 * and the summary it carries is whatever the client had. Worst case:
 * we wrote a summary, then the next canvas PUT (with stale client
 * state) overwrote it. The Sprint 27.2.3 trigger will recompute on
 * the next edit cycle. Not worth a transaction-spanning conditional
 * UPDATE for the lazy-backfill seam.
 */

import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  isSummaryFresh,
  migrateBlocks,
  type BlockSummary,
  type CanvasBlock,
  type TextBlockData,
  type TableBlockData,
  type NoteBlockData,
} from "@simplesurface/shared";
import { canvasStates } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { summarizeBlock } from "../../lib/summarize/index.js";
import {
  recordSpend,
  getTodaysSpend,
  SUMMARIZE_COST_PER_CALL_USD,
  WORKSPACE_DAILY_BUDGET_USD,
} from "../../lib/summarize/trigger.js";
import { computeCostUsd } from "../../lib/cost-calculator.js";
import { recordAndSettleStandaloneUsage } from "../../lib/credits/metered-usage.js";
import { summariesAsk } from "../../lib/credits/asks.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";

/* ── In-flight tracker ───────────────────────────────────────── */

/**
 * Module-scoped Set tracking which (workspaceId, blockId) pairs have
 * a summarize call in flight. Keyed `${workspaceId}:${blockId}`. The
 * entry is added before we await `summarizeBlock` and removed in a
 * `finally` so unhandled exceptions can't leak entries.
 *
 * In-memory only — see file header for the multi-instance follow-up.
 */
const inFlight = new Set<string>();

/**
 * Test-only helpers exposed for the endpoint test suite. Real callers
 * never read or mutate the in-flight set directly.
 */
export function _resetInFlightForTests(): void {
  inFlight.clear();
}
export function _addInFlightForTests(workspaceId: string, blockId: string): void {
  inFlight.add(`${workspaceId}:${blockId}`);
}
export function _inFlightSizeForTests(): number {
  return inFlight.size;
}

/* ── Block-type predicates ──────────────────────────────────── */

/**
 * Block-data variants summarization is in scope for. Mirrors the
 * design doc §2.1 list. Used here to short-circuit unsupported
 * block types BEFORE the summarizeBlock call so the caller sees a
 * meaningful "skipped" reason instead of a generic
 * "unsupported_block_type" returned by summarizeBlock itself
 * (cosmetic; both paths converge on the same outcome).
 */
function isSummaryEligible(block: CanvasBlock): block is CanvasBlock & {
  data: TextBlockData | TableBlockData | NoteBlockData;
} {
  const t = block.data.type;
  return t === "text" || t === "table" || t === "note";
}

/**
 * Compute the canonical text the summarizer hashes for a given block
 * variant. MUST stay byte-equal to the api-side
 * `summarizeBlock`'s `projectBlockToText` AND the projection-side
 * input helpers in `packages/shared/src/types/block-context.ts`.
 *
 * Inlined here (rather than imported) because the apps/api side has
 * the canonical version in `summarize/index.ts` as a private helper
 * — keeping a third copy is the ugliest of three options, but it
 * isolates the route from the projection helpers' module shape.
 * If the api-side projection ever changes, the freshness check below
 * misfires loudly (counter incremented, summary recomputed on the
 * very next call) — we surface the regression rather than silently
 * compute against stale flatten output.
 */
function summaryInputForBlock(data: TextBlockData | TableBlockData | NoteBlockData): string {
  switch (data.type) {
    case "text":
      return data.content ?? "";
    case "note":
      return data.content ?? "";
    case "table": {
      const headerLine = data.columns.map((c) => c.name).join(", ");
      const rowLines = data.rows.map((r) =>
        data.columns.map((c) => r.cells[c.id] ?? "").join(", ")
      );
      const body = [headerLine, ...rowLines].join("\n");
      return data.aiProvenance
        ? `${data.aiProvenance.title} (${data.aiProvenance.skillName})\n${body}`
        : body;
    }
  }
}

/* ── Param schema ───────────────────────────────────────────── */

const paramsSchema = z.object({
  workspaceId: z.string().uuid(),
  blockId: z.string().min(1),
});

/* ── Route plugin ───────────────────────────────────────────── */

export default async function summarizeIfMissingRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post(
    "/workspaces/:workspaceId/blocks/:blockId/summarize-if-missing",
    async (request, reply) => {
      const parsedParams = paramsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply.status(400).send({ error: parsedParams.error.flatten() });
      }
      const { workspaceId, blockId } = parsedParams.data;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // In-flight gate must run BEFORE the DB read so we don't hit the
      // canvas table in the spam-click case. Authz still happens before
      // any in-flight signal is leaked back to the caller — a viewer of
      // a workspace they're not a member of would see the same 404 they
      // would for a real miss.
      const flightKey = `${workspaceId}:${blockId}`;

      // Authz first. Read access is enough — see file-header note.
      const authResult = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return { ok: false as const };
        return { ok: true as const };
      });
      if (!authResult.ok) return; // requireWorkspaceAccess already replied

      // After authz, check the in-flight gate.
      if (inFlight.has(flightKey)) {
        return reply.status(202).send({ kind: "in_progress" });
      }

      // Load the canvas + locate the target block. Read inside an
      // RLS-scoped tx so cross-workspace access can't leak; the
      // workspace_id WHERE filter is doubly-defensive.
      const found = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [canvas] = await tx
          .select()
          .from(canvasStates)
          .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
          .limit(1);
        if (!canvas) return { kind: "no_canvas" as const };

        // Run blocks through migrateBlocks so we operate on the v3
        // shape regardless of what's persisted. Saves us a per-block
        // schemaVersion check below.
        const blocks = migrateBlocks((canvas.blocks ?? []) as CanvasBlock[]);
        const block = blocks.find((b) => b.id === blockId);
        if (!block) return { kind: "no_block" as const };

        return { kind: "found" as const, blocks, block };
      });

      if (found.kind === "no_canvas" || found.kind === "no_block") {
        return reply.status(404).send({ error: "block_not_found" });
      }

      const block = found.block;

      // Short-circuit for unsupported block types.
      if (!isSummaryEligible(block)) {
        return reply
          .status(200)
          .send({ kind: "skipped", reason: "unsupported_block_type" as const });
      }

      // Already-fresh check (idempotency).
      const supportedData = block.data as TextBlockData | TableBlockData | NoteBlockData;
      if (supportedData.summary) {
        const sourceText = summaryInputForBlock(supportedData);
        if (isSummaryFresh(supportedData.summary, sourceText)) {
          return reply.status(200).send({
            kind: "already_fresh",
            summary: supportedData.summary,
          });
        }
      }

      // FIXES-AUDIT-2026-07-10 §Round 2 register, PR 7 — consult the SAME
      // daily runaway tripwire the canvas-PUT sibling checks BEFORE it
      // spends (routes/canvas/... via scheduleSummarizationForCanvas →
      // trigger.ts's per-block budget gate). This endpoint already debited
      // the tripwire (`recordSpend`, below) but never read it back, so a
      // workspace that blew its budget via the canvas-PUT path could still
      // spend unboundedly through this entry point.
      if (getTodaysSpend(workspaceId) + SUMMARIZE_COST_PER_CALL_USD > WORKSPACE_DAILY_BUDGET_USD) {
        return reply.status(200).send({ kind: "skipped", reason: "budget_exceeded" as const });
      }

      // The credit gate, up front like every paid path (launch A-N5, review B1).
      if (
        !(await standaloneCreditGate(
          fastify,
          reply,
          userId,
          orgId,
          1,
          request.authUser!.activeOrgRole ?? null
        ))
      )
        return;

      // Compute. Mark in-flight so concurrent callers see 202.
      inFlight.add(flightKey);
      let result: Awaited<ReturnType<typeof summarizeBlock>>;
      try {
        result = await summarizeBlock(block);
      } finally {
        inFlight.delete(flightKey);
      }

      if (result.kind !== "summary") {
        // skipped or failed — surface the discriminator. Caller falls
        // back to truncation per design doc §3.9.
        return reply.status(200).send(result);
      }

      // CEO-questions 2026-07-09 — meter the REAL provider spend, same
      // spine as the canvas-PUT summarizer sibling (routes/canvas/index.ts
      // onSpend). This endpoint was missed when #649 wired billing into
      // the canvas path; the audit found it live and fully unmetered
      // (Roadmap/execution-plan/FIXES-AUDIT-2026-07-10.md, PR 1). Debit the
      // in-memory runaway tripwire too, so both entry points into
      // `summarizeBlock` stay symmetric (see trigger.ts recordSpend).
      // Best-effort: metering failures log but never fail the response —
      // the summary was already computed and the caller is waiting on it.
      recordSpend(workspaceId, SUMMARIZE_COST_PER_CALL_USD);
      try {
        const providerCostUsd = computeCostUsd(result.summary.model, result.usage);
        if (providerCostUsd > 0) {
          // Fixed key, generated once — reused verbatim on #19's retry
          // attempt so a retry can't double-charge.
          const idempotencyKey = `block_summarize:${randomUUID()}`;
          await withMeteringRetry(
            () =>
              withRLS(fastify.db, { userId, orgId }, (tx) =>
                recordAndSettleStandaloneUsage(
                  tx,
                  {
                    idempotencyKey,
                    userId,
                    orgId,
                    workspaceId,
                    provider: "anthropic",
                    model: result.summary.model,
                    operation: "llm.block_summarize",
                    units: { ...result.usage },
                    providerCostUsd,
                    action: "block_summarize",
                    description: "Canvas block summarization (Haiku, summarize-if-missing)",
                    // One summary, one ask (money M2).
                    metadata: { ask: summariesAsk(idempotencyKey) },
                  },
                  { ensureAccount: fastify.ensureUserBillingAccount }
                )
              ),
            {
              site: "summarizeIfMissing.meterSpend",
              operation: "llm.block_summarize",
              providerCostUsd,
              idempotencyKey,
              workspaceId,
            },
            fastify.log
          );
        }
      } catch (err) {
        // Reaching here means the SYNCHRONOUS cost calc threw, not the write
        // (withMeteringRetry never throws) — kept as its own message, not
        // #19's unified write-failed event, for the same reason as the
        // sidekick-draft site.
        fastify.log.error({ err, workspaceId, blockId }, "block-summarize cost calculation failed");
      }

      // Persist the summary back. Read-modify-write the canvas blocks
      // JSONB; we're patching one block's `data.summary`. Not held in
      // a transaction with the in-flight check — see file-header note
      // on the no-write-conflict-guard tradeoff.
      const updated: BlockSummary = result.summary;
      await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const [canvas] = await tx
          .select()
          .from(canvasStates)
          .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
          .limit(1);
        if (!canvas) return; // race: canvas deleted while computing

        const blocks = migrateBlocks((canvas.blocks ?? []) as CanvasBlock[]);
        const idx = blocks.findIndex((b) => b.id === blockId);
        if (idx === -1) return; // race: block deleted while computing

        const target = blocks[idx]!;
        if (!isSummaryEligible(target)) return; // race: block changed type

        // Patch the summary onto a shallow-cloned block.
        const patchedData = { ...target.data, summary: updated } as
          | TextBlockData
          | TableBlockData
          | NoteBlockData;
        const patchedBlock: CanvasBlock = { ...target, data: patchedData };
        const newBlocks = [...blocks];
        newBlocks[idx] = patchedBlock;

        await tx
          .update(canvasStates)
          .set({ blocks: newBlocks, updatedAt: new Date(), updatedBy: userId })
          .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)));
      });

      return reply.status(200).send({ kind: "computed", summary: updated });
    }
  );
}
