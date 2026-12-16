/**
 * Moe run persistence (Sprint 8).
 *
 * Centralises every DB write the orchestrator does against `moe_runs`
 * and `moe_messages`. The orchestrator's hot path is already busy
 * threading SSE state; keeping persistence behind a small set of
 * named functions means that code reads as "start run" / "append
 * user message" / "append assistant message" / "finalize" rather
 * than as inline SQL.
 *
 * Every call wraps in `withRLS(…, { userId, orgId }, …)` — Sprint
 * 7.2 requires this for tenant-scoped tables. `moe_runs` + `moe_
 * messages` policies gate on workspace membership via the SECURITY
 * DEFINER `user_is_workspace_member` helper.
 *
 * Concurrency: sequence_num uses `COALESCE(MAX(seq)+1, 1)`; the
 * UNIQUE (run_id, sequence_num) constraint is the belt-and-braces.
 * A Moe run is single-threaded through the SSE orchestrator, so a
 * concurrent append can only happen on a pathological duplicate
 * request — the UNIQUE violation surfaces as a 5xx in that case,
 * which is the right failure mode.
 */

import { and, asc, desc, eq, isNull, lt, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { moeRunSummarySchema, normalizeToolCallRecords } from "@simplesurface/shared";
import type { MoeCitationLabel, MoeQuotePlace, MoeRunSummary } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { moeMessages, moeRuns, type MoeMessageRole, type MoeRunStatus } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { sanitizeForJsonb } from "../../lib/sanitize-jsonb.js";
import { STALE_RUN_REAP_MINUTES } from "../../lib/stale-run-reaper.js";
import { asTier, type Tier } from "../../moe-next/models.js";

export interface RunPersistContext {
  userId: string;
  orgId: string | null;
}

export interface ToolCallRecord {
  tool_use_id: string;
  name: string;
  status: "completed" | "errored";
  input?: unknown;
  output?: unknown;
  error?: string;
  latency_ms?: number;
}

export interface MessageSegmentText {
  type: "text";
  text: string;
  /**
   * A note code wrote under the answer before 11 Nov, not Moe's words (C4b): "check" is the answer check's "Not done: …"
   * line. No longer written (the check's line goes on the turn's record); a stored row that still carries one is read
   * without it, everywhere (update/material.ts textOf, the web's coerceMessageSegments).
   */
  note?: "check";
}
/**
 * The passage one citation points at, so the chat opens THAT passage (and a PDF at its page), not the source's first.
 * `page` is a document page number (a PDF passage's "Page N:" label); `excerpt` is the passage as Moe read it.
 */
export interface CitedPassage {
  sourceId: string;
  page?: number;
  excerpt?: string;
}
export interface MessageSegmentCite {
  type: "cite";
  toolUseId: string;
  sourceIds: string[];
  claim?: string;
  /** The passages the answer's markers named ("[S3.1]"), one per cited passage; absent for a source-level marker. */
  passages?: CitedPassage[];
  /**
   * The page of the cited passage when the source is a PDF (the reader labels each passage "Page N:"): where a click
   * opens the source. `pages` lists them all when one chip cites passages on several pages (`page` is the first).
   */
  page?: number;
  pages?: number[];
  /**
   * Phase 1c.2 — provenance grounding label, patched on AFTER the run's
   * non-blocking labeling pass (see applyCitationLabels). Absent on the
   * initial per-round insert (labels don't exist yet) and whenever
   * TRUST_LABELING is off. Rides the existing `segments` jsonb column, so
   * it round-trips to the web on reload with no migration — the badge
   * survives a refresh.
   */
  label?: MoeCitationLabel;
}
/**
 * Smart update (/update) — the preview card of one update proposal. The proposal itself (changes, status,
 * result) is stored on the same message's `tool_calls` (name "moe_update"); see routes/moe/update-store.ts.
 */
export interface MessageSegmentUpdateProposal {
  type: "update_proposal";
  proposalId: string;
}
/**
 * The Document Engine (LEAD-CONTRACT.md §3) — an offer for a file, shown under Moe's line. The offer itself lives in
 * `file_jobs` (lib/file-jobs.ts); the web hydrates it with GET /moe/files/offers/:offerId.
 */
export interface MessageSegmentFileOffer {
  type: "file_offer";
  offerId: string;
}
/**
 * A pointer under a later answer to a file offer an earlier answer of the chat holds, still open (make_file found the
 * same card, C4b): the chat shows a link that brings that card into view. Never a second copy of the card, so nothing
 * that reads a message's `file_offer` segments (Roll back, the deck's material, one card per job) counts it.
 */
export interface MessageSegmentOfferPointer {
  type: "offer_pointer";
  offerId: string;
}
/** The live frame's name (`tool_call:completed`, output `{ openOfferId }`) that carries the pointer to the chat. */
export const OFFER_POINTER_FRAME = "offer_pointer";
/**
 * A picture Moe drew in this turn (moe-next/image.ts), shown under the answer as a thumbnail that opens larger and
 * downloads. The bytes are an `images` row (GET /api/images/:imageId); the segment keeps what the chat needs to lay it
 * out before they load, so it is the same after a reload.
 */
export interface MessageSegmentImage {
  type: "image";
  imageId: string;
  alt: string;
  widthPx: number;
  heightPx: number;
  /** Placed on the canvas too. */
  onCanvas?: boolean;
}
/** A file job's card: progress while it runs, then the finished file. Hydrated with GET /moe/files/jobs/:jobId. */
export interface MessageSegmentFileJob {
  type: "file_job";
  jobId: string;
}
/**
 * feat/workflows: a workflow job's Start card under Moe's answer, then its running line and how it ended (the one Start
 * card, the file offer card generalised). Hydrated with GET /moe/workflows/jobs/:jobId.
 */
export interface MessageSegmentWorkflowJob {
  type: "workflow_job";
  jobId: string;
}
/**
 * The chat window (LEAD-CONTRACT.md §8.3): what the run did and cost, kept on the answer so its done line survives a
 * reload. The thread route returns it as the message's `summary` (splitRunSummary), never as a segment.
 */
export interface MessageSegmentRunSummary {
  type: "run_summary";
  summary: MoeRunSummary;
}
/**
 * One passage of an earlier answer the analyst selected and replied to ("Reply" on a selection); a message may carry
 * several, from different answers. Stored on the analyst's message before its text; never part of the text, so the
 * code checks that read the analyst's words (the title, the file ask, the go-ahead) never read Moe's quoted words as
 * theirs.
 */
export interface MessageSegmentQuote {
  type: "quote";
  text: string;
  /** The answer the passage was selected in. */
  messageId?: string;
  /** The file it was selected in, when it came from the editor ("Ask Moe" in the DOCX editor). */
  place?: MoeQuotePlace;
  /** What the analyst wrote about this passage in the box at the highlight: their words, never Moe's. */
  comment?: string;
}
/**
 * C3 — the analyst asked this from the canvas ("Ask Moe" beside the selected blocks): the blocks it was about (their
 * board id and title when asked, so the thread still says which after they change), and who asked. Stored on the
 * analyst's message before its text, like a quote; never part of the text.
 */
export interface MessageSegmentCanvasAsk {
  type: "canvas_ask";
  blocks: { id: string; ref?: string; title: string }[];
  /** The user who asked: the board will be shared, so the ask records whose it was. */
  askedBy: string;
}
export type MessageSegment = MessageSegmentText | MessageSegmentCite;
/** Any segment a stored message may carry: the answer's own, a smart-update proposal card, a file offer or job, the
 *  run's summary, the passage the analyst replied to. */
export type StoredMessageSegment =
  | MessageSegment
  | MessageSegmentUpdateProposal
  | MessageSegmentFileOffer
  | MessageSegmentOfferPointer
  | MessageSegmentFileJob
  | MessageSegmentImage
  | MessageSegmentWorkflowJob
  | MessageSegmentRunSummary
  | MessageSegmentQuote
  | MessageSegmentCanvasAsk;

/**
 * A stored message's segments without its run summary, and the summary (null when it has none or the stored one no
 * longer parses).
 */
export function splitRunSummary(segments: unknown): {
  segments: unknown[];
  summary: MoeRunSummary | null;
} {
  const all = Array.isArray(segments) ? (segments as unknown[]) : [];
  let summary: MoeRunSummary | null = null;
  const rest = all.filter((s) => {
    if ((s as { type?: unknown } | null)?.type !== "run_summary") return true;
    const parsed = moeRunSummarySchema.safeParse((s as { summary?: unknown }).summary);
    if (parsed.success) summary = parsed.data;
    return false;
  });
  return { segments: rest, summary };
}

/**
 * Sprint 1B — item B — segment-level idempotency (belt-and-braces).
 *
 * Collapses an EXACT adjacent-duplicate text segment (same `text`) into one,
 * leaving cites and non-identical text untouched. The turn's accumulated
 * segments are already deduped by construction in the orchestrator, so this is
 * a no-op on the healthy path; it exists so a re-emitted block on a
 * crash/resume boundary can never persist the same paragraph twice. Pure +
 * order-preserving; exported for unit tests (no DB). Only cares about the
 * immediate predecessor — a legitimately repeated paragraph separated by other
 * content is preserved.
 */
export function dedupeAdjacentTextSegments<S extends StoredMessageSegment>(segments: S[]): S[] {
  const out: S[] = [];
  for (const seg of segments) {
    const prev = out[out.length - 1];
    if (
      seg.type === "text" &&
      prev?.type === "text" &&
      prev.text === seg.text &&
      seg.text.length > 0
    ) {
      continue; // exact adjacent duplicate — drop
    }
    out.push(seg);
  }
  return out;
}

/**
 * Idempotent-on-conflict start. Three shapes handled:
 *
 *   1. `sessionId` unset → fresh run; INSERT a new row; `runId =
 *      RETURNING id`.
 *   2. `sessionId` set AND a matching run exists under RLS → treat
 *      as continuation; UPDATE `last_message_at = now()` and
 *      return the existing row.
 *   3. `sessionId` set but no row is visible under RLS → treat as
 *      fresh (friendly fallback: a stale sessionId from a deleted
 *      run just starts a new conversation instead of 500-ing).
 *
 * The returned object describes which of the above fired so the
 * orchestrator can decide whether to rehydrate prior messages.
 */
export interface StartRunResult {
  runId: string;
  /** A turn refused: the chat is still answering an earlier turn. Nothing was changed. */
  busy?: true;
  isContinuation: boolean;
  /** Total messages already in the run (0 for fresh starts). */
  priorMessageCount: number;
  /**
   * The agent this conversation runs as — NULL = default Moe. On a fresh
   * start this echoes the request's `agentId`; on a CONTINUATION it is the
   * run row's persisted agent (the conversation's agent is fixed; switching
   * agents starts a new run), NOT whatever the request carried.
   */
  agentId: string | null;
  /**
   * The model this conversation runs on — NULL = the platform default. Same
   * lock semantics as `agentId`: a fresh start echoes the request's
   * `modelId`; a CONTINUATION returns the run row's PERSISTED model (the
   * conversation's model is fixed; switching models starts a new run), NOT
   * whatever the request carried. The orchestrator resolves this id to a
   * provider client (providers/provider-for-model.ts).
   */
  modelId: string | null;
}

/**
 * Read-only peek at an existing run's locked agent + model, WITHOUT any
 * status write (run-lifecycle hardening, PR-2).
 *
 * `startOrContinueRun` flips a continued run's status → 'running' as a
 * side effect, so validating the persisted model AFTER it could return a
 * 400/422 and strand the row 'running' forever (no stream ever opens to
 * finalize it). The orchestrator now peeks here FIRST — resolving the
 * effective model for validation — and only calls startOrContinueRun
 * (the status flip) once the request is known-good.
 *
 * RLS-scoped + workspace-matched, exactly like startOrContinueRun's
 * existing-run lookup, so a stale/foreign sessionId returns null and the
 * caller treats it as a fresh start (identical fall-through semantics).
 */
export async function peekRunContext(
  db: Database,
  ctx: RunPersistContext,
  input: { workspaceId: string; sessionId?: string }
): Promise<{ agentId: string | null; modelId: string | null; tier: Tier | null } | null> {
  if (!input.sessionId) return null;
  return withRLS(db, ctx, async (tx) => {
    const existing = await tx
      .select({ agentId: moeRuns.agentId, modelId: moeRuns.modelId, tier: moeRuns.tier })
      .from(moeRuns)
      // The caller's own chat only (chats are private, K2): someone else's reads as no chat.
      .where(
        and(
          eq(moeRuns.id, input.sessionId!),
          eq(moeRuns.workspaceId, input.workspaceId),
          eq(moeRuns.userId, ctx.userId)
        )
      )
      .limit(1);
    if (existing.length === 0) return null;
    return {
      agentId: existing[0].agentId ?? null,
      modelId: existing[0].modelId ?? null,
      // The tier the chat was started on; null when the row holds none we know (resolveTier then falls through).
      tier: asTier(existing[0].tier),
    };
  });
}

export async function startOrContinueRun(
  db: Database,
  ctx: RunPersistContext,
  input: {
    workspaceId: string;
    sessionId?: string;
    title: string;
    /**
     * The agent to start this conversation as (null/undefined = default
     * Moe). Used only on a FRESH start — a continuation keeps the run row's
     * existing agent (switching agents starts a new conversation upstream).
     */
    agentId?: string | null;
    /**
     * The model to start this conversation on (null/undefined = platform
     * default). Used only on a FRESH start — a continuation keeps the run
     * row's existing model (switching models starts a new conversation
     * upstream, same as agents).
     */
    modelId?: string | null;
    /**
     * The tier this turn runs on (moe-next/models.ts resolveTier). A fresh start stores it; a continuation stores it
     * when it differs (an admin or the bench sent another one), so the chat's later turns and file jobs follow it.
     */
    tier?: Tier;
    /**
     * This turn's round id (the id on every frame it sends), written on the row as its owner. The cancel route, the
     * cancel poll and finalizeRun act on the row only while it holds their own round id.
     */
    roundId: string;
  }
): Promise<StartRunResult> {
  return withRLS(db, ctx, async (tx) => {
    if (input.sessionId) {
      // Look up the existing run WITHIN the user's RLS view, and only the caller's own (chats are private, K2). If
      // the caller supplied a sessionId that belongs to a different workspace, to someone else's workspace, or to a
      // colleague's chat in this one, it is not found here and we fall through to fresh-start.
      const existing = await tx
        .select({
          id: moeRuns.id,
          workspaceId: moeRuns.workspaceId,
          agentId: moeRuns.agentId,
          modelId: moeRuns.modelId,
        })
        .from(moeRuns)
        .where(
          and(
            eq(moeRuns.id, input.sessionId),
            eq(moeRuns.workspaceId, input.workspaceId),
            eq(moeRuns.userId, ctx.userId)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        // A turn flips the run to running only when it is not running already (one statement, so two sends or two
        // Retry clicks at once start one run). A chat still answering takes no new turn. A row still 'running' with no
        // activity for as long as the stale-run reaper waits belongs to a turn that died (a live turn moves
        // last_message_at every research round): the next turn takes it over here rather than waiting for the reaper,
        // which runs every 10 min and only on live. The flip makes this turn the row's owner (round_id), so a dead
        // turn that comes back to life stops at its next cancel poll and never finalizes over this one.
        const flipped = await tx
          .update(moeRuns)
          .set({
            lastMessageAt: new Date(),
            status: "running",
            roundId: input.roundId,
            // The resume seam is a frame id of the turn that owns the row, and every turn numbers its frames from 1
            // (one replay stream per turn): the last turn's seam would make a reload of this one skip its first
            // frames. No round of this turn is persisted yet, so a cold resume starts from this turn's first frame.
            lastPersistedFrameId: null,
            ...(input.tier ? { tier: input.tier } : {}),
            deletedAt: null,
            templateLabelClearedAt: sql`COALESCE(${moeRuns.templateLabelClearedAt}, now())`,
          })
          .where(
            and(
              eq(moeRuns.id, input.sessionId),
              or(
                ne(moeRuns.status, "running"),
                lt(
                  moeRuns.lastMessageAt,
                  sql`now() - make_interval(mins => ${STALE_RUN_REAP_MINUTES})`
                )
              )
            )
          )
          .returning({ id: moeRuns.id });
        if (flipped.length === 0)
          return {
            runId: input.sessionId,
            busy: true,
            isContinuation: true,
            priorMessageCount: 0,
            agentId: existing[0].agentId ?? null,
            modelId: existing[0].modelId ?? null,
          };

        const [{ count }] = (await tx.execute(
          sql`SELECT count(*)::int AS count FROM moe_messages WHERE run_id = ${input.sessionId} AND hidden_at IS NULL`
        )) as unknown as Array<{ count: number }>;

        return {
          runId: input.sessionId,
          isContinuation: true,
          priorMessageCount: count,
          // Continuation keeps the conversation's own agent (fixed at start).
          agentId: existing[0].agentId ?? null,
          // Continuation keeps the conversation's own model (fixed at start) —
          // the per-chat lock. The request's modelId is ignored here.
          modelId: existing[0].modelId ?? null,
        };
      }
    }

    // Fresh insert. The caller's active_org_id is the WITH CHECK
    // gate on workspace-access — the authz check upstream has
    // already verified membership, so this will succeed.
    const [row] = await tx
      .insert(moeRuns)
      .values({
        workspaceId: input.workspaceId,
        userId: ctx.userId,
        title: input.title,
        agentId: input.agentId ?? null,
        modelId: input.modelId ?? null,
        roundId: input.roundId,
        ...(input.tier ? { tier: input.tier } : {}),
      })
      .returning({ id: moeRuns.id });
    return {
      runId: row.id,
      isContinuation: false,
      priorMessageCount: 0,
      agentId: input.agentId ?? null,
      modelId: input.modelId ?? null,
    };
  });
}

/**
 * The turn a row is written for (moe_runs.round_id), when a turn writes it while it runs: an edit_file call, a filing of
 * edit_simpledoc or put_in_report. Once another turn owns the run row (the analyst pressed Stop and sent again), a
 * new row would sort under the next turn's question. Then the row is dropped (`lost: "drop"`: nothing changed yet), or
 * stored hidden (`lost: "hide"`: the document already changed, so its Undo record is kept; a hidden filing keeps its
 * Undo, as one a roll back took out does, and the simpledoc's own edit mark and Versions show it).
 */
export type TurnOwner = { roundId: string; lost: "drop" | "hide" };

/**
 * Append a message to the run. `sequenceNum` is computed server-side
 * (MAX(seq)+1) so the caller doesn't have to track it. The insert +
 * the `last_message_at` bump run inside one transaction so the
 * sessions-list ordering can't drift from "actual last message".
 */
export async function appendMessage(
  db: Database,
  ctx: RunPersistContext,
  input: AppendInput
): Promise<{ id: string; sequenceNum: number }> {
  const row = await appendRow(db, ctx, input);
  return row!;
}

/**
 * appendMessage for a row a running turn writes (`owner`, see TurnOwner): null when it was dropped, `hidden` when it
 * was stored out of the chat. Without `owner` it is appendMessage.
 */
export async function appendTurnMessage(
  db: Database,
  ctx: RunPersistContext,
  input: AppendInput & { owner?: TurnOwner }
): Promise<{ id: string; sequenceNum: number; hidden: boolean } | null> {
  return appendRow(db, ctx, input);
}

type AppendInput = {
  runId: string;
  role: MoeMessageRole;
  segments: StoredMessageSegment[];
  toolCalls?: ToolCallRecord[];
  /**
   * Cold-resume seam (Inc 8.7-web-2 / PR3) — when set (the orchestrator
   * passes `sse.lastEventId()` on ASSISTANT round appends), snapshot it
   * into `moe_runs.last_persisted_frame_id` in the SAME tx as this round's
   * message insert, so the persisted boundary and the resume cursor can
   * never drift. Omitted for user appends (the seam tracks completed
   * assistant rounds only). See migration 0069.
   */
  lastPersistedFrameId?: number;
  /**
   * Issue #3 — this HTTP round's identity, tagged onto every SSE frame the
   * round emits (see orchestrator.ts's `send` wrapper). Same "omitted for
   * user appends" rule as `lastPersistedFrameId` above — a user message is
   * never a cold-resume continuation target (`deriveColdResumeSeed`
   * already returns null for a non-assistant tail), so it has no round to
   * carry an identity for.
   */
  roundId?: string;
};

async function appendRow(
  db: Database,
  ctx: RunPersistContext,
  input: AppendInput & { owner?: TurnOwner }
): Promise<{ id: string; sequenceNum: number; hidden: boolean } | null> {
  return withRLS(db, ctx, async (tx) => {
    // Whether the run row is still the writing turn's. FOR UPDATE, as upsertAssistantTurnMessage: the next turn's flip
    // waits for this transaction, so its question can never be stored between this check and this insert.
    let mine = true;
    if (input.owner) {
      const [run] = await tx
        .select({ roundId: moeRuns.roundId })
        .from(moeRuns)
        .where(eq(moeRuns.id, input.runId))
        .for("update");
      // A row from before migration 0127 (no round id) belongs to whoever writes it.
      mine = !run || run.roundId == null || run.roundId === input.owner.roundId;
      if (!mine && input.owner.lost === "drop") return null;
    }

    // COALESCE handles the first-message case without a separate
    // branch.
    const [{ next_seq }] = (await tx.execute(
      sql`SELECT COALESCE(MAX(sequence_num), 0) + 1 AS next_seq
          FROM moe_messages WHERE run_id = ${input.runId}`
    )) as unknown as Array<{ next_seq: number }>;

    // Sprint 1B (B) — segment-level idempotency.
    const segments = dedupeAdjacentTextSegments(input.segments);

    // Sanitize before the jsonb write. Scraped web content (persisted into
    // `tool_calls`) can carry null bytes or unpaired UTF-16 surrogates, which
    // Postgres rejects with `invalid input syntax for type json` — that
    // crashed the whole run. Strip them at the write boundary so a messy
    // source can never fail the insert. See lib/sanitize-jsonb.ts.
    const [row] = await tx
      .insert(moeMessages)
      .values({
        runId: input.runId,
        role: input.role,
        segments: sanitizeForJsonb(segments),
        toolCalls: sanitizeForJsonb(input.toolCalls ?? []),
        sequenceNum: next_seq,
        roundId: input.roundId,
        ...(mine ? {} : { hiddenAt: new Date() }),
      })
      .returning({ id: moeMessages.id });
    // A row stored hidden is not the chat's activity: the next turn's run row is left as it is.
    if (!mine) return { id: row.id, sequenceNum: next_seq, hidden: true };

    await tx
      .update(moeRuns)
      .set({
        lastMessageAt: new Date(),
        ...(input.lastPersistedFrameId !== undefined
          ? { lastPersistedFrameId: input.lastPersistedFrameId }
          : {}),
      })
      .where(eq(moeRuns.id, input.runId));

    return { id: row.id, sequenceNum: next_seq, hidden: false };
  });
}

/**
 * MOE_SINGLE_ASSISTANT_ROW — persist a multi-round assistant turn as ONE row.
 *
 * First round (`existing` null) inserts a fresh assistant row (same grain +
 * sequence allocation as `appendMessage`). Later rounds (`existing` set)
 * UPDATE that row in place with the turn's accumulated segments + tool calls,
 * so a research turn renders as a single coherent chat bubble instead of one
 * (often-empty) bubble per round. Either way the cold-resume seam is bumped:
 * `moe_runs.last_persisted_frame_id` advances every round, on the same row, so
 * the resume cursor cadence is unchanged. Returns the row's stable id + seq.
 */
export async function upsertAssistantTurnMessage(
  db: Database,
  ctx: RunPersistContext,
  input: {
    runId: string;
    /** The turn's row once it exists; null on the first persisted round. */
    existing: { id: string; sequenceNum: number } | null;
    /**
     * The FULL accumulated segments for the turn so far (not a per-round delta). A `file_offer` segment rides here
     * when Moe's `make_file` tool made an offer during the turn.
     */
    segments: StoredMessageSegment[];
    toolCalls?: ToolCallRecord[];
    lastPersistedFrameId?: number;
    /**
     * Issue #3 — this HTTP round's identity (minted once per orchestrator
     * invocation, tagged onto every SSE frame it emits). Written onto the
     * row so a later cold-resume can compare its stream's frames against
     * the hydrated tail by explicit id instead of a positional guess.
     * Every `persistAssistantRound` call within ONE orchestrator invocation
     * shares the same closure-captured value, so re-asserting it on an
     * update is a same-value no-op, not drift.
     *
     * Also the turn's claim on the chat (moe_runs.round_id): once another turn owns the run row (the analyst stopped
     * this one and sent again), this turn inserts no new row, which would sort under the next turn's question and put
     * this turn's answer and done line there after a reload, and moves neither the run's activity nor its resume
     * cursor. A row it saved earlier is still updated in place, where it already sits.
     */
    roundId?: string;
  }
): Promise<{ id: string; sequenceNum: number } | null> {
  return withRLS(db, ctx, async (tx) => {
    // Sprint 1B (B) — segment-level idempotency.
    const segments = sanitizeForJsonb(dedupeAdjacentTextSegments(input.segments));
    const toolCalls = sanitizeForJsonb(input.toolCalls ?? []);

    // Whether the run row is still this turn's. FOR UPDATE: the next turn's flip waits for this transaction, so its
    // question can never be stored between this check and this turn's insert.
    let mine = true;
    if (input.roundId) {
      const [run] = await tx
        .select({ roundId: moeRuns.roundId })
        .from(moeRuns)
        .where(eq(moeRuns.id, input.runId))
        .for("update");
      // A row from before migration 0127 (no round id) belongs to whoever writes it.
      mine = !run || run.roundId == null || run.roundId === input.roundId;
    }

    let result: { id: string; sequenceNum: number };
    if (!input.existing && !mine) return null;
    if (input.existing) {
      await tx
        .update(moeMessages)
        .set({ segments, toolCalls, roundId: input.roundId })
        .where(eq(moeMessages.id, input.existing.id));
      result = input.existing;
    } else {
      const [{ next_seq }] = (await tx.execute(
        sql`SELECT COALESCE(MAX(sequence_num), 0) + 1 AS next_seq
            FROM moe_messages WHERE run_id = ${input.runId}`
      )) as unknown as Array<{ next_seq: number }>;
      const [row] = await tx
        .insert(moeMessages)
        .values({
          runId: input.runId,
          role: "assistant",
          segments,
          toolCalls,
          sequenceNum: next_seq,
          roundId: input.roundId,
        })
        .returning({ id: moeMessages.id });
      result = { id: row.id, sequenceNum: next_seq };
    }
    if (!mine) return result;

    await tx
      .update(moeRuns)
      .set({
        lastMessageAt: new Date(),
        ...(input.lastPersistedFrameId !== undefined
          ? { lastPersistedFrameId: input.lastPersistedFrameId }
          : {}),
      })
      .where(eq(moeRuns.id, input.runId));

    return result;
  });
}

/**
 * Phase 1c.2 — pure: inject grounding labels into the matching cite
 * segments of one message's segment array, keyed by cite `toolUseId`.
 * Returns the (possibly new) array plus whether anything changed, so the
 * DB wrapper can skip a no-op write. Idempotent: re-applying the same
 * label leaves the segment (and `changed`) untouched. Text segments and
 * cites without a label entry pass through by reference. Exported for
 * unit tests (no DB needed).
 */
export function applyLabelsToSegments(
  segments: MessageSegment[],
  labelByTool: ReadonlyMap<string, MoeCitationLabel>
): { segments: MessageSegment[]; changed: boolean } {
  let changed = false;
  const next = segments.map((s) => {
    if (s.type === "cite" && labelByTool.has(s.toolUseId)) {
      const label = labelByTool.get(s.toolUseId)!;
      if (s.label !== label) {
        changed = true;
        return { ...s, label };
      }
    }
    return s;
  });
  return { segments: next, changed };
}

/**
 * Phase 1c.2 — patch the run's persisted cite segments with the grounding
 * labels produced by the post-answer (non-blocking) labeling pass, so the
 * badge survives reload. Called AFTER the per-round assistant rows are
 * written (labels don't exist at insert time); keyed by cite tool_use_id,
 * which is globally unique so a flat map resolves cites across every round
 * of the run. Read-modify-write of the `segments` jsonb; only rows that
 * actually change are updated. Best-effort + idempotent — re-running is a
 * no-op.
 */
export async function applyCitationLabels(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  labels: ReadonlyArray<{ toolUseId: string; label: MoeCitationLabel }>
): Promise<void> {
  if (labels.length === 0) return;
  const labelByTool = new Map(labels.map((l) => [l.toolUseId, l.label] as const));
  await withRLS(db, ctx, async (tx) => {
    const rows = await tx
      .select({ id: moeMessages.id, segments: moeMessages.segments })
      .from(moeMessages)
      .where(eq(moeMessages.runId, runId));
    for (const r of rows) {
      const current = (r.segments as MessageSegment[]) ?? [];
      const { segments: next, changed } = applyLabelsToSegments(current, labelByTool);
      if (changed) {
        await tx.update(moeMessages).set({ segments: next }).where(eq(moeMessages.id, r.id));
      }
    }
  });
}

/**
 * Retry: the run's last message when it is the analyst's question that got no answer (a failed turn), so the retry
 * re-runs it in place instead of storing a second copy. Null when the run ends on an answer or on a different
 * question.
 */
export async function unansweredQuestion(
  db: Database,
  ctx: RunPersistContext,
  input: { runId: string; prompt: string }
): Promise<{
  id: string;
  sequenceNum: number;
  quotes: { text: string; messageId?: string; place?: MoeQuotePlace; comment?: string }[];
  /** The failed attempt's saved done line after the question, if any: the retry replaces it with its own. */
  endedLineId?: string;
} | null> {
  return withRLS(db, ctx, async (tx) => {
    const tail = await tx
      .select({
        id: moeMessages.id,
        role: moeMessages.role,
        segments: moeMessages.segments,
        sequenceNum: moeMessages.sequenceNum,
      })
      .from(moeMessages)
      .where(and(eq(moeMessages.runId, input.runId), isNull(moeMessages.hiddenAt)))
      .orderBy(desc(moeMessages.sequenceNum))
      .limit(2);
    // A failed turn saves its done line (what it did and cost) as an answer with nothing else in it (the one billing
    // rule): the question before it is still the unanswered one.
    const onlyDoneLine = (m: (typeof tail)[number] | undefined) =>
      m?.role === "assistant" &&
      ((m.segments as { type?: unknown }[] | null) ?? []).every((x) => x?.type === "run_summary");
    const endedLine = onlyDoneLine(tail[0]) ? tail[0] : undefined;
    const last = endedLine ? tail[1] : tail[0];
    if (!last || last.role !== "user") return null;
    const segments = (last.segments as StoredMessageSegment[]) ?? [];
    const text = segments.map((s) => (s.type === "text" ? s.text : "")).join("");
    // The retry keeps the passages the question replied to: the web resends only the text.
    const quotes = segments
      .filter((s): s is MessageSegmentQuote => s.type === "quote")
      .map((q) => ({
        text: q.text,
        ...(q.messageId ? { messageId: q.messageId } : {}),
        ...(q.place ? { place: q.place } : {}),
        ...(q.comment ? { comment: q.comment } : {}),
      }));
    return text.trim() === input.prompt.trim()
      ? {
          id: last.id,
          sequenceNum: last.sequenceNum,
          quotes,
          ...(endedLine ? { endedLineId: endedLine.id } : {}),
        }
      : null;
  });
}

/** The charge on a done line that is nothing but a run summary; 0 when the message isn't one. */
export function endedLineCharge(segments: unknown): number {
  if (!Array.isArray(segments)) return 0;
  for (const segment of segments) {
    if (!segment || typeof segment !== "object") continue;
    if ((segment as { type?: unknown }).type !== "run_summary") continue;
    const price = (segment as { summary?: { priceUsd?: unknown } }).summary?.priceUsd;
    return typeof price === "number" && price > 0 ? price : 0;
  }
  return 0;
}

const endedLineWhere = (input: { runId: string; messageId: string }) =>
  and(
    eq(moeMessages.id, input.messageId),
    eq(moeMessages.runId, input.runId),
    eq(moeMessages.role, "assistant")
  );

/**
 * The charge on a failed attempt's done line, without removing the line. A retry reads this first and
 * only drops the line once its own done line is written, so a cut-off retry still shows the recorded charge.
 */
export async function chargeOfEndedLine(
  db: Database,
  ctx: RunPersistContext,
  input: { runId: string; messageId: string }
): Promise<number> {
  return withRLS(db, ctx, async (tx) => {
    const [row] = await tx
      .select({ segments: moeMessages.segments })
      .from(moeMessages)
      .where(endedLineWhere(input))
      .limit(1);
    return endedLineCharge(row?.segments);
  });
}

/**
 * A Retry takes the failed attempt's done line off the chat. The question stays one message, and the new
 * attempt is the one assistant message. Returns what that attempt was charged, so the new done line can
 * still show it (the charge stays in the ledger either way). Call only after the retry's own done line is
 * written: dropping first hides a recorded charge if the retry is cut off.
 */
export async function dropEndedLine(
  db: Database,
  ctx: RunPersistContext,
  input: { runId: string; messageId: string }
): Promise<number> {
  return withRLS(db, ctx, async (tx) => {
    const [row] = await tx
      .select({ segments: moeMessages.segments })
      .from(moeMessages)
      .where(endedLineWhere(input))
      .limit(1);
    const charge = endedLineCharge(row?.segments);
    await tx.delete(moeMessages).where(endedLineWhere(input));
    return charge;
  });
}

/**
 * The chat's messages in sequence order, as Moe reads them: a message a rewind took out (hidden_at) is skipped. A
 * user message may carry the passages it replied to (`quote` segments) before its text.
 */
export async function loadRunMessages(
  db: Database,
  ctx: RunPersistContext,
  runId: string
): Promise<
  Array<{
    id: string;
    role: MoeMessageRole;
    segments: (MessageSegment | MessageSegmentQuote)[];
    toolCalls: ToolCallRecord[];
    sequenceNum: number;
    createdAt: Date;
  }>
> {
  return withRLS(db, ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(moeMessages)
      .where(and(eq(moeMessages.runId, runId), isNull(moeMessages.hiddenAt)))
      .orderBy(asc(moeMessages.sequenceNum));
    return rows.map((r) => ({
      id: r.id,
      role: r.role as MoeMessageRole,
      segments: (r.segments as (MessageSegment | MessageSegmentQuote)[]) ?? [],
      // Sprint 29.C.2 — normalize tool_calls at the read boundary
      // so legacy `web_scrape` rows render as the unified
      // `web_search` shape without an in-place DB migration.
      // See packages/shared/src/moe-tools.ts:normalizeToolCallRecord.
      toolCalls: normalizeToolCallRecords(r.toolCalls) as ToolCallRecord[],
      sequenceNum: r.sequenceNum,
      createdAt: r.createdAt,
    }));
  });
}

/**
 * Moves a live run's `last_message_at` (each research round, B-2), so the stale-run reaper only frees a turn whose
 * process died. Only a row still 'running' for this turn (its round id) is touched.
 */
export async function touchRunActivity(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  roundId: string
): Promise<void> {
  await withRLS(db, ctx, (tx) =>
    tx
      .update(moeRuns)
      .set({ lastMessageAt: new Date() })
      .where(
        and(eq(moeRuns.id, runId), eq(moeRuns.status, "running"), eq(moeRuns.roundId, roundId))
      )
  );
}

/**
 * The run row's status and the turn that owns it, read for the producer's cancel poll (orchestrator.ts): with Redis
 * down the cancel key never arrives, but the cancel route's flip of the row to 'aborted' does (S5), and so does the
 * next turn's flip (another round id on the row). Null when the row is not visible.
 */
export async function readRunState(
  db: Database,
  ctx: RunPersistContext,
  runId: string
): Promise<{ status: string; roundId: string | null } | null> {
  return withRLS(db, ctx, async (tx) => {
    const [row] = await tx
      .select({ status: moeRuns.status, roundId: moeRuns.roundId })
      .from(moeRuns)
      .where(eq(moeRuns.id, runId))
      .limit(1);
    return row ? { status: row.status, roundId: row.roundId ?? null } : null;
  });
}

/**
 * Final UPDATE on the run row. Invoked once per run, either on a
 * clean `run:completed` or on an errored/aborted exit. `status` +
 * `ended_at` are set; token totals are incremented (ADDED to the
 * existing counts so a continuation's second turn doesn't overwrite
 * turn 1's totals).
 */
export async function finalizeRun(
  db: Database,
  ctx: RunPersistContext,
  input: {
    runId: string;
    /**
     * The finalizing turn's round id. The row's closing fields (status, ended_at, the reasons, the seam) are written
     * only while the row still belongs to this turn: after a Stop the next turn may already own the row, and the
     * stopped turn's late finalize must neither abort nor close it. The token totals always add.
     */
    roundId: string;
    status: MoeRunStatus;
    /**
     * Why the run stopped. `null` means "this finalize has nothing to
     * say" and LEAVES a reason already on the row — the cancel route
     * writes 'cancelled' the moment the analyst presses Stop, and the
     * producer's abort finalize must not erase it. Without that, a
     * user stop and a dropped connection are indistinguishable after a
     * reload and the chat blames the analyst for navigating away.
     */
    stopReason: string | null;
    errorMessage?: string | null;
    fallbackUsed: boolean;
    addInputTokens: number;
    addOutputTokens: number;
    addCacheCreationTokens: number;
    addCreditsBilled: number;
    /**
     * Sprint 1B (B) — atomic seam bump at finalize. When set (the orchestrator
     * always passes `sse.lastEventId()`; the old MOE_SEAM_ATOMIC flag is gone), advance
     * `last_persisted_frame_id` to the run's LAST emitted frame id — INCLUSIVE
     * of the terminal `run:completed` frame — in the SAME UPDATE as the status
     * flip. This closes the window where the per-round seam trails the run's
     * terminal frames, so a resume-after-complete replays zero content and the
     * DB transcript is the sole source of truth. Omitted → the seam
     * keeps its per-round value, byte-for-byte today's behavior. Only ever
     * ADVANCES the cursor (guarded by a GREATEST) — a stale/smaller id can
     * never rewind the seam and re-expose already-replayed frames.
     */
    lastPersistedFrameId?: number;
  }
): Promise<void> {
  // A Stop (the cancel route flips the row to 'aborted') or the reaper may have closed the row while the turn ran on,
  // say with Redis down (S5): a late 'completed' never reopens or relabels it, so the chat and History keep saying it
  // was stopped. An errored or aborted close writes as before. Either way only while the row is still this turn's
  // (round_id): once the next turn owns it, a late finalize of this one leaves it alone. The totals below still add.
  const mine = sql`${moeRuns.roundId} IS NOT DISTINCT FROM ${input.roundId}::uuid`;
  const ifMine = (value: SQL, column: AnyColumn): SQL =>
    sql`CASE WHEN ${mine} THEN ${value} ELSE ${column} END`;
  const running = sql`${moeRuns.status} = 'running' AND ${mine}`;
  const closing =
    input.status === "completed"
      ? {
          status: sql`CASE WHEN ${running} THEN 'completed' ELSE ${moeRuns.status} END`,
          endedAt: sql`CASE WHEN ${running} THEN now() ELSE ${moeRuns.endedAt} END`,
          stopReason: sql`CASE WHEN ${running} THEN COALESCE(${input.stopReason}::text, ${moeRuns.stopReason}) ELSE ${moeRuns.stopReason} END`,
          errorMessage: sql`CASE WHEN ${running} THEN NULL ELSE ${moeRuns.errorMessage} END`,
        }
      : {
          status: ifMine(sql`${input.status}::text`, moeRuns.status),
          endedAt: ifMine(sql`now()`, moeRuns.endedAt),
          stopReason: ifMine(
            sql`COALESCE(${input.stopReason}::text, ${moeRuns.stopReason})`,
            moeRuns.stopReason
          ),
          errorMessage: ifMine(sql`${input.errorMessage ?? null}::text`, moeRuns.errorMessage),
        };
  await withRLS(db, ctx, async (tx) => {
    await tx
      .update(moeRuns)
      .set({
        ...closing,
        lastMessageAt: new Date(),
        fallbackUsed: ifMine(sql`${input.fallbackUsed}::boolean`, moeRuns.fallbackUsed),
        ...(input.lastPersistedFrameId !== undefined
          ? {
              lastPersistedFrameId: ifMine(
                sql`GREATEST(COALESCE(${moeRuns.lastPersistedFrameId}, 0), ${input.lastPersistedFrameId})`,
                moeRuns.lastPersistedFrameId
              ),
            }
          : {}),
        // `sql` increments keep the numbers additive across turns —
        // rehydrated runs accumulate totals rather than overwrite.
        totalInputTokens: sql`${moeRuns.totalInputTokens} + ${input.addInputTokens}`,
        totalOutputTokens: sql`${moeRuns.totalOutputTokens} + ${input.addOutputTokens}`,
        totalCacheCreationTokens: sql`${moeRuns.totalCacheCreationTokens} + ${input.addCacheCreationTokens}`,
        totalCreditsBilled: sql`${moeRuns.totalCreditsBilled} + ${input.addCreditsBilled}`,
      })
      .where(eq(moeRuns.id, input.runId));
  });
}
