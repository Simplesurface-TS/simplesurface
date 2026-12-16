/**
 * Inc 8.7-web-2 (D) — reload canvas reconcile.
 *
 * Recovers the canvas artifacts the client-driven SSE→addBlock→autosave
 * path couldn't persist when a run kept generating after a full page
 * reload (no client attached). Chat TEXT already recovers via the
 * transcript hydrate; this closes the canvas channel by draining the
 * run's durable artifacts (PR1's endpoint) and replaying them through
 * the SAME canvas builders the live SSE path uses — deduped by the
 * Inc-C aiProvenance.skillRunId guard (skills) + the existing block-id
 * guard (spawns), so a block already materialized live + autosaved is
 * never double-added.
 *
 * Inert until the resume flip: the drain endpoint 503s while
 * MOE_SSE_RESUME is off, which fetchCanvasArtifacts maps to null.
 *
 * Lives in a standalone module (not inside moe-prompt) so it stays
 * React-free + unit-testable, and so PR3's cold-resume composition can
 * reuse it.
 */

import { useCanvasStore } from "./canvas-store";
import { fetchCanvasArtifacts } from "./sessions-api";
import type { CanvasBlockSpawnedPayload } from "./moe-run";
import { RECONCILE_WINDOW_MS } from "@simplesurface/shared";

/**
 * Re-exported for existing callers/tests — the single source of truth now
 * lives in packages/shared (issue #10), shared with the server's tombstone
 * prune so the two windows can never drift apart.
 */
export { RECONCILE_WINDOW_MS };

/**
 * Whether a run's canvas artifacts could still be unrecovered, so a
 * reconcile drain is worth issuing. Older terminal runs are skipped so
 * historical session opens don't issue a drain GET each.
 */
export function isReconcileEligible(
  run: { status: string; ended_at: string | null },
  nowMs: number
): boolean {
  // Still generating (under grace keep-alive on reload) — recover what's
  // been produced so far. PR3 re-opens the live stream for the rest.
  if (run.status === "running") return true;
  // Terminal but recently ended: a spawn could have fired post-reload
  // just before finalize. Symmetric window (|now - ended| <= WINDOW): a
  // run can't truly end in the future, so a future-dated ended_at is
  // clock skew — a genuinely recent run (client clock behind the server)
  // stays eligible, while a genuinely old run (large |diff| in either
  // skew direction) is correctly excluded. A one-sided `now - ended <=
  // WINDOW` would mis-include arbitrarily old runs under negative skew;
  // guarding it with `now >= ended` would instead wrongly drop a
  // just-ended run whenever the client clock lags.
  if (run.ended_at) {
    const endedMs = Date.parse(run.ended_at);
    if (Number.isFinite(endedMs) && Math.abs(nowMs - endedMs) <= RECONCILE_WINDOW_MS) return true;
  }
  return false;
}

/** Ended runs this tab has already drained. An ended run's artifacts do not change, so one drain is all it needs. */
const drainedEnded = new Set<string>();

/**
 * Whether this re-read of a run should drain its canvas artifacts: an eligible run that is still running drains on
 * every hydrate (it may have made more since); an ended one drains once per tab, the first time it is read as ended,
 * and never again on a re-read of the same run.
 */
export function claimReconcile(
  runId: string,
  run: { status: string; ended_at: string | null },
  nowMs: number
): boolean {
  if (!isReconcileEligible(run, nowMs)) return false;
  if (run.status === "running") return true;
  if (drainedEnded.has(runId)) return false;
  drainedEnded.add(runId);
  return true;
}

/** Tests only: forget which ended runs were drained. */
export function resetReconcileClaimsForTests(): void {
  drainedEnded.clear();
}

/**
 * Resolve once the canvas store has finished hydrating the given
 * workspace from canvas_states (fetchStatus === "ok"). REQUIRED before
 * the reconcile: loadCanvas does a full setBlocks replace, so reconciling
 * before it lands would be wiped by the late load — and the Inc-C dedup
 * must see the already-saved blocks. Resolves false on timeout so a
 * never-loading canvas can't hang anything.
 */
export function whenCanvasReady(workspaceId: string, timeoutMs = 10_000): Promise<boolean> {
  const ready = () => {
    const s = useCanvasStore.getState();
    return s.fetchStatus === "ok" && s.workspaceId === workspaceId;
  };
  if (ready()) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      unsub();
      resolve(false);
    }, timeoutMs);
    const unsub = useCanvasStore.subscribe(() => {
      if (ready()) {
        clearTimeout(timer);
        unsub();
        resolve(true);
      }
    });
  });
}

/** The subset of the live canvas handlers the reconcile replays into. */
export interface ReconcileHandlers {
  onCanvasBlockSpawned?: (event: CanvasBlockSpawnedPayload) => void;
}

/**
 * Drain a run's durable canvas artifacts and replay them through the
 * live canvas handlers. Best-effort per item so one malformed payload
 * can't abort the rest. No-op when the drain returns null (flag off /
 * 404 / network) or the canvas never became ready / the workspace
 * switched while awaiting.
 */
export async function reconcileRunCanvasArtifacts(
  workspaceId: string,
  runId: string,
  handlers: ReconcileHandlers
): Promise<void> {
  const ready = await whenCanvasReady(workspaceId);
  if (!ready) return;
  // Guard against a workspace switch while we awaited canvas-ready — don't
  // paint one workspace's artifacts onto another's canvas.
  if (useCanvasStore.getState().workspaceId !== workspaceId) return;
  const artifacts = await fetchCanvasArtifacts(workspaceId, runId);
  if (!artifacts) return;
  for (const spawn of artifacts.spawns) {
    try {
      handlers.onCanvasBlockSpawned?.(spawn);
    } catch {
      // best-effort per item
    }
  }
}
