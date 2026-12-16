/**
 * Sprint 1B — item G-3 — composer draft persistence.
 *
 * The composer input is component state, lost on refresh / navigation. A long
 * research prompt half-typed before an accidental reload is gone — a real
 * annoyance. This persists the draft to localStorage, scoped PER WORKSPACE (a
 * draft belongs to the workspace it was typed in, not globally), and is cleared
 * on a successful send. Best-effort: storage failures (incognito) degrade to
 * today's no-persistence behavior, never throw.
 */

const MOE_DRAFT_PREFIX = "blitz:moe-draft:";

function keyFor(workspaceId: string): string {
  return `${MOE_DRAFT_PREFIX}${workspaceId}`;
}

/** Load the persisted draft for a workspace ("" when none / unavailable). */
export function loadMoeDraft(workspaceId: string | undefined | null): string {
  if (typeof window === "undefined" || !workspaceId) return "";
  try {
    return window.localStorage.getItem(keyFor(workspaceId)) ?? "";
  } catch {
    return "";
  }
}

/**
 * Persist (or, for an empty/whitespace draft, clear) the workspace's draft.
 * Keeping an empty value out of storage avoids leaving stale keys behind.
 */
export function saveMoeDraft(workspaceId: string | undefined | null, text: string): void {
  if (typeof window === "undefined" || !workspaceId) return;
  try {
    if (text.trim().length === 0) window.localStorage.removeItem(keyFor(workspaceId));
    else window.localStorage.setItem(keyFor(workspaceId), text);
  } catch {
    /* storage disabled — draft just won't survive a reload */
  }
}

/** Clear the workspace's draft (called on a successful send). */
export function clearMoeDraft(workspaceId: string | undefined | null): void {
  if (typeof window === "undefined" || !workspaceId) return;
  try {
    window.localStorage.removeItem(keyFor(workspaceId));
  } catch {
    /* no-op */
  }
}
