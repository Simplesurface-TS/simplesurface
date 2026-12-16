/**
 * K5 — the canvas, live: the server's one write path into a workspace's live document, `canvas:<workspaceId>`.
 *
 * Every member's socket opens that document read-only (lib/simpledoc/hocuspocus.ts), so nothing a browser sends can
 * change it. After a shared block's row has changed and committed (share, edit, unshare, a note), the route calls
 * `publishCanvasChanges`: it opens a direct connection to the document on this instance's collaboration server, sets
 * one entry per changed block, and lets go. The server broadcasts the change to this instance's sockets and, through
 * the Redis extension, to every other instance's. An entry is a pointer (op, version, who, when): the canvas reads
 * the Shared list again for the content.
 *
 * Fire and forget: the row is the truth and is already written, a canvas whose socket is down re-reads on focus or by
 * its poll, so a failed publish is logged and never fails the request.
 *
 * Collaboration S3 — the room: `publishRoomChange` writes the second map, `room` (`people` or `leases`), after a People
 * or check-out change has committed, so every member's page re-reads People or the check-outs at once instead of on
 * the next focus or the next socket reset.
 */
import type { FastifyInstance } from "fastify";
import type { Hocuspocus } from "@hocuspocus/server";
import {
  CANVAS_LIVE_MAP,
  CANVAS_ROOM_MAP,
  canvasLiveDocName,
  type CanvasLiveEntry,
  type CanvasLiveOp,
  type CanvasRoomEntry,
  type CanvasRoomKey,
} from "@simplesurface/shared";
import { getSimpledocHocuspocus, peekSimpledocHocuspocus } from "../simpledoc/hocuspocus.js";

/** One shared block's change, as the routes report it. */
export interface CanvasLiveChange {
  blockId: string;
  op: CanvasLiveOp;
  v: number;
  /** A note's change: the block it is about. */
  on?: string;
}

/** The direct connection's context: the server, never a person, so it holds no slot and no presence. */
const SERVER_CONTEXT = { userId: "server", orgId: null, name: "", color: "" };

/** Write the entries into the live document, then let it go (it unloads when nobody on this instance holds it). */
async function applyCanvasChanges(
  hocuspocus: Hocuspocus,
  workspaceId: string,
  by: string,
  changes: readonly CanvasLiveChange[]
): Promise<void> {
  if (!changes.length) return;
  const at = new Date().toISOString();
  const connection = await hocuspocus.openDirectConnection(
    canvasLiveDocName(workspaceId),
    SERVER_CONTEXT
  );
  try {
    await connection.transact((doc) => {
      const map = doc.getMap<CanvasLiveEntry>(CANVAS_LIVE_MAP);
      for (const c of changes) {
        const entry: CanvasLiveEntry = { op: c.op, v: c.v, by, at };
        if (c.on) entry.on = c.on;
        map.set(c.blockId, entry);
      }
    });
  } finally {
    await connection.disconnect();
  }
}

/** After the row has committed: tell every member's canvas. Never throws, never holds up the response. */
export function publishCanvasChanges(
  fastify: FastifyInstance,
  workspaceId: string,
  by: string,
  changes: readonly CanvasLiveChange[]
): void {
  if (!changes.length) return;
  let hocuspocus: Hocuspocus;
  try {
    hocuspocus = getSimpledocHocuspocus(fastify);
  } catch (err) {
    fastify.log.warn({ err, workspaceId }, "canvas live: no collaboration server");
    return;
  }
  void applyCanvasChanges(hocuspocus, workspaceId, by, changes).catch((err: unknown) => {
    fastify.log.warn(
      { err, workspaceId, blocks: changes.length },
      "canvas live: publish failed (canvases catch up on their next read)"
    );
  });
}

/** Write the room entry (its count one up), then let the document go. */
async function applyRoomChange(
  hocuspocus: Hocuspocus,
  workspaceId: string,
  by: string,
  key: CanvasRoomKey
): Promise<void> {
  const connection = await hocuspocus.openDirectConnection(
    canvasLiveDocName(workspaceId),
    SERVER_CONTEXT
  );
  try {
    await connection.transact((doc) => {
      const map = doc.getMap<CanvasRoomEntry>(CANVAS_ROOM_MAP);
      const entry: CanvasRoomEntry = {
        v: (map.get(key)?.v ?? 0) + 1,
        by,
        at: new Date().toISOString(),
      };
      map.set(key, entry);
    });
  } finally {
    await connection.disconnect();
  }
}

/**
 * After a People or check-out change has committed: tell every member's page to read People (`people`) or the
 * check-outs (`leases`) again. Never throws, never holds up the response.
 *
 * Only on a process that already runs the collaboration server (every API instance builds it when the collab routes
 * register): a process without one has no sockets to tell, and must not build one as a side effect.
 */
export function publishRoomChange(
  fastify: FastifyInstance,
  workspaceId: string,
  by: string,
  key: CanvasRoomKey
): void {
  const hocuspocus = peekSimpledocHocuspocus();
  if (!hocuspocus) return;
  void applyRoomChange(hocuspocus, workspaceId, by, key).catch((err: unknown) => {
    fastify.log.warn(
      { err, workspaceId, key },
      "canvas live: room publish failed (pages catch up on their next read)"
    );
  });
}
