import type { FastifyInstance } from "fastify";
import { standaloneCreditRefusal } from "../../lib/credits/standalone-gate.js";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { canvasStates } from "../../db/schema.js";
import {
  migrateBlocks,
  saveCanvasSchema,
  type BlockSummary,
  type CanvasBlock,
} from "@simplesurface/shared";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { mergeTombstones, normalizeStoredTombstones } from "../../lib/canvas-tombstones.js";
import { computeCostUsd } from "../../lib/cost-calculator.js";
import {
  recordUsageEvent,
  resolveOrProvisionAccount,
  settleStandaloneUsageBatch,
} from "../../lib/credits/metered-usage.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { summariesAsk } from "../../lib/credits/asks.js";
// Sprint 27.2.3 — fire-and-forget summarize trigger. Schedules a
// debounced batch summarize for any oversize-prone blocks in the
// canvas; the PUT response is NOT held while the batch runs.
import { scheduleSummarizationForCanvas } from "../../lib/summarize/trigger.js";
import { syncAuthorShares } from "./shared.js";
import { publishCanvasChanges } from "../../lib/collab/canvas-live.js";

export default async function canvasRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  // GET /workspaces/:workspaceId/canvas
  fastify.get("/workspaces/:workspaceId/canvas", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Any member (viewer+) can read the canvas.
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return;

      // K4 — one canvas per person: the caller's own row.
      const [canvas] = await tx
        .select()
        .from(canvasStates)
        .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
        .limit(1);

      if (!canvas) {
        return reply.send({
          workspaceId,
          blocks: [],
          connections: [],
          viewport: { zoom: 1, panX: 0, panY: 0 },
          deletedBlockIds: [],
          version: 0,
          updatedAt: null,
          userId,
          placements: [],
        });
      }

      // Sprint 26.2 — run persisted blocks through `migrateBlocks` so
      // legacy result-table types (researchResultTable / marketSizing
      // ResultTable / swotResultTable) get rewritten to the unified
      // `type: "table"` + `aiProvenance` shape before the client sees
      // them. Idempotent for blocks already at v2; cheap (pure JS).
      // Migrations are documented in `packages/shared/src/migrations/`.
      const migratedBlocks = migrateBlocks((canvas.blocks ?? []) as CanvasBlock[]);

      return reply.send({
        workspaceId: canvas.workspaceId,
        blocks: migratedBlocks,
        connections: canvas.connections || [],
        viewport: canvas.viewport,
        // Issue #2 — the delete tombstones the client's spawn handler consults
        // before replaying a run's canvas artifacts on reload. Issue #10 —
        // stored as a timestamped map; the wire shape to the client stays a
        // plain id list (client-side suppression checks don't need the
        // timestamp, only the PUT delta protocol does).
        deletedBlockIds: Object.keys(normalizeStoredTombstones(canvas.deletedBlockIds)),
        version: canvas.version,
        updatedAt: canvas.updatedAt,
        // K4 — who "me" is (the author stamped on new blocks), and where the shared blocks I pulled sit.
        userId,
        placements: canvas.sharedPlacements ?? [],
      });
    });
  });

  // PUT /workspaces/:workspaceId/canvas
  fastify.put("/workspaces/:workspaceId/canvas", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    const parsed = saveCanvasSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    // Authz + version check + upsert wrapped in a single RLS-scoped
    // transaction so session variables cover every statement.
    const result = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Only editors and owners can write the canvas. Viewers are
      // rejected with a real 403 (not 404) so the UI can render a
      // clear "read-only" message instead of a confused empty state.
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
        minRole: "editor",
      });
      if (!access) return null;

      const {
        blocks,
        connections,
        viewport,
        version,
        deletedBlockIds,
        deletedBlockIdsAdded,
        deletedBlockIdsRemoved,
      } = parsed.data;

      const [existing] = await tx
        .select({ version: canvasStates.version, deletedBlockIds: canvasStates.deletedBlockIds })
        .from(canvasStates)
        .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
        .limit(1);

      if (existing && existing.version >= version) {
        return { conflict: true as const, serverVersion: existing.version };
      }

      // Issue #10 — ALWAYS merge (never a raw replace), even when this save
      // carries no tombstone changes at all: an unconditional merge is what
      // applies the prune (TOMBSTONE_PRUNE_MS) on every write, which is how
      // the list stays bounded without a separate sweep job. When neither
      // legacy `deletedBlockIds` nor a delta field is present, the merge is
      // a no-op on membership (current state, pruned) — equivalent to the
      // old omit-guard's "leave untouched", but bounded now instead of
      // growing forever.
      const mergedTombstones = mergeTombstones({
        current: normalizeStoredTombstones(existing?.deletedBlockIds),
        added: deletedBlockIdsAdded,
        removed: deletedBlockIdsRemoved,
        legacySnapshot:
          deletedBlockIdsAdded === undefined && deletedBlockIdsRemoved === undefined
            ? deletedBlockIds
            : undefined,
        nowMs: Date.now(),
      });

      if (existing) {
        await tx
          .update(canvasStates)
          .set({
            blocks,
            connections,
            viewport,
            deletedBlockIds: mergedTombstones,
            version,
            updatedAt: new Date(),
            updatedBy: userId,
          })
          .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)));
      } else {
        await tx.insert(canvasStates).values({
          workspaceId,
          userId,
          blocks,
          connections,
          viewport,
          deletedBlockIds: mergedTombstones,
          version,
          updatedBy: userId,
        });
      }

      // K4 — the caller's own shared blocks follow their edits (content and the links between them). Their place on
      // others' canvases is theirs; a block deleted here stays shared (it is back in the Shared list).
      const live = await syncAuthorShares(tx, {
        workspaceId,
        userId,
        blocks: blocks as CanvasBlock[],
        connections,
      });

      return { conflict: false as const, live };
    });

    if (result === null) return;

    if (result.conflict) {
      return reply.status(409).send({
        error: "Version conflict",
        serverVersion: result.serverVersion,
      });
    }

    // K5 — my shared blocks changed with this save: every member's canvas hears it (committed by now).
    publishCanvasChanges(fastify, workspaceId, userId, result.live);

    // Sprint 27.2.3 — fire-and-forget summarize trigger. After the
    // canvas is durably written, schedule a debounced background
    // summarize batch for any oversize-prone blocks. The schedule
    // call returns immediately; the actual Anthropic Haiku calls
    // happen 5 seconds later (sooner if no new edits land), and any
    // resulting summaries are persisted via `persistBlockSummary`
    // below — a separate small write that targets the single block.
    //
    // We do NOT await the schedule fn or the persist callback. The
    // PUT responds 200 as soon as the canvas is written; summaries
    // materialize asynchronously and are visible on the next GET.
    // Per design §2.3 — the Ask-Moe path MUST NOT be blocked on
    // summarization; truncation is the legitimate fallback when a
    // summary hasn't arrived yet.
    // #32 — a single debounced batch can summarize several oversize blocks
    // from one canvas edit. Each block's real spend is real-cheap
    // ($0.0008/call) but recording+settling it independently (the pre-#32
    // shape) ceiled EACH one to a minimum credit — a $0.40 charge for
    // $0.0032 of actual spend on a 4-block batch. Record each block's
    // event as it completes (attribution preserved, one row per block)
    // but settle the whole batch ONCE after the loop finishes, mirroring
    // settleUsageForRun's own Fix A2. The account is resolved/provisioned
    // at most once per batch (memoized in this closure), not once per
    // block — same account either way, no reason to re-resolve.
    const summarizeIdempotencyKeys: string[] = [];
    // The batch's summaries settle in one debit and count as one ask (money M2).
    const summariesBatch = summariesAsk(randomUUID());
    let resolvedAccount: Awaited<ReturnType<typeof resolveOrProvisionAccount>> | undefined;

    scheduleSummarizationForCanvas({
      workspaceId,
      blocks: parsed.data.blocks as CanvasBlock[],
      // The credit gate, once per batch before any paid call (launch A-N5, review B1): a company with no shared
      // balance, or an empty balance, skips the summaries (the save itself already succeeded).
      canSpend: async () =>
        (await standaloneCreditRefusal(
          fastify,
          userId,
          orgId ?? null,
          1,
          request.authUser!.activeOrgRole ?? null
        )) === null,
      onSummariesReady: async (blockId, summary) => {
        await persistBlockSummary(fastify, { workspaceId, userId, orgId }, blockId, summary);
      },
      // CEO-questions 2026-07-09 — summarize is a paid Haiku call that used
      // to skip the billing spine entirely. Put its REAL spend on the
      // standalone metered path (record now, settle once per batch below).
      // Best-effort: metering failures log but never affect the
      // (already-sent) 200.
      onSpend: async ({ model, usage }) => {
        const providerCostUsd = computeCostUsd(model, usage);
        if (!(providerCostUsd > 0)) return;
        if (resolvedAccount === undefined) {
          resolvedAccount = await withRLS(fastify.db, { userId, orgId }, (tx) =>
            resolveOrProvisionAccount(
              tx,
              { userId, orgId },
              { ensureAccount: fastify.ensureUserBillingAccount }
            )
          );
        }
        const idempotencyKey = `block_summarize:${randomUUID()}`;
        const event = await withMeteringRetry(
          () =>
            withRLS(fastify.db, { userId, orgId }, (tx) =>
              recordUsageEvent(tx, {
                idempotencyKey,
                userId,
                orgId,
                workspaceId,
                accountId: resolvedAccount?.accountId ?? null,
                provider: "anthropic",
                model,
                operation: "llm.block_summarize",
                units: { ...usage },
                providerCostUsd,
                metadata: { ask: summariesBatch },
              })
            ),
          {
            site: "canvas.onSpend",
            operation: "llm.block_summarize",
            providerCostUsd,
            idempotencyKey,
            workspaceId,
          },
          fastify.log
        );
        if (event) summarizeIdempotencyKeys.push(idempotencyKey);
      },
      onBatchSettle: async () => {
        if (summarizeIdempotencyKeys.length === 0) return;
        await withMeteringRetry(
          () =>
            withRLS(fastify.db, { userId, orgId }, (tx) =>
              settleStandaloneUsageBatch(tx, {
                idempotencyKeys: summarizeIdempotencyKeys,
                userId,
                action: "block_summarize",
                description: `Canvas block summarization (Haiku) × ${summarizeIdempotencyKeys.length} block${summarizeIdempotencyKeys.length === 1 ? "" : "s"}`,
              })
            ),
          {
            site: "canvas.onBatchSettle",
            operation: "settle_standalone_batch",
            workspaceId,
          },
          fastify.log
        );
      },
    });

    return reply.send({
      workspaceId,
      version: parsed.data.version,
      updatedAt: new Date().toISOString(),
    });
  });
}

/**
 * Persist a single block's summary back to the canvas state.
 *
 * Sprint 27.2.3 — invoked by the `scheduleSummarizationForCanvas`
 * callback once a summary has been computed. Reads the latest
 * canvas blocks, locates the target block by id, attaches the
 * summary to its `data.summary` field, and writes the whole blocks
 * array back. Idempotent: if the block was edited again since the
 * summarize started, the new edit's debounce will eventually
 * re-summarize, and last-write-wins on the summary field is
 * acceptable per design §3 (the next read will see whichever
 * summary won the race; a stale summary triggers a re-summarize
 * via the freshness gate in 27.2.4).
 *
 * Why we re-read the blocks instead of patching the snapshot
 * captured at PUT time: between the PUT and the summarize
 * completing (5+s later) other edits may have landed. Reading
 * fresh keeps us from clobbering them.
 *
 * Errors are swallowed by the caller (the trigger module catches
 * its own callback throws). We still log here so an operator can
 * see persist-failures in Cloud Logging without opening a trace.
 */
async function persistBlockSummary(
  fastify: FastifyInstance,
  ctx: { workspaceId: string; userId: string; orgId: string | null },
  blockId: string,
  summary: BlockSummary
): Promise<void> {
  try {
    await withRLS(fastify.db, { userId: ctx.userId, orgId: ctx.orgId }, async (tx) => {
      const [row] = await tx
        .select({ blocks: canvasStates.blocks, version: canvasStates.version })
        .from(canvasStates)
        .where(
          and(eq(canvasStates.workspaceId, ctx.workspaceId), eq(canvasStates.userId, ctx.userId))
        )
        .limit(1);

      if (!row) {
        // The canvas was deleted between PUT and summarize-complete.
        // No-op; nothing to persist.
        return;
      }

      const blocks = (row.blocks ?? []) as CanvasBlock[];
      const idx = blocks.findIndex((b) => b.id === blockId);
      if (idx === -1) {
        // Block was removed in a concurrent edit. No-op.
        return;
      }

      const target = blocks[idx];
      // Only the summary-eligible variants accept a `summary` field —
      // mirror the eligibility check from the trigger module so a
      // weird race that swapped the block type to e.g. `image`
      // doesn't write into a field that doesn't exist on that variant.
      if (
        target.data.type !== "text" &&
        target.data.type !== "table" &&
        target.data.type !== "note"
      ) {
        return;
      }

      const updatedBlocks: CanvasBlock[] = [
        ...blocks.slice(0, idx),
        {
          ...target,
          data: { ...target.data, summary },
        } as CanvasBlock,
        ...blocks.slice(idx + 1),
      ];

      await tx
        .update(canvasStates)
        .set({
          blocks: updatedBlocks,
          // We deliberately do NOT bump `version` here — version is the
          // analyst's optimistic-concurrency counter for canvas edits.
          // A summary write is server-side internal infra; bumping it
          // would invalidate any in-flight client save with a 409.
          // `updatedAt` IS bumped so operators can correlate the
          // summary write with its trace.
          updatedAt: new Date(),
        })
        .where(
          and(eq(canvasStates.workspaceId, ctx.workspaceId), eq(canvasStates.userId, ctx.userId))
        );
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[summarize] persistBlockSummary failed", {
      workspaceId: ctx.workspaceId,
      blockId,
      error: message,
    });
  }
}
