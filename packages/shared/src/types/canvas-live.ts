/**
 * K5 — the canvas, live. One live document per workspace, `canvas:<workspaceId>`, on the API's collaboration server.
 * Every member's socket opens it read-only; the server is its only writer. After a shared block's row changes (share,
 * edit, unshare, a note), the route writes one entry per changed block into the document's `CANVAS_LIVE_MAP`, and the
 * collaboration server broadcasts it to every member's canvas. An entry is a pointer, not the block: the canvas reads
 * the Shared list again to get the content. Personal placements are never in it.
 *
 * Presence is the document's awareness: each socket's state is `{ user: <user id> }` (the server writes it from the
 * socket's sign-in, whatever the browser sends), at most one update per `CANVAS_PRESENCE_MS` per socket.
 */

/** The live document's name for a workspace. */
export const canvasLiveDocName = (workspaceId: string): string => `canvas:${workspaceId}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace id of a live canvas document's name; null for any other name (a simpledoc's id, a typo). */
export function workspaceOfCanvasDoc(documentName: string): string | null {
  if (!documentName.startsWith("canvas:")) return null;
  const id = documentName.slice("canvas:".length);
  return UUID.test(id) ? id : null;
}

/** The Y.Map in the live document that holds one entry per changed shared block, keyed by block id. */
export const CANVAS_LIVE_MAP = "shared";

/** What happened to a shared block. */
export type CanvasLiveOp = "share" | "edit" | "links" | "unshare" | "note" | "unnote";

/** One entry of `CANVAS_LIVE_MAP`: re-read the Shared list; flash the block when `op` is "edit". */
export interface CanvasLiveEntry {
  op: CanvasLiveOp;
  /** The row's version after the change (a note's own version for "note" / "unnote"). */
  v: number;
  /** The user id of whoever made the change (the author, or the owner for an owner's unshare). */
  by: string;
  /** When, ISO. */
  at: string;
  /** A note's block: the shared block it is about. */
  on?: string;
}

/** One awareness update per socket at most this often (the server drops the rest). */
export const CANVAS_PRESENCE_MS = 5_000;

/** A presence state as the server writes it. */
export interface CanvasPresenceState {
  user: string;
}

/**
 * Collaboration S3 — the room, live. A second Y.Map in the same live document, `room`, with one entry per kind of
 * change to the workspace's room: `people` after any People change (add, role, pays, remove, leave, an invite changed,
 * cancelled or claimed), `leases` after any check-out change (check out, check in, release, a lapse finished). Like
 * the shared map it is a pointer, not the data: the web reads People (and the workspace list) or the leases again.
 */
export const CANVAS_ROOM_MAP = "room";

/** What moved in the room. */
export type CanvasRoomKey = "people" | "leases";

/** One entry of `CANVAS_ROOM_MAP`. */
export interface CanvasRoomEntry {
  /** A count of this kind of change as the writing instance had it. The web reacts to every write, never to the number. */
  v: number;
  /** The user id of whoever made the change ("server" for a lapse the server finished). */
  by: string;
  /** When, ISO. */
  at: string;
}
