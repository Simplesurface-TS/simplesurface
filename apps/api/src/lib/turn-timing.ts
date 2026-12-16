/**
 * The chat turn's time (F1 rule, 18 Nov 2026, as the file card follows it): the working strip shows what stage the
 * turn is in, and at most a calm estimate from real recent turns; never a time counting up.
 *
 * Each answered turn saves how long it took and how deep it was sized (MoeRunSummary.elapsedMs, .depth). Once a turn
 * is sized, the orchestrator reads the analyst's newest answered turns of the same depth and takes their median: the
 * usual time. With fewer than three there is no estimate, and the strip shows no time at all. Past the usual time
 * (25% more, and 20 s) the strip says "Taking longer than usual · <stage>". The words are copy:jobs.RUNNING_LINE, the
 * file card's.
 */
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { moeRunSummarySchema, type MoeRunSummary, type RunEstimate } from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { moeMessages, moeRuns } from "../db/schema.js";
import { timeWords } from "./file-job-timing.js";

/** How many recent answered turns of a depth the median is taken from, and how many it needs at least. */
const HISTORY_TURNS = 20;
export const MIN_TURNS = 3;
/** Past the usual time once the turn has run this much longer than it: 25% more, and 20 s (the file card's rule). */
const OVER_FACTOR = 1.25;
const OVER_GRACE_S = 20;
/** The least a turn not yet past its usual time is said to have left. */
const FLOOR_S = 20;
/** Only turns from the last 30 days count: an old run's time says little about today's. */
const HISTORY_DAYS = 30;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The usual time (ms) from recent turns' times, or null with fewer than MIN_TURNS usable ones. */
export function usualTurnMs(history: readonly number[]): number | null {
  const xs = history.filter((ms) => Number.isFinite(ms) && ms > 0);
  if (xs.length < MIN_TURNS) return null;
  return Math.round(median(xs));
}

/**
 * The strip's estimate for a turn that has run `elapsedMs` so far, from recent turns' times (ms). Null with too few to
 * go on: the strip then shows no time.
 */
export function turnEstimate(
  history: readonly number[],
  elapsedMs: number,
  now: Date
): RunEstimate | null {
  const usual = usualTurnMs(history);
  if (usual === null) return null;
  const elapsedS = Math.max(0, elapsedMs / 1000);
  const usualS = usual / 1000;
  const overS = usualS * OVER_FACTOR + OVER_GRACE_S;
  const over = elapsedS >= overS;
  return {
    leftSeconds: over ? null : Math.round(Math.max(FLOOR_S, usualS - elapsedS)),
    overSeconds: Math.round(Math.max(0, overS - elapsedS)),
    at: now.toISOString(),
    words: timeWords(),
  };
}

/** The turns the query reads at most: the analyst's newest chats, and the answers in them. */
const RECENT_RUNS = 30;
const RECENT_ANSWERS = 120;

/** One answer row's segments: its saved summary, typed, when it has one. */
function summaryOf(segments: unknown): MoeRunSummary | null {
  if (!Array.isArray(segments)) return null;
  for (const seg of segments) {
    const parsed = runSummarySegment.safeParse(seg);
    if (parsed.success) return parsed.data.summary;
  }
  return null;
}

const runSummarySegment = z.object({
  type: z.literal("run_summary"),
  summary: moeRunSummarySchema,
});

/**
 * The analyst's newest answered turns of `depth` (their times, ms), newest first, at most `limit`. Read under the
 * analyst's row security, and bounded by indexes: the analyst's newest RECENT_RUNS chats from the last 30 days
 * (moe_runs_user_last_message_idx), then the newest RECENT_ANSWERS answers in them (moe_messages_run_sequence_idx). A
 * rewound turn, a stopped one and one saved before the depth was kept never count.
 */
export async function recentTurnTimes(
  tx: Database,
  userId: string,
  depth: string,
  limit = HISTORY_TURNS
): Promise<number[]> {
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const runs = tx
    .select({ id: moeRuns.id })
    .from(moeRuns)
    .where(
      and(
        eq(moeRuns.userId, userId),
        // A deleted chat's turns do not count (and the index is on chats not deleted).
        isNull(moeRuns.deletedAt),
        gt(moeRuns.lastMessageAt, since)
      )
    )
    .orderBy(desc(moeRuns.lastMessageAt))
    .limit(RECENT_RUNS);
  const rows = await tx
    .select({ segments: moeMessages.segments })
    .from(moeMessages)
    .where(
      and(
        inArray(moeMessages.runId, runs),
        eq(moeMessages.role, "assistant"),
        // A rewound turn is out of the chat: its time does not count.
        isNull(moeMessages.hiddenAt)
      )
    )
    .orderBy(desc(moeMessages.createdAt))
    .limit(RECENT_ANSWERS);
  const times: number[] = [];
  for (const r of rows) {
    const summary = summaryOf(r.segments);
    if (!summary || summary.depth !== depth || summary.stopped) continue;
    times.push(summary.elapsedMs);
    if (times.length >= limit) break;
  }
  return times;
}

/* ───────────────────────── the cache: one read per analyst and depth, not one per turn ───────────────────────── */

const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 500;
const cache = new Map<string, { at: number; times: number[] }>();
const keyOf = (userId: string, depth: string) => `${userId}:${depth}`;

/**
 * The analyst's recent turn times for `depth`: from memory when read in the last 10 minutes, else from the database
 * (`read`, which runs recentTurnTimes under the analyst's row security). A turn that ends adds its own time to what is
 * kept (noteTurnTime), so the next turn's estimate includes it without another read.
 */
export async function turnTimes(
  userId: string,
  depth: string,
  read: () => Promise<number[]>,
  now = Date.now()
): Promise<number[]> {
  const key = keyOf(userId, depth);
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.times;
  const times = await read();
  cache.delete(key);
  cache.set(key, { at: now, times });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return times;
}

/** An answered turn's time, added to what is kept for its analyst and depth (newest first). */
export function noteTurnTime(userId: string, depth: string, ms: number): void {
  const hit = cache.get(keyOf(userId, depth));
  if (hit && Number.isFinite(ms) && ms > 0) hit.times = [ms, ...hit.times].slice(0, HISTORY_TURNS);
}

/** Tests: forget every kept time. */
export function clearTurnTimes(): void {
  cache.clear();
}
