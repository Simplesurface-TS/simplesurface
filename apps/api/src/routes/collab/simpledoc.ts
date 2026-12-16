/**
 * simple.docs — the collaborative editing WebSocket surface.
 *
 *   GET /collab/simpledoc/:documentId   (WebSocket upgrade)
 *   GET /collab/canvas/:workspaceId     (WebSocket upgrade; K5 — the workspace's live canvas, read-only)
 *
 * Both are the same Hocuspocus server, the same cap and the same membership re-check; the document a socket opens
 * travels in its messages (`canvas:<workspaceId>` for the live canvas), and its auth decides what it may do.
 *
 * Every connection is handed to the process-wide Hocuspocus instance
 * (lib/simpledoc/hocuspocus.ts), which runs Clerk auth + workspace
 * membership checks in `onAuthenticate` and loads/persists Yjs state
 * against the `simple_docs` table.
 *
 * `@fastify/websocket` is registered inside this plugin's encapsulated
 * scope so the HTTP-upgrade handling is limited to this route and does
 * not touch the rest of the API surface.
 *
 * ── Driving the Hocuspocus connection ──────────────────────────────
 * `hocuspocus.handleConnection()` (v4) *returns* a `ClientConnection`
 * and does NOT bind any socket listeners itself — the caller owns the
 * socket and must forward every frame into `.handleMessage()` and the
 * close event into `.handleClose()`. This mirrors Hocuspocus's own
 * WebSocket integration (crossws `open`/`message`/`close` hooks). Miss
 * this and the upgrade succeeds, the client sends its sync + auth
 * frames, Hocuspocus processes nothing, and the connection is closed
 * on the unauthenticated `timeout` (code 4408) — an invisible reconnect
 * loop that never persists.
 */
import fastifyWebsocket from "@fastify/websocket";
import type { FastifyPluginAsync } from "fastify";
import { collabConnections, getSimpledocHocuspocus } from "../../lib/simpledoc/hocuspocus.js";

const collabSimpledocRoutes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(fastifyWebsocket, {
    // A single Yjs sync/update message. Larger docs still sync — Yjs
    // chunks updates — this just bounds one frame.
    options: { maxPayload: 4 * 1024 * 1024 },
  });

  // Shared with the agent edit route (routes/documents/simpledoc.ts).
  const hocuspocus = getSimpledocHocuspocus(fastify);
  // The per-user connection cap's tally. This route's `close` handler is
  // the only thing that fires for EVERY socket, so it owns the release
  // of any slot Hocuspocus's `onDisconnect` never got to.
  const connections = collabConnections(hocuspocus);

  // K5 — the live canvas rides the same server: one handler, two paths. The path's id is only for the logs.
  for (const path of ["/collab/simpledoc/:documentId", "/collab/canvas/:workspaceId"]) {
    fastify.get<{ Params: { documentId?: string; workspaceId?: string } }>(
      path,
      { websocket: true },
      (socket, request) => {
        const documentId =
          request.params.documentId ?? `canvas:${request.params.workspaceId ?? ""}`;
        type HandleConnection = typeof hocuspocus.handleConnection;
        // Hocuspocus v4's `handleConnection` is typed for a web `Request`
        // but at runtime only reads `.headers` and `.url`; the Node
        // `IncomingMessage` (`request.raw`) satisfies both. The document
        // name travels in the Yjs sync message, not the URL.
        const connection = hocuspocus.handleConnection(
          socket as unknown as Parameters<HandleConnection>[0],
          request.raw as unknown as Parameters<HandleConnection>[1]
        );

        // The returned `ClientConnection` is inert until we feed it: v4's
        // `handleConnection` binds no socket listeners of its own. `ws`
        // delivers a Node `Buffer` per frame; copy it to a plain
        // `Uint8Array` because Hocuspocus retains unauthenticated frames
        // on a queue across ticks.
        socket.on("message", (data: Buffer) => {
          connection.handleMessage(new Uint8Array(data));
        });
        socket.on("close", (code: number, reason: Buffer) => {
          const reasonText = reason?.toString() ?? "";
          connection.handleClose({ code, reason: reasonText });
          // `handleClose` reaches `onDisconnect` only for documents that
          // were fully established; this gives back whatever is left, so a
          // socket that died between auth and the document load cannot
          // leak a slot against the per-user cap.
          const released = connections.releaseSocket(request.raw);
          request.log.info(
            {
              documentId,
              code,
              reason: reasonText,
              userId: released.userId,
              releasedSlots: released.released,
              connections: released.count,
            },
            "simpledoc collab socket closed"
          );
        });
        // The `error` handler only logs. It must NOT call `handleClose` —
        // `ws` emits `error` then `close`, `handleClose` has no
        // re-entrancy guard, and driving it twice re-closes every document
        // connection. `close` alone owns teardown (matches Hocuspocus's
        // own integration, which only `console.error`s here).
        socket.on("error", (err: Error) => {
          request.log.warn({ err, documentId }, "simpledoc collab socket error");
        });
      }
    );
  }

  fastify.addHook("onClose", async () => {
    // Persist anything still debounced, then drop live sockets. The
    // process exit (SIGTERM on Cloud Run) closes the Redis extension's
    // subscriber connection; there is no public teardown for it.
    hocuspocus.flushPendingStores();
    hocuspocus.closeConnections();
  });
};

export default collabSimpledocRoutes;
