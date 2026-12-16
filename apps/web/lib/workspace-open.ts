/**
 * Opening a workspace page: fetch its record, and what to do when that fails.
 *
 * Lost-send fix (walk bug 3). The page used to answer ANY failure of `GET /workspaces/:id` with a silent
 * `router.replace("/dashboard")`. A Home send writes its question into a launch intent that the page only
 * consumes after this fetch succeeds, and Home had already cleared its box, so one failed fetch (a cold load
 * whose Clerk token wasn't ready yet, a dev compile timing out, a 5xx) dropped the question without a word and
 * left the intent behind to fire later. Now:
 *
 *   - a failure that can pass (no answer, 401 before the session is ready, 408, 429, 5xx) is retried;
 *   - if it still fails, or the workspace isn't there (403/404), a pending launch intent is consumed so it can
 *     never fire later, its question goes back into Home's box, and Home shows a plain line saying so;
 *   - an ordinary visit (no intent) to a workspace that won't load stays on the page with an error and Retry.
 */

import type { Workspace } from "@simplesurface/shared";
import { apiFetch } from "./api";
import { clearPendingSend, restoreHomeDraft, writeHomeNotice } from "./home/home-draft";
import { consumeWorkspaceLaunchIntent } from "./workspace-launch-intent";

export const WORKSPACE_OPEN_COPY = {
  questionBack:
    "We couldn't open the new workspace, so your question is back in the box. Send it again when you're ready.",
  notAvailable:
    "That workspace couldn't be opened. It may have been deleted, or you may no longer have access.",
  failed: "We couldn't open this workspace.",
  newFailed: "We couldn't open the new workspace. Try again in a moment.",
  retry: "Try again",
  home: "Back to Home",
} as const;

/** Waits between tries; three retries cover a slow cold load (Clerk's own readiness wait is 4 s). */
export const OPEN_RETRY_DELAYS_MS = [800, 2000, 4000] as const;

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** True when trying again could work: no answer at all, a session not ready yet, or a passing server failure. */
export function isPassingOpenError(err: unknown): boolean {
  const status = statusOf(err);
  if (status === undefined) return true;
  return status === 401 || status === 408 || status === 429 || status >= 500;
}

/** The longest the open waits on one 429 before asking again. */
const OPEN_MAX_429_WAIT_MS = 30_000;

/** The server's Retry-After for a 429 (capped), else the planned delay. */
function openWaitFor429(err: unknown, planned: number): number {
  const ms = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0
    ? Math.min(ms, OPEN_MAX_429_WAIT_MS)
    : planned;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function fetchWorkspaceForOpen(
  workspaceId: string,
  delays: readonly number[] = OPEN_RETRY_DELAYS_MS,
  isCancelled: () => boolean = () => false
): Promise<Workspace> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiFetch<Workspace>(`/workspaces/${workspaceId}`);
    } catch (err) {
      const planned = delays[attempt];
      if (planned === undefined || !isPassingOpenError(err) || isCancelled()) throw err;
      // Collaboration S2: asked too often, so wait as long as the server asked (up to 30 s), not the planned beat,
      // which only spent more of the wait.
      const delay = statusOf(err) === 429 ? openWaitFor429(err, planned) : planned;
      await wait(delay);
      if (isCancelled()) throw err;
    }
  }
}

export type OpenFailureOutcome =
  /** Go to Home: the notice and (if any) the question are waiting there. */
  | { action: "home" }
  /** Stay and show the error with Retry. */
  | { action: "stay" };

/**
 * After the fetch has failed for good. Never leaves a launch intent behind: a question it carried goes back
 * into Home's box.
 */
export function recoverFromOpenFailure(workspaceId: string, err: unknown): OpenFailureOutcome {
  const consumed = consumeWorkspaceLaunchIntent(workspaceId);
  // A Home chip's prefill only opens an existing workspace: its failure reads as any open's (nothing was typed).
  const intent = consumed?.kind === "moe-prefill" ? null : consumed;
  // A workspace that isn't there can't take the next send either (review S-1); a passing failure keeps it.
  if (!isPassingOpenError(err)) clearPendingSend(workspaceId);
  const question = intent?.kind === "moe-auto-run" ? intent.prompt.trim() : "";
  if (question) {
    restoreHomeDraft(question);
    writeHomeNotice(WORKSPACE_OPEN_COPY.questionBack);
    return { action: "home" };
  }
  if (intent || !isPassingOpenError(err)) {
    writeHomeNotice(intent ? WORKSPACE_OPEN_COPY.newFailed : WORKSPACE_OPEN_COPY.notAvailable);
    return { action: "home" };
  }
  return { action: "stay" };
}

/**
 * Collaboration S3: I was removed from the open workspace (or it went) while it was open (lib/collab/membership.ts).
 * The same as an open that found it gone: no send can go there, and Home says so with the same line.
 */
export function leaveRemovedWorkspace(workspaceId: string): void {
  consumeWorkspaceLaunchIntent(workspaceId);
  clearPendingSend(workspaceId);
  writeHomeNotice(WORKSPACE_OPEN_COPY.notAvailable);
}
