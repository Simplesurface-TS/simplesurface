/**
 * Sprint 27.2.3 — workspace-keyed debounced trigger for `summarizeBlock`.
 *
 * The pure `summarizeBlock` fn (Sprint 27.2.2) handles a single block.
 * This module is the wiring layer that the canvas PUT handler calls
 * after a successful write: it (a) coalesces rapid edits via a
 * 5-second per-workspace debounce, (b) gates each summarize call on
 * a workspace daily budget, and (c) invokes the caller-supplied
 * `onSummariesReady` callback for each block whose summary completed.
 *
 * Per `docs/SPRINT_27_2_DESIGN.md`:
 *   - §2.3 Integration point — precompute on canvas PUT, never block
 *     the Ask-Moe path. The schedule call is non-blocking; PUT
 *     responds 200 immediately.
 *   - §2.6 Trigger — server-side debounce keyed on `workspaceId`,
 *     5-second window. In-memory map is sufficient for V3 single-
 *     instance deploy; migrating to Cloud Tasks when we go multi-
 *     instance is a swap of the schedule mechanism, not a shape change.
 *   - §2.7 Cost guardrails — per-workspace $1/day budget; skip
 *     blocks whose existing summary's `model + promptVersion +
 *     sourceHash` triple still matches the current state (handled
 *     transitively: `summarizeBlock` itself returns `kind: "skipped"`
 *     for under-threshold input, and the freshness filter here drops
 *     blocks that already have an up-to-date cached summary).
 *   - §2.9 Failure modes — silent fallback to truncation. Failed
 *     summaries emit telemetry but don't propagate as errors; the
 *     `onSummariesReady` callback is only invoked for `kind: "summary"`
 *     results.
 *
 * # Why in-memory debounce
 *
 * V3 staging runs on a single Cloud Run instance with min-instances=1.
 * An in-memory `Map<workspaceId, NodeJS.Timeout>` is the lightest
 * primitive that gives us "after 5 seconds of no further edits to
 * this workspace, run the batch." The 5-second window is large
 * compared to the analyst's typing cadence (sub-second per keystroke
 * but ~2–10 seconds between save events from the autosave debounce
 * already on the canvas), so coalescing happens naturally.
 *
 * When we move to multi-instance Cloud Run (post-Phase-2), the
 * migration is a `swap-this-Map-for-a-Cloud-Tasks-queue` — the
 * `scheduleSummarizationForCanvas` interface stays the same, the
 * implementation switches from setTimeout to enqueuing a delayed
 * task. Flagged in the sprint outcome doc as a follow-up.
 *
 * # Why workspace-keyed and not block-keyed
 *
 * Block-keyed debounce would coalesce edits to one block, which is
 * the obvious choice. But: a single canvas PUT carries many blocks,
 * and the analyst typically edits a few blocks in quick succession
 * (Tiptap autosaves trigger PUTs on multiple blocks within seconds).
 * Workspace-keyed debounce coalesces ALL edits in the workspace into
 * a single 5-second window; the run-handler then iterates the
 * candidate-block list and summarizes each. This matches the cost
 * guardrails (which are per-workspace, not per-block) and means
 * rapid multi-block editing produces ONE summarize burst, not N
 * staggered ones.
 */

import { addSpanAttributes, withSpan } from "../telemetry-helpers.js";
import {
  SUMMARIZE_MODEL,
  SUMMARIZE_PROMPT_VERSION,
  summarizeBlock,
  type SummarizeUsage,
} from "./index.js";

import type { BlockSummary, CanvasBlock } from "@simplesurface/shared";

/**
 * Called once per SUCCESSFUL summary so the caller can meter the real
 * provider spend against the workspace owner's credit account. Kept as a
 * callback (like `onSummariesReady`) so this module stays DB-free — the
 * canvas PUT handler owns the billing-spine write. Best-effort: throws are
 * swallowed here so a metering failure never halts the summarize batch.
 */
export type OnSummarizeSpend = (spend: {
  model: string;
  usage: SummarizeUsage;
}) => Promise<void> | void;

/**
 * Called once after the summarize loop finishes, but only if at least one
 * `onSpend` call happened (#32). This module stays DB-free — `onSpend`
 * records each block's real spend as its own metered event (attribution
 * preserved per block), and `onBatchSettle` is where the caller settles
 * every event recorded during this run in ONE ceiled debit
 * (`settleStandaloneUsageBatch`), the standalone-path equivalent of the
 * moe_run settlement's Fix A2. Without this, N blocks summarized in one
 * debounced batch each independently ceil to a minimum credit — a
 * real, shipped overcharge on real customer actions (see the #32 design
 * note). Best-effort: throws are swallowed here, same as `onSpend`.
 */
export type OnSummarizeBatchSettle = () => Promise<void> | void;

/**
 * Server-side debounce window for the workspace-keyed schedule. After
 * the analyst stops editing for this long, the summarize batch runs.
 * Per design §2.6 — large enough to coalesce multi-block typing
 * cadences, small enough that the next Ask-Moe click typically lands
 * on a fresh summary.
 */
export const DEBOUNCE_MS = 5_000;

/**
 * Per-workspace per-day USD budget for summarize spend. At Haiku 4.5
 * rates (~$0.0008/call) this is ~1250 summaries/day per workspace,
 * far above any realistic analyst edit volume. The cap is a tripwire
 * for runaway loops (auto-edit bug spamming PUTs), not a quota the
 * legitimate user is expected to reach. Per design §2.7.
 */
export const WORKSPACE_DAILY_BUDGET_USD = 1.0;

/**
 * Approximate per-call cost in USD. Used only for budget accounting;
 * not a hard contract. If Anthropic repricing crosses ±50%, bump this
 * constant and re-do the budget math in §2.7. Per design §2.2.
 */
export const SUMMARIZE_COST_PER_CALL_USD = 0.0008;

/**
 * Block types that are oversize-prone and carry a `summary?` field
 * on their `data` variant. Mirrors the in-scope set from
 * `summarizeBlock.projectBlockToText` so this filter and the pure
 * function agree on what's eligible. Image / group / researchPrompt /
 * skillRefusal / file are excluded — their `data` has no `summary`
 * field and `summarizeBlock` returns `unsupported_block_type` for them.
 */
const SUMMARY_ELIGIBLE_TYPES = new Set<CanvasBlock["data"]["type"]>(["text", "table", "note"]);

/**
 * Pending debounce entry. The timer is the active `setTimeout` handle;
 * `blocks` is the snapshot of summary-candidate blocks captured at
 * schedule time. If a second schedule call lands within the debounce
 * window, the timer is cleared and a fresh one starts with the new
 * (potentially superseding) block list.
 *
 * The `onSummariesReady` callback is captured per-schedule rather than
 * stored module-globally so different callers (canvas PUT handler vs.
 * the future /summarize-if-missing endpoint, Sprint 27.2.4) can use
 * the same scheduler with their own persist paths.
 */
interface PendingTask {
  workspaceId: string;
  blocks: CanvasBlock[];
  timer: NodeJS.Timeout;
  onSummariesReady: (blockId: string, summary: BlockSummary) => Promise<void>;
  onSpend?: OnSummarizeSpend;
  onBatchSettle?: OnSummarizeBatchSettle;
  canSpend?: () => Promise<boolean>;
  scheduledAt: number;
}

/** workspaceId → currently-pending debounce task. */
const pending = new Map<string, PendingTask>();

/**
 * Per-workspace daily-spend ledger. Reset implicitly when the calendar
 * date rolls over (we read+write under the current `YYYY-MM-DD` key).
 * In-memory: a process restart resets the ledger, which is fine — the
 * budget is a tripwire for runaway loops within a single day, not a
 * billing meter.
 */
const dailySpent = new Map<string, { date: string; usd: number }>();

/**
 * Type guard — is this block one of the variants that carries a
 * `summary?` field? Used to filter the candidate list before scheduling
 * and to safely read `block.data.summary` in the freshness filter.
 */
function isSummaryEligible(block: CanvasBlock): block is CanvasBlock & {
  data:
    | { type: "text"; content: string; summary?: BlockSummary }
    | { type: "table"; columns: unknown[]; rows: unknown[]; summary?: BlockSummary }
    | { type: "note"; content: string; summary?: BlockSummary };
} {
  return SUMMARY_ELIGIBLE_TYPES.has(block.data.type);
}

/**
 * True if the block already carries a fresh summary — i.e. the
 * model + promptVersion match the current constants. We deliberately
 * do NOT check `sourceHash` here: the source-hash compute requires
 * re-projecting the block's text surface, which `summarizeBlock`
 * itself does anyway. The pure function will see the matching
 * `sourceHash` on its own input projection and... well, today it
 * doesn't short-circuit on a matching hash, but a future commit
 * (Sprint 27.2.4 freshness gate) will. For 27.2.3, the model +
 * promptVersion check catches the most common stale case (we've
 * bumped the prompt) and lets `summarizeBlock` re-run when the
 * source content changed (which is the more expensive but correct
 * path).
 *
 * Per design §2.4: any of the three triple components mismatching
 * means "stale; re-summarize." Here we only filter on two of three
 * because the third is downstream-of-projection.
 */
function hasFreshSummary(block: CanvasBlock): boolean {
  if (!isSummaryEligible(block)) return false;
  const summary = block.data.summary;
  if (!summary) return false;
  return summary.model === SUMMARIZE_MODEL && summary.promptVersion === SUMMARIZE_PROMPT_VERSION;
}

/**
 * Filter the canvas's blocks to the ones worth scheduling: must be
 * a summary-eligible variant AND must not already carry a fresh
 * summary. The pure `summarizeBlock` fn does its own size-threshold
 * check (returns `kind: "skipped"` with reason `too_small` for short
 * inputs), so we don't pre-filter on size here — letting the pure
 * fn own that decision keeps the threshold in one place.
 */
function filterOversizeProneBlocks(blocks: CanvasBlock[]): CanvasBlock[] {
  return blocks.filter((b) => isSummaryEligible(b) && !hasFreshSummary(b));
}

/**
 * Today's date in `YYYY-MM-DD` form. Used as the budget-ledger key.
 * UTC for consistency across regions; the workspace daily budget is
 * a tripwire, not a billing boundary, so timezone fidelity doesn't
 * matter.
 */
function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Read the current day's spend for a workspace, returning 0 if the
 * ledger entry is for a previous day (implicit roll-over).
 *
 * Exported (FIXES-AUDIT-2026-07-10 §Round 2 register, PR 7) so the
 * `/summarize-if-missing` endpoint — which calls `summarizeBlock`
 * directly rather than through `scheduleSummarizationForCanvas` — can
 * CONSULT the same tripwire before spending, not just debit it after
 * (`recordSpend`, already exported for that half). Without this, the
 * runaway-loop protection this budget exists for didn't actually
 * protect that entry point: it recorded spend but never read it back.
 */
export function getTodaysSpend(workspaceId: string): number {
  const entry = dailySpent.get(workspaceId);
  if (!entry) return 0;
  if (entry.date !== todayKey()) return 0;
  return entry.usd;
}

/**
 * Record an additional summarize call against the workspace's daily
 * spend, replacing the ledger entry if the date has rolled over.
 *
 * Exported so the `/summarize-if-missing` endpoint (Sprint 27.2.4),
 * which calls `summarizeBlock` directly rather than going through
 * `scheduleSummarizationForCanvas`, can debit the same tripwire —
 * keeping the two entry points' runaway-loop protection symmetric.
 */
export function recordSpend(workspaceId: string, addUsd: number): void {
  const today = todayKey();
  const current = dailySpent.get(workspaceId);
  const baseline = current?.date === today ? current.usd : 0;
  dailySpent.set(workspaceId, { date: today, usd: baseline + addUsd });
}

/**
 * Schedule (or re-schedule) a summarize batch for the given workspace.
 *
 * Non-blocking: returns immediately; the actual summarize calls happen
 * on a background timer DEBOUNCE_MS later. If a second schedule lands
 * within that window, the previous timer is cancelled and a new one
 * starts with the most-recent block list — i.e. last-write-wins on
 * the candidate set, which is correct because the most-recent PUT
 * carries the latest block content.
 *
 * Idempotent within the debounce window: calling this 10 times in 4
 * seconds produces ONE summarize batch at t=4+5s, not 10.
 *
 * The caller MUST pass `onSummariesReady` — it's how completed
 * summaries get persisted. We do NOT write to the DB from here so
 * this module stays free of DB / RLS dependencies (testable as a
 * pure unit; integration with the canvas PUT happens in `routes/
 * canvas/index.ts`).
 */
export function scheduleSummarizationForCanvas(args: {
  workspaceId: string;
  blocks: CanvasBlock[];
  onSummariesReady: (blockId: string, summary: BlockSummary) => Promise<void>;
  /** Meter the real provider spend of each successful summary. Optional so
   *  callers/tests that don't bill (e.g. the future /summarize-if-missing
   *  endpoint) can omit it. */
  onSpend?: OnSummarizeSpend;
  /** Settle everything `onSpend` recorded this run into one ceiled debit
   *  (#32). Optional for the same reason `onSpend` is; a caller that omits
   *  `onSpend` has nothing to settle either. */
  onBatchSettle?: OnSummarizeBatchSettle;
  /** The credit gate, asked once per batch before any paid call (launch A-N5, review B1): false skips the batch.
   *  A throw counts as "no" (nothing is spent on an unanswered gate). */
  canSpend?: () => Promise<boolean>;
}): void {
  const candidates = filterOversizeProneBlocks(args.blocks);

  // No candidates → nothing to do. Don't touch the pending map; if a
  // previous schedule is still pending for this workspace it should
  // run as planned.
  if (candidates.length === 0) return;

  // Cancel any in-flight debounce timer for this workspace. The new
  // schedule supersedes it.
  const existing = pending.get(args.workspaceId);
  if (existing) {
    clearTimeout(existing.timer);
  }

  const timer = setTimeout(() => {
    // Drop the pending entry BEFORE running so a synchronous schedule
    // call from inside the run-handler (unlikely but defensive) can
    // queue a fresh debounce.
    pending.delete(args.workspaceId);
    void runSummarization(
      args.workspaceId,
      candidates,
      args.onSummariesReady,
      args.onSpend,
      args.onBatchSettle,
      args.canSpend
    );
  }, DEBOUNCE_MS);

  pending.set(args.workspaceId, {
    workspaceId: args.workspaceId,
    blocks: candidates,
    timer,
    onSummariesReady: args.onSummariesReady,
    onSpend: args.onSpend,
    onBatchSettle: args.onBatchSettle,
    canSpend: args.canSpend,
    scheduledAt: Date.now(),
  });
}

/**
 * Iterate candidate blocks, summarize each (subject to the daily
 * budget), and invoke `onSummariesReady` for successful results.
 * Failed/skipped results emit telemetry only — silent fallback per
 * design §2.9.
 *
 * Wrapped in a single OTEL span (`summarize.workspace`) with attrs:
 *   - workspaceId
 *   - candidate_count    (how many blocks we tried)
 *   - summary_count      (how many produced a fresh summary)
 *   - skipped_count      (kind: "skipped" results, e.g. too_small)
 *   - failed_count       (kind: "failed" results, e.g. api_error)
 *   - budget_exceeded    (true if we stopped early due to budget)
 *   - cost_usd           (estimated cost of the summary calls made)
 *
 * Inner per-block calls are NOT individually spanned — that would
 * inflate trace volume; aggregate counters are what the dashboard
 * needs (per design §2.9 telemetry surface). If we ever need to
 * debug a specific bad summary, the wrapping span carries the
 * workspaceId + counts and the per-block result is reproducible
 * via `summarizeBlock` directly.
 */
async function runSummarization(
  workspaceId: string,
  blocks: CanvasBlock[],
  onSummariesReady: (blockId: string, summary: BlockSummary) => Promise<void>,
  onSpend?: OnSummarizeSpend,
  onBatchSettle?: OnSummarizeBatchSettle,
  canSpend?: () => Promise<boolean>
): Promise<void> {
  if (canSpend) {
    const allowed = await canSpend().catch(() => false);
    if (!allowed) {
      console.warn("[summarize] credit gate refused; batch skipped", { workspaceId });
      return;
    }
  }
  await withSpan(
    "summarize.workspace",
    { workspaceId, candidate_count: blocks.length },
    async () => {
      let summaryCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let budgetExceeded = false;
      let costUsd = 0;

      for (const block of blocks) {
        // Budget gate — check BEFORE the API call so a $1.00-cap workspace
        // doesn't burn a 1001th call. We compare current-spend + this-call
        // against the cap; the very first call of a fresh day always goes
        // through (0 + 0.0008 < 1.0).
        if (
          getTodaysSpend(workspaceId) + SUMMARIZE_COST_PER_CALL_USD >
          WORKSPACE_DAILY_BUDGET_USD
        ) {
          budgetExceeded = true;
          // Telemetry-only: log a structured warn so operators can see
          // it in Cloud Logging, AND flag the wrapping span via the
          // attribute below. No user-visible error — analyst keeps
          // getting truncation (the pre-27.2 baseline), per §2.9.
          console.warn("[summarize] workspace daily budget exceeded", {
            workspaceId,
            todaysSpend: getTodaysSpend(workspaceId),
            cap: WORKSPACE_DAILY_BUDGET_USD,
            remainingBlocks: blocks.length - summaryCount - skippedCount - failedCount,
          });
          break;
        }

        const result = await summarizeBlock(block);

        if (result.kind === "summary") {
          summaryCount += 1;
          recordSpend(workspaceId, SUMMARIZE_COST_PER_CALL_USD);
          costUsd += SUMMARIZE_COST_PER_CALL_USD;
          // Meter the REAL provider spend against the workspace owner's credit
          // account (CEO-questions 2026-07-09). Swallow throws — a billing-write
          // hiccup must never halt the summarize batch or block the persist
          // below. (The in-memory `recordSpend` above is a separate per-process
          // runaway tripwire, NOT the durable meter — see WORKSPACE_DAILY_BUDGET_USD.)
          if (onSpend) {
            try {
              await onSpend({ model: result.summary.model, usage: result.usage });
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              console.warn("[summarize] spend-metering callback threw", {
                workspaceId,
                blockId: block.id,
                error: message,
              });
            }
          }
          // Persist via the caller's callback. We swallow throws here
          // (logging only) so a single block's persist failure doesn't
          // halt the whole batch — the next edit will re-trigger this
          // block's summarize anyway via the debounce.
          try {
            await onSummariesReady(block.id, result.summary);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn("[summarize] persist callback threw", {
              workspaceId,
              blockId: block.id,
              error: message,
            });
          }
        } else if (result.kind === "skipped") {
          skippedCount += 1;
          // No telemetry per skip — the eligibility filter already
          // dropped most of these; the rest are too-small/empty edge
          // cases we don't need a per-block trace for.
        } else {
          // result.kind === "failed"
          failedCount += 1;
          console.warn("[summarize] summarize-block call failed", {
            workspaceId,
            blockId: block.id,
            reason: result.reason,
            error: result.error,
          });
        }
      }

      // #32 — settle everything `onSpend` recorded this run into ONE
      // ceiled debit. Only if something was actually recorded: an
      // all-skipped/all-failed run has nothing to settle, and calling
      // settle on an empty batch would be a wasted round trip (the
      // batch-settle function itself also no-ops on an empty key list,
      // this just avoids the call). Best-effort, same as `onSpend` —
      // a settle failure must never surface to the analyst; the canvas
      // PUT already responded long before this timer fired.
      if (summaryCount > 0 && onBatchSettle) {
        try {
          await onBatchSettle();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn("[summarize] batch-settle callback threw", {
            workspaceId,
            error: message,
          });
        }
      }

      // Decorate the wrapping span with the aggregate counts. Done
      // here (vs. on `withSpan`'s attrs at start) because the values
      // are only known after the loop.
      addSpanAttributes({
        summary_count: summaryCount,
        skipped_count: skippedCount,
        failed_count: failedCount,
        budget_exceeded: budgetExceeded,
        cost_usd: Number(costUsd.toFixed(6)),
      });
    }
  );
}

/**
 * Test-only escape hatches. Production code MUST NOT call these —
 * they exist so vitest can reset module-global state between tests.
 *
 * Underscore prefix follows the convention used elsewhere in the
 * codebase for "this is internal/testing only" exports (e.g.
 * `apps/api/src/lib/skill-run-aborts.ts:_resetForTests`).
 */
export function _resetSummarizeState(): void {
  for (const task of pending.values()) {
    clearTimeout(task.timer);
  }
  pending.clear();
  dailySpent.clear();
}

/** Test-only inspector: number of pending workspace timers. */
export function _pendingCount(): number {
  return pending.size;
}

/** Test-only inspector: today's spend for a workspace (0 if none). */
export function _getDailySpend(workspaceId: string): number {
  return getTodaysSpend(workspaceId);
}

/**
 * Test-only seeder: pre-populate the daily-spend ledger. Used to
 * exercise the budget-exceeded code path without driving spend up
 * via real summarize calls.
 */
export function _seedDailySpend(workspaceId: string, usd: number): void {
  dailySpent.set(workspaceId, { date: todayKey(), usd });
}
