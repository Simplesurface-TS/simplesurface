/**
 * Stale-run reaper (run-lifecycle hardening, PR-2).
 *
 * A `moe_runs` row is flipped to 'running' at the start of every turn and
 * flipped to a terminal status (completed / errored / aborted) by the
 * finalize path at the end. Between them the orchestrator loop streams the
 * answer. If the process crashes mid-loop — or any code path returns after
 * the status flip without reaching finalize — the row is stranded
 * 'running' forever: no stream is left to finalize it, and the sessions
 * list shows a run that never ends.
 *
 * PR-2 closes the known DETERMINISTIC leaks in-line (the model/multimodal
 * validation now runs before the status flip; a persist failure finalizes
 * the row). This reaper is the BACKSTOP for the non-deterministic ones — a
 * container OOM/redeploy between the flip and finalize. It flips any run
 * still 'running' whose last activity is older than the cutoff to
 * 'errored', so the row terminates and the UI can show it as interrupted.
 *
 * Cutoff: 15 minutes since `last_message_at`. A live turn moves that column
 * when it starts, at every research round (orchestrator.ts touchRun, B-2)
 * and when its answer is saved, so a healthy turn is never silent that long;
 * and every turn ends by `turnDeadlineMs` below, which forces its own
 * finalize. A reaped row is therefore one whose process died. Kept short on
 * purpose: a chat takes no new question while its row is 'running' (A-1),
 * so a dead row locks the chat until it is reaped.
 *
 * Money M1 (D4): a reaped turn is then charged what it metered (charge first) and given its done line, so a reload
 * shows the failure above "Worked 3m · 4¢" instead of a charge an hour later with no line (lib/ended-turn.ts).
 *
 * Always call with `adminDb` (BYPASSRLS): the cron acts system-wide with
 * no per-request workspace/org scope to bind RLS to. The guarded
 * `WHERE status = 'running'` mirrors the cancel route's read-then-flip
 * idiom, so a run that finalizes concurrently is never clobbered.
 */

import { and, eq, lt, sql } from "drizzle-orm";
import { moeRuns } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { budgetFor, type Tier } from "../moe-next/models.js";
import { endStrandedTurn } from "./ended-turn.js";

/** Minutes of inactivity before a 'running' row is considered orphaned. */
export const STALE_RUN_REAP_MINUTES = 15;

/** Minutes a turn may run past its research budgets (writing, the claim check, the voice) before its deadline. */
export const TURN_DEADLINE_MARGIN_MINUTES = 5;

/**
 * The whole-turn deadline (B-2, A3-S8), derived from the tier's budgets as the bench has them: the deep research
 * budget twice over (a $$ turn whose OpenAI call fails runs again on the $ models) and a margin. Today's defaults: 21
 * minutes on casual, 29 on serious (the answer check's correction round, and its minute or two, went on 12 Nov).
 */
export function turnDeadlineMs(tier: Tier): number {
  const research = budgetFor(tier, "deep").minutes;
  return (research * 2 + TURN_DEADLINE_MARGIN_MINUTES) * 60_000;
}

export interface ReapStaleRunsResult {
  dryRun: boolean;
  olderThanMinutes: number;
  /** moe_runs rows that were (or would be) reaped. */
  reaped: number;
  /** Scoping plans wedged 'executing' recovered to a resumable checkpoint (C11). */
  reapedPlans: number;
  /** Reaped turns charged what they metered and given their done line (money M1); absent on a dry run. */
  endedLines?: number;
}

/** The reaped row's error message (the chat words the stop reason, never this). */
const REAPED_MESSAGE = "Run interrupted — the server restarted before it finished.";

export async function reapStaleRuns(
  db: Database,
  opts: {
    dryRun?: boolean;
    olderThanMinutes?: number;
    log?: { error: (obj: unknown, msg?: string) => void };
  } = {}
): Promise<ReapStaleRunsResult> {
  const dryRun = opts.dryRun ?? false;
  const olderThanMinutes = opts.olderThanMinutes ?? STALE_RUN_REAP_MINUTES;

  // Cutoff computed in SQL (NOW() - make_interval) to avoid clock drift
  // between the API container and the DB. The partial index on
  // (workspace_id, last_message_at) / (user_id, last_message_at) keeps the
  // scan cheap; 'running' rows are a tiny, transient slice.
  const cutoff = sql`NOW() - make_interval(mins => ${olderThanMinutes})`;
  const orphaned = and(eq(moeRuns.status, "running"), lt(moeRuns.lastMessageAt, cutoff));

  // C11 — a scoping plan wedged 'executing' after its run went terminal (a
  // crash / OOM / reap between startStage and completeStage) has no way out
  // and no reaper of its own: the analyst's conversation is stuck showing a
  // stage that never checkpoints, and the live-plan unique index blocks a
  // fresh scope. Recover it to the same resumable rest state an overran stage
  // reaches — stop the running stage and pause the plan — so the next approve
  // continues the parked stage (orchestrator's resume-overran path).
  //
  // ONLY 'executing' is a wedge: a 'paused'/'proposed' plan whose run is
  // terminal is the NORMAL inter-turn rest state (each stage approval is a
  // fresh POST that finalizes its run), so those are never touched. Keyed on
  // the plan's own staleness (updated_at, bumped by startStage) so a healthy
  // in-flight stage — up to the 8-min wall clock — can never be raced by the
  // 15-min cutoff.
  const wedgedPlanPredicate = sql`
      p.status = 'executing'
      AND r.status IN ('completed', 'errored', 'aborted')
      AND p.updated_at < ${cutoff}`;

  if (dryRun) {
    const [{ value }] = (await db
      .select({ value: sql<number>`count(*)::int` })
      .from(moeRuns)
      .where(orphaned)) as Array<{ value: number }>;
    const wedged = await db.execute(sql`
      SELECT count(*)::int AS value
      FROM moe_run_plans p
      JOIN moe_runs r ON r.id = p.run_id
      WHERE ${wedgedPlanPredicate}`);
    const reapedPlans = Number((wedged[0] as { value?: number } | undefined)?.value ?? 0);
    return { dryRun: true, olderThanMinutes, reaped: value, reapedPlans };
  }

  // The flip returns each reaped row's ended_at from before it (the end of the turn before the stranded one), so the
  // turn's own metered events can be told from an earlier attempt's (lib/ended-turn.ts).
  const reaped = (await db.execute(sql`
      UPDATE moe_runs r
      SET status = 'errored',
          ended_at = NOW(),
          stop_reason = 'reaped_orphan',
          error_message = ${REAPED_MESSAGE}
      FROM moe_runs prev
      WHERE r.id = prev.id
        AND r.status = 'running'
        AND r.last_message_at < ${cutoff}
      RETURNING r.id AS id, prev.ended_at AS previous_ended_at`)) as unknown as Array<{
    id: string;
    previous_ended_at: Date | string | null;
  }>;

  // Every ending says its amount (money M1, D4): each reaped turn is charged what it metered, then its done line is
  // written, charge first. One turn's failure is logged and never stops the sweep; the reconciler stays the backstop.
  let endedLines = 0;
  for (const row of reaped) {
    try {
      const ended = await endStrandedTurn(db, {
        runId: row.id,
        previousEndedAt: row.previous_ended_at ? new Date(row.previous_ended_at) : null,
      });
      if (ended) endedLines++;
    } catch (err) {
      opts.log?.error(
        { err, runId: row.id },
        "stale-run reaper: could not charge or close the turn"
      );
    }
  }

  // Recover wedged plans atomically: stop the running stage FIRST (while its
  // plan is still 'executing', so the join matches), then pause the plan. The
  // plan's cursor already points at the wedged stage (startStage set it), so
  // the stopped stage becomes the resume target.
  const reapedPlans = await db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE moe_run_plan_stages st
      SET status = 'stopped', ended_at = NOW()
      FROM moe_run_plans p, moe_runs r
      WHERE st.plan_id = p.id
        AND p.run_id = r.id
        AND st.status = 'running'
        AND ${wedgedPlanPredicate}`);
    const paused = await tx.execute(sql`
      UPDATE moe_run_plans p
      SET status = 'paused', updated_at = NOW()
      FROM moe_runs r
      WHERE p.run_id = r.id
        AND ${wedgedPlanPredicate}
      RETURNING p.id`);
    return paused.length;
  });

  return { dryRun: false, olderThanMinutes, reaped: reaped.length, reapedPlans, endedLines };
}
