"use client";

/**
 * Collaboration S3: noticing that I am no longer in the open workspace. Removed by the owner, or the workspace gone:
 * several things can say so first, and none of them is sure on its own (a simpledoc refused as `forbidden` may just
 * have been deleted, People answers 404 while the switch is off). Each of them calls `suspectRemoved`; it asks the
 * one question that settles it, GET /workspaces/:id, and only a 403 or 404 there marks the workspace `removed`. The
 * workspace page watches `removed` and goes Home with the "That workspace couldn't be opened…" line
 * (lib/workspace-open.ts). The server's minute membership re-check (membership-recheck.ts) stays as the backstop: it
 * closes the sockets, and the live canvas's `forbidden` lands here.
 *
 * Who calls it: the live canvas refused for good (lib/collab/live.ts), a simpledoc refused for good
 * (simpledoc-editor.tsx), People answering 403 or 404 (lib/collab/people.ts), which is also what a `people` pointer
 * leads to for someone just removed.
 *
 * Leaving on purpose (People's Leave) says so first (`expectToLeave`): the same signals then follow, and must not turn
 * a chosen leave into the "couldn't be opened" line.
 */

import { create } from "zustand";
import { apiFetch } from "@/lib/api";

/** One check per workspace at most this often: several signals usually arrive together. */
export const MEMBERSHIP_CHECK_GAP_MS = 15_000;

interface MembershipState {
  /** The workspace I was found to be out of, or null. */
  removed: string | null;
}

export const useMembershipStore = create<MembershipState>()(() => ({ removed: null }));

const inflight = new Map<string, Promise<void>>();
const lastChecked = new Map<string, number>();
/** A chosen leave covers the signals that follow it for this long (then a later removal counts again). */
const LEAVING_MS = 120_000;
/** Workspaces I am leaving on purpose, and when: not a removal. */
const leavingAt = new Map<string, number>();
const isLeaving = (workspaceId: string) =>
  Date.now() - (leavingAt.get(workspaceId) ?? Number.NEGATIVE_INFINITY) < LEAVING_MS;

/** People's Leave is about to run (true), or it was refused and I am still in (false). */
export function expectToLeave(workspaceId: string, on = true): void {
  if (on) leavingAt.set(workspaceId, Date.now());
  else leavingAt.delete(workspaceId);
}

const statusOf = (err: unknown): number | undefined => {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
};

/** Something said I may be out of `workspaceId`: ask the workspace itself, and mark it only on a 403 or 404. */
export function suspectRemoved(workspaceId: string): Promise<void> {
  if (isLeaving(workspaceId)) return Promise.resolve();
  const running = inflight.get(workspaceId);
  if (running) return running;
  const now = Date.now();
  if (now - (lastChecked.get(workspaceId) ?? Number.NEGATIVE_INFINITY) < MEMBERSHIP_CHECK_GAP_MS)
    return Promise.resolve();
  lastChecked.set(workspaceId, now);
  const p = Promise.resolve()
    .then(() => apiFetch(`/workspaces/${encodeURIComponent(workspaceId)}`))
    .then(() => undefined)
    .catch((err: unknown) => {
      const status = statusOf(err);
      if ((status === 403 || status === 404) && !isLeaving(workspaceId))
        useMembershipStore.setState({ removed: workspaceId });
      // Anything else (offline, busy, a 500) proves nothing: the next signal asks again.
    })
    .finally(() => inflight.delete(workspaceId));
  inflight.set(workspaceId, p);
  return p;
}

/** The page has left the workspace: forget the mark. */
export function clearRemoved(): void {
  useMembershipStore.setState({ removed: null });
}

/** Tests only. */
export function resetMembershipForTests(): void {
  inflight.clear();
  lastChecked.clear();
  leavingAt.clear();
  useMembershipStore.setState({ removed: null });
}
