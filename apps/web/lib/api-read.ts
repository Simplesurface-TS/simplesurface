"use client";

/**
 * Collaboration S2: a read that failed for a passing reason is asked once more, and only once.
 *
 *   - Refused for asking too often (429): again when the server's wait ends (the busy store's `until`, else the
 *     refusal's Retry-After).
 *   - A server failure (5xx) or no answer at all: again after READ_RETRY_MS.
 *   - Any other answer (400, 403, 404…) is an answer: not asked again.
 *
 * Callers keep what they already show while they wait and if the second try fails too; none shows an empty state on
 * an error. Used by the workspace list, People, leases, Team, the Shared list, the chat list and the billing page.
 */

import { BUSY_FALLBACK_MS, BUSY_MAX_MS, busyMsLeft } from "./busy-store";

const READ_RETRY_MS = 2_000;

/** How long to wait before asking again, or null when this failure is an answer. */
export function readRetryWaitOf(err: unknown): number | null {
  // No answer at all (lib/api.ts ApiUnreachableError; matched by name so tests that stub the api module still work).
  if ((err as { name?: unknown } | null)?.name === "ApiUnreachableError") return READ_RETRY_MS;
  const e = err as { status?: unknown; retryAfterMs?: unknown } | null;
  const status = typeof e?.status === "number" ? e.status : undefined;
  if (status === 429) {
    const said = typeof e?.retryAfterMs === "number" ? e.retryAfterMs : 0;
    const wait = Math.max(busyMsLeft(), said) || BUSY_FALLBACK_MS;
    return Math.min(Math.max(wait, 500), BUSY_MAX_MS);
  }
  if (status !== undefined && status >= 500) return READ_RETRY_MS;
  return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs `read`; on a passing failure, waits and runs it once more. The second failure is the caller's. */
export async function readWithRetry<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    const wait = readRetryWaitOf(err);
    if (wait === null) throw err;
    await sleep(wait);
    return read();
  }
}

/** A refusal for asking too often (429), as `apiFetch` throws it. */
export function isRateLimitRefusal(err: unknown): boolean {
  return (err as { status?: unknown } | null)?.status === 429;
}
