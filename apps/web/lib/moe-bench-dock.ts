/**
 * The Moe bench's dock: the real chat, mounted on the admin bench page in a bench workspace. The chat component does
 * not know it is docked; the one seam is here. While the bench page has docked a workspace, every run the chat
 * starts in that workspace says `bench: true` (runMoe reads `isBenchDockWorkspace`), so the live service writes its
 * turn record. Nothing else changes for the chat, and outside the bench page no workspace is ever docked.
 *
 * Draft content (the content store, Edit → Publish): a bench workspace can run on its admin's drafts. The marker is
 * set per workspace (`setContentMode`): the dock sets it for its own workspace from its Draft | Live toggle, and the
 * draft-against-live eval sets it for each arm's workspace. A request in a draft workspace also says
 * `content: "draft"`; the live arm's never does. A global flag would leak drafts into the live arm.
 */

let docked: string | null = null;
/** Bench pages mounted (the bench's own composer works in a bench workspace too, docked chat or not). */
let benchPages = 0;
/** The bench workspaces that run on draft content. Absent = live. */
const contentModes = new Map<string, "draft" | "live">();

/** The bench page says it is up (returns the undo, for an effect's cleanup). */
export function markBenchPage(): () => void {
  benchPages += 1;
  return () => {
    benchPages = Math.max(0, benchPages - 1);
  };
}

/** The bench page docks its workspace on mount and undocks (null) on unmount. */
export function setBenchDockWorkspace(workspaceId: string | null): void {
  docked = workspaceId;
}

export function isBenchDockWorkspace(workspaceId: string | null | undefined): boolean {
  return docked !== null && !!workspaceId && workspaceId === docked;
}

/** A bench workspace runs on the admin's drafts ("draft") or on live content ("live", or null to forget it). */
export function setContentMode(workspaceId: string, mode: "draft" | "live" | null): void {
  if (mode === "draft") contentModes.set(workspaceId, "draft");
  else contentModes.delete(workspaceId);
}

export function contentModeOf(workspaceId: string | null | undefined): "draft" | "live" {
  return workspaceId && contentModes.get(workspaceId) === "draft" ? "draft" : "live";
}

/**
 * The bench marker for a request from `workspaceId`: the turn (runMoe passes its workspace), and the requests after a
 * turn (next questions, reply chips, an offer made, started, stopped or declined, the job poll, a filing).
 *
 * - `{ bench: true }` while the bench page is up or has docked a workspace (every workspace the bench page works in is
 *   a bench one), plus `content: "draft"` when that workspace runs on drafts.
 * - `{}` everywhere else, so the app's own requests never change.
 *
 * The requests after a turn carry no workspace id: on the bench they come only from the docked chat (the eval arms
 * run turns through runMoe and nothing else), so with no id the docked workspace's mode applies.
 *
 * The live service records such a request only with the marker, confirms the workspace's name itself, and honours
 * `content` only for a platform admin with `bench: true`, and only in a bench workspace ("bench …"): a draft request
 * names its workspace (`workspaceId`) so the server can check that.
 */
export function benchMarker(workspaceId: string | null | undefined = docked): {
  bench?: true;
  content?: "draft";
  workspaceId?: string;
} {
  if (docked === null && benchPages === 0) return {};
  return workspaceId && contentModeOf(workspaceId) === "draft"
    ? { bench: true, content: "draft", workspaceId }
    : { bench: true };
}
