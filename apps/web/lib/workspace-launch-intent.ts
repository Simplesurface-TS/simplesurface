import type { DocumentFormat } from "@simplesurface/shared";

export interface MoeAutoRunFile {
  documentId: string;
  name: string;
}

// Model governance (2026-08-13 CEO ruling) — no variant carries a `modelId`
// anymore: Moe's model is admin-set, never a client-chosen launch parameter.
export type WorkspaceLaunchIntent =
  | { kind: "new-workspace" }
  | {
      kind: "moe-auto-run";
      prompt: string;
      /** Home v3 — files attached on Home, uploaded into the new workspace; Moe reads them with the message. */
      files?: MoeAutoRunFile[];
      /** The uploaded document to open beside Moe, if any. */
      activeDocumentId?: string | null;
    }
  /**
   * Home's chip about a recent workspace (CEO, 22 Oct): Moe's box gets the prompt (after anything typed there) and
   * nothing is sent; the workspace otherwise opens as the analyst left it, with its latest chat.
   */
  | { kind: "moe-prefill"; prompt: string }
  | { kind: "document"; activeDocumentId: string; format?: DocumentFormat }
  | { kind: "upload"; activeDocumentId: string | null; format?: DocumentFormat | null }
  | {
      kind: "template";
      activeDocumentId: string | null;
      hasDocuments: boolean;
    };

function keyFor(workspaceId: string) {
  return `simplesurface:workspace-launch-intent:${workspaceId}`;
}

export function writeWorkspaceLaunchIntent(workspaceId: string, intent: WorkspaceLaunchIntent) {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(keyFor(workspaceId), JSON.stringify(intent));
}

/** Every Home chip prefill still waiting in this tab (Home calls it on arrival: any left are stale). */
export function clearPrefillIntents() {
  if (typeof window === "undefined") return;
  try {
    const prefix = keyFor("");
    const stale: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (!k?.startsWith(prefix)) continue;
      try {
        if (
          (JSON.parse(window.sessionStorage.getItem(k) ?? "null") as WorkspaceLaunchIntent | null)
            ?.kind === "moe-prefill"
        )
          stale.push(k);
      } catch {
        // Not an intent we wrote: leave it.
      }
    }
    for (const k of stale) window.sessionStorage.removeItem(k);
  } catch {
    // Storage off: nothing was kept.
  }
}

/** Read the pending intent without consuming it (the workspace page consumes it once its data has loaded). */
export function peekWorkspaceLaunchIntent(workspaceId: string): WorkspaceLaunchIntent | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(keyFor(workspaceId));
    return raw ? (JSON.parse(raw) as WorkspaceLaunchIntent) : null;
  } catch {
    return null;
  }
}

/**
 * Re-walk N2 — a workspace just made from Home, the switcher or an upload has no chat yet, so its Moe panel never
 * needs to say "Loading your chat…". A template can carry chats, so it doesn't count.
 */
const isFreshKind = (kind: WorkspaceLaunchIntent["kind"] | undefined) =>
  kind === "moe-auto-run" || kind === "new-workspace" || kind === "upload";
/** Workspaces opened fresh in this tab, remembered after their intent is consumed (the panel can mount later). */
const freshLaunches = new Set<string>();

export function isFreshWorkspaceLaunch(workspaceId: string): boolean {
  return (
    freshLaunches.has(workspaceId) || isFreshKind(peekWorkspaceLaunchIntent(workspaceId)?.kind)
  );
}

export function consumeWorkspaceLaunchIntent(workspaceId: string): WorkspaceLaunchIntent | null {
  if (typeof window === "undefined") return null;
  const key = keyFor(workspaceId);
  const raw = window.sessionStorage.getItem(key);
  if (!raw) return null;
  window.sessionStorage.removeItem(key);
  try {
    const intent = JSON.parse(raw) as WorkspaceLaunchIntent;
    if (isFreshKind(intent.kind)) freshLaunches.add(workspaceId);
    return intent;
  } catch {
    return null;
  }
}
