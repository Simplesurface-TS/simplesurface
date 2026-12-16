/**
 * forkRun — the one primitive behind BOTH "branch a chat" and "switch
 * assistants mid-conversation".
 *
 * There is no sessions table: `moe_runs` IS the conversation, `moe_messages`
 * hangs off `run_id` in a flat ordered list, and `moe_sources.session_id` /
 * `moe_citations.session_id` are the run id under an older name. So both
 * features reduce to: create a new run carrying a COPY of the transcript +
 * its provenance up to a chosen sequence number.
 *
 *   - Branch a chat            = fork with the same agent + model, as a
 *                                nested "side thread" of its parent.
 *   - Switch assistants        = fork at the latest turn with a different
 *                                agentId / modelId AND promoteToMain: true,
 *                                which swaps which run is canonical so the
 *                                handoff continues the main line.
 *
 * THE TRAP THIS MODULE EXISTS TO AVOID (see the brief §2.3): `moe_sources`
 * ids are run-scoped ordinals (`s1`, `s2`, …). A continuation turn seeds its
 * `SourceRegistry` counter from `getMaxSourceOrdinal(sessionId)` (always on; the
 * `MOE_SESSION_STABLE_IDS` flag is gone). A fork is a NEW run id; if its sources
 * are not copied onto it, that seed finds nothing, the fork's first retrieved
 * source takes `s1` — which the copied transcript already uses for a
 * DIFFERENT source — and every citation in the copied history silently
 * resolves to the wrong document while still rendering as a valid pill.
 *
 * So: we copy ALL of the parent's `moe_sources` onto the new run id,
 * preserving each `source_id` verbatim. The existing seeding then starts the
 * fork's first turn above the highest copied ordinal — no new counter.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import {
  agents,
  moeCitations,
  moeMessages,
  moeRuns,
  moeSources,
  moeSourceFigures,
  type MoeRunRow,
} from "../db/schema.js";
import type { Database } from "../db/index.js";
import { withRLS, type RlsContext } from "../db/with-rls.js";
import { MODEL_REGISTRY } from "./model-registry.js";
import type { MessageSegment } from "../routes/moe/persistence.js";
import { FILE_STATE_TOOL } from "../moe-next/update/material.js";
import { endOfTurnSeq, visibleMessage } from "./rewind-run.js";

/**
 * Side-thread cap per parent (brief §2.5). A cheap guard against a runaway
 * "keep trying a different angle" loop producing an unbounded nested list.
 */
export const MAX_SIDE_THREADS_PER_PARENT = 10;

export interface ForkRunInput {
  /** The run to fork FROM. Must belong to the caller (stricter than the
   * workspace-wide moe_runs RLS view) — a foreign run reads as not-found. */
  parentRunId: string;
  workspaceId: string;
  /** Copy `moe_messages` with `sequence_num <= atSequenceNum`. Clamped to the
   * parent's real max sequence. */
  atSequenceNum?: number;
  /**
   * "Branch from here" on a message: copy up to the end of that message's turn (lib/rewind-run.ts endOfTurnSeq),
   * so the answer's "Added …" line and its file offer come along. By id, because a live answer knows its id but not
   * its sequence number. Wins over `atSequenceNum`.
   */
  atMessageId?: string;
  /** Undefined = keep the parent's agent. Null = the default Moe persona. */
  agentId?: string | null;
  /** Undefined = keep the parent's model. Null = the platform default model. */
  modelId?: string | null;
  /**
   * true → this fork becomes the canonical (main-line) run and the former
   * parent becomes a side thread of it (the "switch assistants" handoff and
   * the "Make this the main thread" action both route through here). The
   * side-thread cap does not apply in this mode.
   */
  promoteToMain?: boolean;
}

export type ForkRunFailure =
  | "parent_not_found"
  | "message_not_found"
  | "nothing_to_fork"
  | "cross_provider_switch"
  | "invalid_target_model"
  | "side_thread_cap";

export type ForkRunResult =
  | {
      ok: true;
      runId: string;
      copiedMessageCount: number;
      copiedSourceCount: number;
      copiedCitationCount: number;
      /** The sequence the copy was actually taken at (after clamping). */
      forkedAtSequence: number;
      promoted: boolean;
    }
  | { ok: false; reason: ForkRunFailure };

/**
 * The chat-primary provider a `model_id` resolves to. NULL / unknown → the
 * platform default, which is Anthropic (see providers/provider-for-model.ts).
 * Kept model-registry-only (no provider-SDK import) so this stays a cheap
 * pure lookup.
 */
function providerNameForModelId(modelId: string | null | undefined): string {
  if (!modelId) return "anthropic";
  return MODEL_REGISTRY[modelId]?.provider ?? "anthropic";
}

/** True when `modelId` names a real TEXT model on a provider with a chat client. */
function isSelectableChatModel(modelId: string): boolean {
  const info = MODEL_REGISTRY[modelId];
  return Boolean(
    info &&
    (info.kind ?? "text") === "text" &&
    (info.provider === "anthropic" || info.provider === "openai")
  );
}

/**
 * The report state row as a branch cut at `cutoff` starts with: "filed up to here" (`consumedThroughSeq`) no later
 * than the cut, so the branch's own new answers (numbered from the copied rows up) are never read as already filed;
 * and no next questions, ready replies or held answer, which name the parent's messages. Any other row passes through
 * unchanged.
 */
export function branchStateCalls(toolCalls: unknown, cutoff: number): unknown {
  if (!Array.isArray(toolCalls)) return toolCalls;
  const first = toolCalls[0] as { name?: unknown; output?: Record<string, unknown> } | undefined;
  if (first?.name !== FILE_STATE_TOOL) return toolCalls;
  const out = first.output ?? {};
  const consumed = typeof out.consumedThroughSeq === "number" ? out.consumedThroughSeq : 0;
  // An answer held for the asking turn's next turn (put-in-report.ts heldAnswerSeq) is the parent's, not the branch's.
  const { rolledBack: _rolledBack, heldAnswer: _heldAnswer, ...rest } = out;
  return [
    {
      ...first,
      output: {
        ...rest,
        consumedThroughSeq: Math.min(consumed, cutoff),
        answerNext: null,
        answerReplies: null,
      },
    },
    ...toolCalls.slice(1),
  ];
}

/**
 * Swap which of two runs is canonical: the fork takes the parent's lineage
 * slot, and the parent is re-pointed under the fork at the fork's divergence
 * point. Pure pointer arithmetic — no data moves. Reversible: applying it
 * again with the roles swapped restores the original pointers exactly (the
 * promotion round-trip the tests pin).
 */
async function swapLineage(
  tx: Database,
  fork: { id: string; forkedAtSequence: number | null },
  parent: { id: string; forkedFromRunId: string | null; forkedAtSequence: number | null }
): Promise<void> {
  await tx
    .update(moeRuns)
    .set({
      forkedFromRunId: parent.forkedFromRunId,
      forkedAtSequence: parent.forkedAtSequence,
    })
    .where(eq(moeRuns.id, fork.id));
  await tx
    .update(moeRuns)
    .set({ forkedFromRunId: fork.id, forkedAtSequence: fork.forkedAtSequence })
    .where(eq(moeRuns.id, parent.id));
}

/**
 * Create a fork of `parentRunId`. All work happens in ONE RLS-scoped
 * transaction: parent verification, the copy-set, and (optionally) the
 * promote swap either all land or none do.
 */
export async function forkRun(
  db: Database,
  ctx: RlsContext,
  input: ForkRunInput
): Promise<ForkRunResult> {
  return withRLS(db, ctx, async (tx) => {
    // 1. Parent lookup — scoped to the caller's OWN run. moe_runs RLS is
    //    workspace-wide, but a fork is a personal action on your own
    //    conversation; a run that isn't yours reads as not-found (404, not
    //    403 — we don't disclose that it exists).
    const [parent] = (await tx
      .select()
      .from(moeRuns)
      .where(
        and(
          eq(moeRuns.id, input.parentRunId),
          eq(moeRuns.workspaceId, input.workspaceId),
          eq(moeRuns.userId, ctx.userId),
          isNull(moeRuns.deletedAt)
        )
      )
      .limit(1)) as MoeRunRow[];
    if (!parent) return { ok: false, reason: "parent_not_found" as const };

    // 2. Resolve the fork's effective model.
    //   - explicit `modelId` wins (direct callers / tests);
    //   - otherwise, if the agent changed, the agent GOVERNS the model (a
    //     fresh agent run persists the agent's own chat model — see
    //     agent-runtime.ts `modelIdForFreshAgentRun`), and switching to the
    //     default Moe (agentId: null) drops back to the platform default;
    //   - otherwise keep the parent's model.
    let targetModelId: string | null;
    if (input.modelId !== undefined) {
      targetModelId = input.modelId;
    } else if (input.agentId !== undefined && input.agentId !== parent.agentId) {
      if (input.agentId === null) {
        targetModelId = null;
      } else {
        const [agentRow] = (await tx
          .select({ model: agents.model })
          .from(agents)
          .where(
            and(
              eq(agents.id, input.agentId),
              eq(agents.ownerUserId, ctx.userId),
              isNull(agents.deletedAt)
            )
          )
          .limit(1)) as Array<{ model: string | null }>;
        const agentModel = agentRow?.model ?? null;
        targetModelId = agentModel && isSelectableChatModel(agentModel) ? agentModel : null;
      }
    } else {
      targetModelId = parent.modelId;
    }

    // Provider-parity guard (brief §3.3). Copied history carries provider-
    // shaped tool blocks (Anthropic tool_use/tool_result vs OpenAI
    // tool_calls); a cross-provider continuation would send an incompatible
    // transcript. Rejected server-side, not only hidden in the UI.
    if (targetModelId !== parent.modelId) {
      if (targetModelId != null && !isSelectableChatModel(targetModelId)) {
        return { ok: false, reason: "invalid_target_model" as const };
      }
      if (providerNameForModelId(targetModelId) !== providerNameForModelId(parent.modelId)) {
        return { ok: false, reason: "cross_provider_switch" as const };
      }
    }

    // 3. Copy bound. Clamp the requested sequence to the parent's real max —
    //    "fork at the latest turn" (the switch path) just passes a large N.
    const [{ max_seq }] = (await tx.execute(
      sql`SELECT COALESCE(MAX(sequence_num), 0)::int AS max_seq FROM moe_messages WHERE run_id = ${parent.id}`
    )) as unknown as Array<{ max_seq: number }>;
    let requested = input.atSequenceNum ?? max_seq;
    if (input.atMessageId) {
      const end = await endOfTurnSeq(tx, parent.id, input.atMessageId);
      if (end == null) return { ok: false, reason: "message_not_found" as const };
      requested = end;
    }
    const cutoff = Math.min(requested, max_seq);
    if (cutoff < 1) return { ok: false, reason: "nothing_to_fork" as const };

    // 4. Side-thread cap — side threads only; a promote produces a main-line
    //    run (the former parent becomes ITS single child).
    if (!input.promoteToMain) {
      const [{ n }] = (await tx.execute(
        sql`SELECT COUNT(*)::int AS n FROM moe_runs WHERE forked_from_run_id = ${parent.id}`
      )) as unknown as Array<{ n: number }>;
      if (n >= MAX_SIDE_THREADS_PER_PARENT) {
        return { ok: false, reason: "side_thread_cap" as const };
      }
    }

    // 5. The new run row. Full column classification (brief §2.4):
    //
    //   COPY  : workspace_id, user_id (== caller), title, agent_id*, model_id*
    //           (*overridden by the input when provided)
    //   NEW   : id (fresh uuid), started_at / ended_at / last_message_at (now —
    //           the fork was just created; last_message_at bubbles it up the
    //           panel), forked_from_run_id / forked_at_sequence
    //   RESET : status ('completed' — the fork is not running until the user
    //           sends a turn), total_input_tokens, total_output_tokens,
    //           total_cache_creation_tokens, total_credits_billed (all
    //           per-run spend accumulators — carrying them forward would
    //           double-count every fork in the cost panel), fallback_used,
    //           stop_reason, error_message, last_persisted_frame_id
    //           (cold-resume seam — the fork has no SSE frame history),
    //           template_source_run_id / template_imported_at /
    //           template_label_cleared_at (the fork's provenance is the
    //           lineage columns, NOT a template import — conflating them
    //           would mislabel the sessions row), deleted_at.
    const now = new Date();
    const newRunId = randomUUID();
    await tx.insert(moeRuns).values({
      id: newRunId,
      workspaceId: parent.workspaceId,
      userId: parent.userId,
      title: parent.title,
      agentId: input.agentId !== undefined ? input.agentId : parent.agentId,
      modelId: targetModelId,
      status: "completed",
      startedAt: now,
      endedAt: now,
      lastMessageAt: now,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheCreationTokens: 0,
      totalCreditsBilled: 0,
      fallbackUsed: false,
      stopReason: null,
      errorMessage: null,
      lastPersistedFrameId: null,
      templateSourceRunId: null,
      templateImportedAt: null,
      templateLabelClearedAt: null,
      forkedFromRunId: parent.id,
      forkedAtSequence: cutoff,
      deletedAt: null,
    });

    // 6. moe_messages — every row with sequence_num <= cutoff. sequence_num is
    //    PRESERVED verbatim (the copied transcript's internal references
    //    depend on it); ids are fresh; segments / tool_calls / role / round_id
    //    carry as-is (already sanitized on their original write). created_at
    //    is preserved so the copied history reads with its real timeline.
    //    Messages a rewind took out of the parent are not copied (a branch never brings them back). The chat's report
    //    state row is copied wherever it sits: it is the chat's link to its report, not a turn, and a branch cut
    //    before it would otherwise lose the report.
    const messages = await tx
      .select()
      .from(moeMessages)
      .where(
        and(
          eq(moeMessages.runId, parent.id),
          visibleMessage,
          or(
            lte(moeMessages.sequenceNum, cutoff),
            sql`coalesce(${moeMessages.toolCalls}->0->>'name', '') = ${FILE_STATE_TOOL}`
          )
        )
      )
      .orderBy(asc(moeMessages.sequenceNum));

    if (messages.length > 0) {
      await tx.insert(moeMessages).values(
        messages.map((m) => ({
          id: randomUUID(),
          runId: newRunId,
          role: m.role,
          segments: m.segments,
          toolCalls: branchStateCalls(m.toolCalls, cutoff),
          sequenceNum: m.sequenceNum,
          roundId: m.roundId,
          createdAt: m.createdAt,
        }))
      );
    }

    // 7. moe_sources — ALL rows for the parent run, source_id PRESERVED. THIS
    //    is the copy that keeps the ordinal seeding correct (see the header).
    const sources = await tx.select().from(moeSources).where(eq(moeSources.sessionId, parent.id));

    if (sources.length > 0) {
      await tx.insert(moeSources).values(
        sources.map((s) => ({
          id: randomUUID(),
          workspaceId: s.workspaceId,
          sessionId: newRunId,
          sourceId: s.sourceId,
          url: s.url,
          title: s.title,
          publishedAt: s.publishedAt,
          excerpt: s.excerpt,
          bodyText: s.bodyText,
          readStatus: s.readStatus,
          qualityTier: s.qualityTier,
          createdAt: s.createdAt,
        }))
      );
    }

    // 7b. moe_source_figures — each source's figure ledger, source_id preserved like the sources it belongs to.
    const ledgers = await tx
      .select()
      .from(moeSourceFigures)
      .where(eq(moeSourceFigures.sessionId, parent.id));
    if (ledgers.length > 0) {
      await tx.insert(moeSourceFigures).values(
        ledgers.map((l) => ({
          id: randomUUID(),
          workspaceId: l.workspaceId,
          sessionId: newRunId,
          sourceId: l.sourceId,
          extractor: l.extractor,
          state: l.state,
          chars: l.chars,
          head: l.head,
          figures: l.figures,
          createdAt: l.createdAt,
        }))
      );
    }

    // 8. moe_citations — the source→artifact edges. For `chat` citations the
    //    artifact_id is a cite tool_use_id that lives inside a message; we
    //    copy only those whose message was copied (brief §2.2 — "rows
    //    belonging to copied messages"). Non-`chat` edges (canvas block /
    //    document / sheet / slide) have no message linkage and the canvas is
    //    workspace-scoped (shared, not copied), so we carry them so a block's
    //    "citations for X" badge still resolves in the fork.
    const copiedCiteToolUseIds = new Set<string>();
    for (const m of messages) {
      const segs = (m.segments as MessageSegment[] | null) ?? [];
      for (const seg of segs) {
        if (seg && seg.type === "cite" && typeof seg.toolUseId === "string") {
          copiedCiteToolUseIds.add(seg.toolUseId);
        }
      }
    }
    const citations = await tx
      .select()
      .from(moeCitations)
      .where(eq(moeCitations.sessionId, parent.id));
    const citationsToCopy = citations.filter(
      (c) => c.artifactType !== "chat" || copiedCiteToolUseIds.has(c.artifactId)
    );
    if (citationsToCopy.length > 0) {
      await tx.insert(moeCitations).values(
        citationsToCopy.map((c) => ({
          id: randomUUID(),
          workspaceId: c.workspaceId,
          sessionId: newRunId,
          sourceId: c.sourceId,
          artifactType: c.artifactType,
          artifactId: c.artifactId,
          createdAt: c.createdAt,
        }))
      );
    }

    // NOT copied (brief §2.2):
    //   - moe_run_plans / moe_run_plan_stages — plan mode is being removed.
    //   - moe_connector_consents — a consent is a GRANT, not history; silently
    //     extending it to a new conversation widens an authorisation the user
    //     gave once. The fork re-asks.

    // 9. Promote — the fork becomes canonical, the former parent a side
    //    thread of it. Same swap the standalone "Make this the main thread"
    //    action uses.
    if (input.promoteToMain) {
      await swapLineage(
        tx,
        { id: newRunId, forkedAtSequence: cutoff },
        {
          id: parent.id,
          forkedFromRunId: parent.forkedFromRunId,
          forkedAtSequence: parent.forkedAtSequence,
        }
      );
    }

    return {
      ok: true as const,
      runId: newRunId,
      copiedMessageCount: messages.length,
      copiedSourceCount: sources.length,
      copiedCitationCount: citationsToCopy.length,
      forkedAtSequence: cutoff,
      promoted: Boolean(input.promoteToMain),
    };
  });
}

export type PromoteMainThreadResult =
  | { ok: true; runId: string; demotedRunId: string | null; alreadyMain: boolean }
  | { ok: false; reason: "run_not_found" };

/**
 * "Make this the main thread" — promote an existing fork so it is canonical
 * and its former parent hangs off it. A pointer flip, not a data merge; it
 * round-trips (promote back to restore). Idempotent on a run that is already
 * a main thread.
 */
export async function promoteMainThread(
  db: Database,
  ctx: RlsContext,
  input: { runId: string; workspaceId: string }
): Promise<PromoteMainThreadResult> {
  return withRLS(db, ctx, async (tx) => {
    const [fork] = (await tx
      .select()
      .from(moeRuns)
      .where(
        and(
          eq(moeRuns.id, input.runId),
          eq(moeRuns.workspaceId, input.workspaceId),
          eq(moeRuns.userId, ctx.userId),
          isNull(moeRuns.deletedAt)
        )
      )
      .limit(1)) as MoeRunRow[];
    if (!fork) return { ok: false, reason: "run_not_found" as const };
    if (fork.forkedFromRunId == null) {
      return { ok: true as const, runId: fork.id, demotedRunId: null, alreadyMain: true };
    }

    const [parent] = (await tx
      .select()
      .from(moeRuns)
      .where(eq(moeRuns.id, fork.forkedFromRunId))
      .limit(1)) as MoeRunRow[];
    // Parent row gone (hard-deleted / erased) — the fork is already
    // effectively a root; just clear its dangling pointer.
    if (!parent) {
      await tx
        .update(moeRuns)
        .set({ forkedFromRunId: null, forkedAtSequence: null })
        .where(eq(moeRuns.id, fork.id));
      return { ok: true as const, runId: fork.id, demotedRunId: null, alreadyMain: false };
    }

    await swapLineage(
      tx,
      { id: fork.id, forkedAtSequence: fork.forkedAtSequence },
      {
        id: parent.id,
        forkedFromRunId: parent.forkedFromRunId,
        forkedAtSequence: parent.forkedAtSequence,
      }
    );
    return { ok: true as const, runId: fork.id, demotedRunId: parent.id, alreadyMain: false };
  });
}
