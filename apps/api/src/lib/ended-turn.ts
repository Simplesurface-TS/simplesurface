/**
 * The done line of a turn that ended without its own finalize (money M1, D4): a chat turn cut off by a crash, closed
 * by the stale-run reaper. Before this the reaper only set the row to 'errored'; the turn's metered events were
 * charged about an hour later by the settlement reconciler, with no line anywhere.
 *
 * Now the reaper charges first and then writes the line, the same order as a turn that stopped or failed
 * (routes/moe/charge-then-say.ts): the turn's metered events are settled at cost plus the margin (settleTurnUsage, the
 * one billing rule), and its done line is saved on the turn's answer row, so a reload shows "Couldn't complete" above
 * "Worked 3m · 4¢". The reconciler stays as the backstop; the settlement's FOR UPDATE claim keeps it exactly once.
 *
 * Always called with the BYPASSRLS handle (the cron has no request scope). Each event carries the account that pays
 * for it (the workspace's for a member on the pay switch, K6), so no payer is resolved here.
 */
import { and, desc, eq, gt, isNull, like, or } from "drizzle-orm";
import type { MoeRunSummary } from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { meteredUsageEvents, moeMessages, moeRuns } from "../db/schema.js";
import type { StoredMessageSegment } from "../routes/moe/persistence.js";
import {
  chargeStatus,
  donePriceUsd,
  getBillingPolicy,
  settleTurnUsage,
  turnUsageTotals,
} from "./credits/metered-usage.js";

/** The done line's summary of a turn that ended before an answer: what it did, and what it cost. */
export function endedTurnSummary(o: {
  elapsedMs: number;
  searches?: number;
  reads?: number;
  sources?: number;
  priceUsd: number;
  charged: boolean;
  steps?: MoeRunSummary["steps"];
  stopped?: boolean;
}): MoeRunSummary {
  return {
    elapsedMs: Math.max(0, Math.round(o.elapsedMs)),
    searches: o.searches ?? 0,
    reads: o.reads ?? 0,
    sources: o.sources ?? 0,
    claims: 0,
    priceUsd: o.priceUsd,
    charged: o.charged,
    steps: o.steps ?? [],
    // Per-turn stop marker: a later turn clears the run's stop_reason, so older empty done-lines must carry "stopped"
    // themselves or a reload paints them as "Couldn't complete".
    ...(o.stopped ? { stopped: true as const } : {}),
  };
}

interface EndedTurn {
  priceUsd: number;
  charged: boolean;
  /** The debit's id when this call charged something; null when nothing was due (or it was settled before). */
  ledgerId: string | null;
}

/**
 * Charges a stranded turn and writes its done line. `previousEndedAt` is the run's ended_at before the reaper's flip
 * (the end of the turn before this one): the turn's events are the ones its question's keys name
 * (routes/moe/metered-usage-key.ts: `<run>:turn-<seq>:…`, or `<run>:turn-<seq>-<attempt>:…` on a retry) recorded
 * after it, so an earlier attempt of the same question is never counted twice. Null when the turn metered nothing:
 * there is nothing to charge or say beyond the failure the chat already shows.
 */
export async function endStrandedTurn(
  db: Database,
  args: { runId: string; previousEndedAt: Date | null }
): Promise<EndedTurn | null> {
  const [run] = await db
    .select({
      userId: moeRuns.userId,
      roundId: moeRuns.roundId,
      lastMessageAt: moeRuns.lastMessageAt,
    })
    .from(moeRuns)
    .where(eq(moeRuns.id, args.runId))
    .limit(1);
  if (!run) return null;

  const [question] = await db
    .select({ seq: moeMessages.sequenceNum, createdAt: moeMessages.createdAt })
    .from(moeMessages)
    // A row hidden by a roll back is not the chat's question.
    .where(
      and(
        eq(moeMessages.runId, args.runId),
        eq(moeMessages.role, "user"),
        isNull(moeMessages.hiddenAt)
      )
    )
    .orderBy(desc(moeMessages.sequenceNum))
    .limit(1);
  if (!question) return null;

  const turn = `${args.runId}:turn-${question.seq}`;
  const events = await db
    .select({
      idempotencyKey: meteredUsageEvents.idempotencyKey,
      accountId: meteredUsageEvents.accountId,
    })
    .from(meteredUsageEvents)
    .where(
      and(
        eq(meteredUsageEvents.moeRunId, args.runId),
        or(
          like(meteredUsageEvents.idempotencyKey, `${turn}:%`),
          like(meteredUsageEvents.idempotencyKey, `${turn}-%`)
        ),
        ...(args.previousEndedAt ? [gt(meteredUsageEvents.createdAt, args.previousEndedAt)] : [])
      )
    );
  if (!events.length) return null;
  const keys = events.map((e) => e.idempotencyKey);

  const policy = await getBillingPolicy(db);
  const { charged } = await chargeStatus(db, {
    userId: run.userId,
    accountId: events.find((e) => e.accountId)?.accountId ?? null,
    policy,
  });

  // Charge first (the one billing rule): what the turn metered, at cost plus the margin; a call cut off mid-flight
  // cost nothing and is closed as not billable.
  const settled = await settleTurnUsage(db, {
    moeRunId: args.runId,
    userId: run.userId,
    idempotencyKeys: keys,
    unmetered: !charged,
    description: "Moe metered usage (run interrupted)",
  });

  // Then the line, at what the ledger now holds for the turn.
  const spent = await turnUsageTotals(db, { moeRunId: args.runId, idempotencyKeys: keys });
  const priceUsd = donePriceUsd(spent, { charged, policy });
  const started = Math.max(
    question.createdAt.getTime(),
    args.previousEndedAt ? args.previousEndedAt.getTime() : 0
  );
  const summary = endedTurnSummary({
    elapsedMs: run.lastMessageAt.getTime() - started,
    priceUsd,
    charged,
  });
  await saveEndedLine(db, { runId: args.runId, roundId: run.roundId, summary });
  return {
    priceUsd,
    charged,
    ledgerId: settled?.alreadySettled ? null : (settled?.ledgerId ?? null),
  };
}

/**
 * Saves the done line on the turn's own answer row (the row its round wrote, which may hold a part of the answer), or
 * as a new row after the question when the turn saved nothing. A summary already there is replaced, never doubled.
 */
async function saveEndedLine(
  db: Database,
  o: { runId: string; roundId: string | null; summary: MoeRunSummary }
): Promise<void> {
  const line: StoredMessageSegment = { type: "run_summary", summary: o.summary };
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const [row] = o.roundId
      ? await tx
          .select({ id: moeMessages.id, segments: moeMessages.segments })
          .from(moeMessages)
          .where(
            and(
              eq(moeMessages.runId, o.runId),
              eq(moeMessages.roundId, o.roundId),
              eq(moeMessages.role, "assistant"),
              isNull(moeMessages.hiddenAt)
            )
          )
          .orderBy(desc(moeMessages.sequenceNum))
          .limit(1)
      : [];
    if (row) {
      const kept = ((row.segments as StoredMessageSegment[] | null) ?? []).filter(
        (s) => s.type !== "run_summary"
      );
      await tx
        .update(moeMessages)
        .set({ segments: [...kept, line] })
        .where(eq(moeMessages.id, row.id));
      return;
    }
    // FOR UPDATE on the run: two writers can never take the same sequence number. The number counts every row,
    // hidden ones too (a new message lands above them, as persistence.ts allocates).
    await tx.select({ id: moeRuns.id }).from(moeRuns).where(eq(moeRuns.id, o.runId)).for("update");
    const [last] = await tx
      .select({ seq: moeMessages.sequenceNum })
      .from(moeMessages)
      .where(eq(moeMessages.runId, o.runId))
      .orderBy(desc(moeMessages.sequenceNum))
      .limit(1);
    await tx.insert(moeMessages).values({
      runId: o.runId,
      role: "assistant",
      segments: [line],
      toolCalls: [],
      sequenceNum: (last?.seq ?? 0) + 1,
      roundId: o.roundId,
    });
  });
}
