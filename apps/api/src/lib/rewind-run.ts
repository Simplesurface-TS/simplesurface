/**
 * Rewind a Moe chat to an answer, and undo that rewind (migration 0122).
 *
 * A rewind hides every message after the end of the chosen answer's turn: `hidden_at` and `hidden_by_rewind` are set,
 * nothing is deleted and no sequence number is reused, because every watermark in a chat is a sequence number
 * (consumedThroughSeq, materialThroughSeq, forked_at_sequence, the canvas's source message). New messages still take
 * MAX(seq)+1 over ALL rows, so they land above the hidden ones.
 *
 * What a rewind keeps, and why:
 *   - The chat's report state row (`moe_file_state`) is never hidden: it is the chat's link to its report, not a turn.
 *   - Report changes and files Moe already made stay as they are. The filings from rewound messages are returned with
 *     the chat (`rewindsOf`), so the chat can still offer their Undo in a small strip.
 *   - A file still being made from a rewound message keeps running and lands in Files.
 *
 * What a rewind closes: every open file offer the chat no longer shows is declined (and marked with the rewind's id,
 * so Undo rewind can reopen exactly those). A later "yes" or a Start then has nothing to start.
 *
 * Readers of the chat skip hidden rows (`visibleMessage` below): Moe's history and briefing, the chat view, the list's
 * count, the branch copy and the template clone. The admin and bench views read every row.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { Filing } from "@simplesurface/shared";
import { fileJobs, moeMessages } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { withRLS, type RlsContext } from "../db/with-rls.js";
import { FILE_STATE_TOOL, FILE_TOOL } from "../moe-next/update/material.js";

/** Rows the chat shows and Moe reads: not taken out by a rewind. */
export const visibleMessage: SQL = isNull(moeMessages.hiddenAt);

/** The chat's report state row (file-store.ts): never hidden by a rewind. */
const isStateRow: SQL = sql`coalesce(${moeMessages.toolCalls}->0->>'name', '') = ${FILE_STATE_TOOL}`;

type Tx = Database;

type RowShape = { segments: unknown; toolCalls: unknown };

/** The file offers and file jobs a message names: its `file_offer` / `file_job` segments and its make_file call. */
function fileRefsOf(row: RowShape): { offerIds: string[]; jobIds: string[] } {
  const offerIds: string[] = [];
  const jobIds: string[] = [];
  for (const s of Array.isArray(row.segments) ? row.segments : []) {
    const seg = s as { type?: unknown; offerId?: unknown; jobId?: unknown } | null;
    if (seg?.type === "file_offer" && typeof seg.offerId === "string") offerIds.push(seg.offerId);
    if (seg?.type === "file_job" && typeof seg.jobId === "string") jobIds.push(seg.jobId);
  }
  for (const c of Array.isArray(row.toolCalls) ? row.toolCalls : []) {
    const call = c as { name?: unknown; output?: unknown } | null;
    if (call?.name !== "make_file") continue;
    const o = call.output as { offerId?: unknown; offer?: { offerId?: unknown } | null } | null;
    const id =
      typeof o?.offerId === "string"
        ? o.offerId
        : typeof o?.offer?.offerId === "string"
          ? o.offer.offerId
          : null;
    if (id) offerIds.push(id);
  }
  return { offerIds, jobIds };
}

/**
 * The end of the turn a message belongs to: the last sequence number before the next question the analyst asked
 * after it, else the chat's last sequence number. The answer's "Added …" line and its file offer come after the answer
 * in the same turn, so a cut here keeps them. Null when the message is not a visible message of this chat.
 */
export async function endOfTurnSeq(
  tx: Tx,
  runId: string,
  messageId: string
): Promise<number | null> {
  const [msg] = await tx
    .select({ seq: moeMessages.sequenceNum })
    .from(moeMessages)
    .where(and(eq(moeMessages.id, messageId), eq(moeMessages.runId, runId), visibleMessage))
    .limit(1);
  if (!msg) return null;
  const [{ next_user, max_seq }] = (await tx.execute(
    sql`SELECT
          (SELECT MIN(sequence_num) FROM moe_messages
            WHERE run_id = ${runId} AND role = 'user' AND hidden_at IS NULL AND sequence_num > ${msg.seq})::int AS next_user,
          (SELECT COALESCE(MAX(sequence_num), 0) FROM moe_messages WHERE run_id = ${runId})::int AS max_seq`
  )) as unknown as Array<{ next_user: number | null; max_seq: number }>;
  return next_user != null ? next_user - 1 : max_seq;
}

/** The caller's own chat, locked for the rewind (a turn starting at the same moment waits, then sees the change). */
async function ownRun(tx: Tx, ctx: RlsContext, runId: string, workspaceId: string) {
  const [run] = (await tx.execute(
    sql`SELECT id, status FROM moe_runs
        WHERE id = ${runId} AND workspace_id = ${workspaceId} AND user_id = ${ctx.userId} AND deleted_at IS NULL
        FOR UPDATE`
  )) as unknown as Array<{ id: string; status: string }>;
  return run ?? null;
}

/** Open offers of the chat that no message it still shows names: what a rewind declines. */
async function offersNoLongerShown(tx: Tx, runId: string): Promise<string[]> {
  const open = await tx
    .select({ id: fileJobs.id })
    .from(fileJobs)
    .where(
      and(eq(fileJobs.threadId, runId), eq(fileJobs.kind, "offer"), eq(fileJobs.status, "open"))
    );
  if (!open.length) return [];
  const shown = await tx
    .select({ segments: moeMessages.segments, toolCalls: moeMessages.toolCalls })
    .from(moeMessages)
    .where(and(eq(moeMessages.runId, runId), visibleMessage));
  const named = new Set(shown.flatMap((r) => fileRefsOf(r).offerIds));
  return open.map((o) => o.id).filter((id) => !named.has(id));
}

/**
 * Merge a patch into the chat's report state row (file-store.ts), computed from its current output; a null patch
 * leaves it as it is.
 */
async function patchStateRow(
  tx: Tx,
  runId: string,
  patchOf: (output: Record<string, unknown>) => Record<string, unknown> | null
): Promise<void> {
  const [row] = (await tx.execute(
    sql`SELECT id, tool_calls->0->'output' AS output FROM moe_messages
        WHERE run_id = ${runId} AND tool_calls->0->>'name' = ${FILE_STATE_TOOL}
        ORDER BY sequence_num DESC LIMIT 1`
  )) as unknown as Array<{ id: string; output: Record<string, unknown> | null }>;
  if (!row) return;
  const patch = patchOf(row.output ?? {});
  if (!patch) return;
  await tx.execute(
    sql`UPDATE moe_messages
        SET tool_calls = jsonb_set(tool_calls, '{0,output}',
          coalesce(tool_calls->0->'output', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)
        WHERE id = ${row.id}`
  );
}

export type RewindFailure = "run_not_found" | "message_not_found" | "running" | "nothing_to_rewind";

export type RewindResult =
  | { ok: true; rewindId: string; hiddenCount: number; declinedOfferIds: string[] }
  | { ok: false; reason: RewindFailure };

/** Rewind the chat to the end of `afterMessageId`'s turn. Refused while a turn is running. One transaction. */
export async function rewindRun(
  db: Database,
  ctx: RlsContext,
  input: { runId: string; workspaceId: string; afterMessageId: string }
): Promise<RewindResult> {
  return withRLS(db, ctx, async (tx) => {
    const run = await ownRun(tx, ctx, input.runId, input.workspaceId);
    if (!run) return { ok: false, reason: "run_not_found" as const };
    if (run.status === "running") return { ok: false, reason: "running" as const };
    const cut = await endOfTurnSeq(tx, input.runId, input.afterMessageId);
    if (cut == null) return { ok: false, reason: "message_not_found" as const };

    const rewindId = randomUUID();
    const hidden = await tx
      .update(moeMessages)
      .set({ hiddenAt: new Date(), hiddenByRewind: rewindId })
      .where(
        and(
          eq(moeMessages.runId, input.runId),
          sql`${moeMessages.sequenceNum} > ${cut}`,
          visibleMessage,
          sql`NOT (${isStateRow})`
        )
      )
      .returning({ id: moeMessages.id });
    if (!hidden.length) return { ok: false, reason: "nothing_to_rewind" as const };

    // An offer the chat no longer shows can't be started by a "yes" or a Start: declined, and marked so Undo rewind
    // reopens it.
    const declinedOfferIds = await offersNoLongerShown(tx, input.runId);
    if (declinedOfferIds.length)
      await tx
        .update(fileJobs)
        .set({
          status: "declined",
          detail: sql`${fileJobs.detail} || ${JSON.stringify({ declinedByRewind: rewindId })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(and(inArray(fileJobs.id, declinedOfferIds), eq(fileJobs.status, "open")));

    // The next questions and ready replies the state row keeps for a message that is now hidden go with it, kept
    // aside under the roll back's id so Undo can put them back.
    const hiddenIds = new Set(hidden.map((h) => h.id));
    await patchStateRow(tx, input.runId, (out) => {
      const named = (v: unknown) =>
        !!v &&
        typeof v === "object" &&
        hiddenIds.has(String((v as { messageId?: unknown }).messageId));
      const aside: Record<string, unknown> = {};
      if (named(out.answerNext)) aside.answerNext = out.answerNext;
      if (named(out.answerReplies)) aside.answerReplies = out.answerReplies;
      if (!Object.keys(aside).length) return null;
      const keptAside = (out.rolledBack ?? {}) as Record<string, unknown>;
      return {
        ...Object.fromEntries(Object.keys(aside).map((k) => [k, null])),
        rolledBack: { ...keptAside, [rewindId]: aside },
      };
    });

    return { ok: true as const, rewindId, hiddenCount: hidden.length, declinedOfferIds };
  });
}

export type UndoRewindResult =
  | { ok: true; restoredCount: number; reopenedOfferIds: string[] }
  | { ok: false; reason: "run_not_found" | "rewind_not_found" | "running" | "moved_on" };

/**
 * Bring back the messages one rewind hid, and reopen the offers it declined. Refused once the chat has moved on (any
 * message after the hidden ones, other than the report state row): putting them back under newer messages would mix
 * two conversations.
 */
export async function undoRewind(
  db: Database,
  ctx: RlsContext,
  input: { runId: string; workspaceId: string; rewindId: string }
): Promise<UndoRewindResult> {
  return withRLS(db, ctx, async (tx) => {
    const run = await ownRun(tx, ctx, input.runId, input.workspaceId);
    if (!run) return { ok: false, reason: "run_not_found" as const };
    if (run.status === "running") return { ok: false, reason: "running" as const };
    const [{ max_hidden }] = (await tx.execute(
      sql`SELECT MAX(sequence_num)::int AS max_hidden FROM moe_messages
          WHERE run_id = ${input.runId} AND hidden_by_rewind = ${input.rewindId} AND hidden_at IS NOT NULL`
    )) as unknown as Array<{ max_hidden: number | null }>;
    if (max_hidden == null) return { ok: false, reason: "rewind_not_found" as const };
    // Only the newest rewind comes back: an older one's messages sit after the newer one's cut.
    const [{ newest }] = (await tx.execute(
      sql`SELECT hidden_by_rewind::text AS newest FROM moe_messages
          WHERE run_id = ${input.runId} AND hidden_at IS NOT NULL
          ORDER BY hidden_at DESC LIMIT 1`
    )) as unknown as Array<{ newest: string | null }>;
    if (newest !== input.rewindId) return { ok: false, reason: "moved_on" as const };
    const [later] = await tx
      .select({ id: moeMessages.id })
      .from(moeMessages)
      .where(
        and(
          eq(moeMessages.runId, input.runId),
          visibleMessage,
          sql`${moeMessages.sequenceNum} > ${max_hidden}`,
          sql`NOT (${isStateRow})`
        )
      )
      .limit(1);
    if (later) return { ok: false, reason: "moved_on" as const };

    const restored = await tx
      .update(moeMessages)
      .set({ hiddenAt: null, hiddenByRewind: null })
      .where(
        and(eq(moeMessages.runId, input.runId), eq(moeMessages.hiddenByRewind, input.rewindId))
      )
      .returning({ id: moeMessages.id });
    // The next questions and ready replies the roll back cleared come back (unless newer ones were shown since).
    await patchStateRow(tx, input.runId, (out) => {
      const keptAside = (out.rolledBack ?? {}) as Record<string, Record<string, unknown>>;
      const aside = keptAside[input.rewindId];
      if (!aside) return null;
      const { [input.rewindId]: _restored, ...rest } = keptAside;
      return {
        ...(aside.answerNext && !out.answerNext ? { answerNext: aside.answerNext } : {}),
        ...(aside.answerReplies && !out.answerReplies
          ? { answerReplies: aside.answerReplies }
          : {}),
        rolledBack: rest,
      };
    });
    const reopened = await tx
      .update(fileJobs)
      .set({
        status: "open",
        detail: sql`${fileJobs.detail} - 'declinedByRewind'`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(fileJobs.threadId, input.runId),
          eq(fileJobs.kind, "offer"),
          eq(fileJobs.status, "declined"),
          sql`${fileJobs.detail}->>'declinedByRewind' = ${input.rewindId}`
        )
      )
      .returning({ id: fileJobs.id });
    return {
      ok: true as const,
      restoredCount: restored.length,
      reopenedOfferIds: reopened.map((r) => r.id),
    };
  });
}

/** One rewind as the chat shows it: where it sits, what it took out, what it kept. */
export type RewindSummary = {
  rewindId: string;
  /** The last sequence number kept: the strip sits after the messages up to here. */
  afterSeq: number;
  /** Questions and answers the rewind took out of the chat. */
  messageCount: number;
  /** Filings from the rewound messages whose report changes are still in the report: the strip offers their Undo. */
  keptFilings: Filing[];
  /** Files from the rewound messages still being made: they will arrive in Files. */
  filesInProgress: { jobId: string; format: string }[];
  /** Undo rewind is offered: the newest rewind, and nothing has been said since. */
  canUndo: boolean;
};

const hasText = (segments: unknown): boolean =>
  Array.isArray(segments) &&
  segments.some(
    (s) =>
      (s as { type?: unknown })?.type === "text" &&
      typeof (s as { text?: unknown }).text === "string" &&
      (s as { text: string }).text.trim().length > 0
  );

/** The chat's rewinds, oldest first (an empty list for a chat never rewound). */
export async function rewindsOf(tx: Tx, runId: string): Promise<RewindSummary[]> {
  const hidden = await tx
    .select({
      rewindId: moeMessages.hiddenByRewind,
      role: moeMessages.role,
      segments: moeMessages.segments,
      toolCalls: moeMessages.toolCalls,
      sequenceNum: moeMessages.sequenceNum,
      hiddenAt: moeMessages.hiddenAt,
    })
    .from(moeMessages)
    .where(
      and(
        eq(moeMessages.runId, runId),
        isNotNull(moeMessages.hiddenAt),
        isNotNull(moeMessages.hiddenByRewind)
      )
    )
    .orderBy(asc(moeMessages.sequenceNum));
  if (!hidden.length) return [];

  const groups = new Map<string, typeof hidden>();
  for (const row of hidden) {
    const list = groups.get(row.rewindId!) ?? [];
    list.push(row);
    groups.set(row.rewindId!, list);
  }

  const refs = hidden.map((r) => fileRefsOf(r));
  const offerIds = [...new Set(refs.flatMap((r) => r.offerIds))];
  const jobIds = [...new Set(refs.flatMap((r) => r.jobIds))];
  const running =
    offerIds.length || jobIds.length
      ? await tx
          .select({ id: fileJobs.id, offerId: fileJobs.offerId, format: fileJobs.format })
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.threadId, runId),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "running"),
              sql`(${jobIds.length ? inArray(fileJobs.id, jobIds) : sql`false`} OR ${
                offerIds.length ? inArray(fileJobs.offerId, offerIds) : sql`false`
              })`
            )
          )
      : [];

  const [{ last_said }] = (await tx.execute(
    sql`SELECT MAX(sequence_num)::int AS last_said FROM moe_messages
        WHERE run_id = ${runId} AND hidden_at IS NULL
          AND coalesce(tool_calls->0->>'name', '') <> ${FILE_STATE_TOOL}`
  )) as unknown as Array<{ last_said: number | null }>;

  const out: RewindSummary[] = [];
  for (const [rewindId, rows] of groups) {
    const groupRefs = rows.map((r) => fileRefsOf(r));
    const groupOffers = new Set(groupRefs.flatMap((r) => r.offerIds));
    const groupJobs = new Set(groupRefs.flatMap((r) => r.jobIds));
    out.push({
      rewindId,
      afterSeq: rows[0]!.sequenceNum - 1,
      messageCount: rows.filter((r) => r.role === "user" || hasText(r.segments)).length,
      keptFilings: rows.flatMap((r) => {
        const call = (Array.isArray(r.toolCalls) ? r.toolCalls : []).find(
          (c) => (c as { name?: unknown })?.name === FILE_TOOL
        ) as { output?: Filing } | undefined;
        const f = call?.output;
        // Only this chat's own report changes: one copied in from the chat it was branched from is that chat's to
        // undo, never this one's.
        return f &&
          typeof f.id === "string" &&
          f.threadId === runId &&
          !f.undone &&
          f.documentId &&
          f.entries?.length
          ? [f]
          : [];
      }),
      filesInProgress: running
        .filter((j) => groupJobs.has(j.id) || (j.offerId != null && groupOffers.has(j.offerId)))
        .map((j) => ({ jobId: j.id, format: j.format })),
      canUndo: false,
    });
  }
  out.sort((a, b) => a.afterSeq - b.afterSeq);
  // The newest rewind (the latest hidden_at) is the one Undo can bring back, while nothing has been said since.
  const newestId = hidden.reduce((best, r) =>
    r.hiddenAt!.getTime() > best.hiddenAt!.getTime() ? r : best
  ).rewindId!;
  const newestMax = groups.get(newestId)!.at(-1)!.sequenceNum;
  const newest = out.find((r) => r.rewindId === newestId)!;
  newest.canUndo = last_said == null || last_said < newestMax;
  return out;
}
