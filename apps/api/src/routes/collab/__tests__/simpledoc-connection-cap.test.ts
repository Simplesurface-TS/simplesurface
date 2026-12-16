/**
 * simple.docs collab — the per-user connection cap's accounting
 * (lib/simpledoc/hocuspocus.ts).
 *
 * The cap refuses a 13th concurrent socket. It locked users out of
 * every document because the count only ever came back down through
 * Hocuspocus's `onDisconnect`, which runs only for a document
 * connection that was fully established — a client that mounts an
 * editor and unmounts it before the document loads authenticates and
 * then vanishes, leaving its increment behind forever. Production saw
 * 131 authentications against 119 `onDisconnect`s on one instance:
 * exactly 12 stranded slots, and the user refused everywhere.
 *
 * So the release is tied to the socket close, which always fires, with
 * `onDisconnect` releasing the same slot first on the normal path.
 * These cases pin that the tally is truthful either way.
 *
 * No database: the two queries `onAuthenticate` runs are answered by a
 * shape-matching stub (the same trick as test-utils/inject-sse.ts).
 */
import type { FastifyInstance } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import {
  collabConnections,
  createSimpledocHocuspocus,
  type SimpleDocConnectionContext,
} from "../../../lib/simpledoc/hocuspocus.js";

const USER_ID = "00000000-0000-0000-0000-00000c01ad01";
const ORG_ID = "00000000-0000-0000-0000-00000c01ad02";
const DOC_ID = "00000000-0000-0000-0000-00000c01ad03";

/** Who the next `onAuthenticate` resolves to, and their membership. */
interface StubUser {
  id: string;
  /** null = no `workspace_members` row → the hook refuses the connection. */
  role: "owner" | "viewer" | null;
}

/**
 * A Fastify stand-in with just what `createSimpledocHocuspocus` reads.
 * The stub answers by SELECT shape because it cannot read a Drizzle
 * where-clause: `{ id, name }` is the Clerk → user lookup, `{ role,
 * orgId }` is the membership join. `as()` picks whose rows come back.
 */
function makeFastify(): { fastify: FastifyInstance; as: (user: StubUser) => void } {
  let current: StubUser = { id: USER_ID, role: "owner" };

  function thenable<T>(rows: T[]) {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      then: <U>(cb: (r: T[]) => U) => Promise.resolve(cb(rows)),
    };
    return chain;
  }

  const db = {
    select(shape?: Record<string, unknown>) {
      if (shape && "role" in shape) {
        // D24 — the membership join now also selects `deleted_at` so
        // the refusal log can name a deleted document apart from a
        // missing one; `null` is a live document.
        return thenable(
          current.role ? [{ role: current.role, orgId: ORG_ID, deletedAt: null }] : []
        );
      }
      return thenable([{ id: current.id, name: "Cap User" }]);
    },
    execute: async () => [],
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };

  const fastify = {
    db,
    redis: null,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  };
  return {
    fastify: fastify as unknown as FastifyInstance,
    as: (user: StubUser) => {
      current = user;
    },
  };
}

describe("simpledoc collab — per-user connection cap", () => {
  beforeAll(() => {
    // The `test:<clerkUserId>` token bypass is non-production only.
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
  });

  /** A fresh server plus the handles every case drives it through. */
  function setup() {
    const { fastify, as } = makeFastify();
    const hocuspocus = createSimpledocHocuspocus(fastify);
    const connections = collabConnections(hocuspocus);

    /** One socket's upgrade request — the identity the route closes on. */
    const openSocket = (socketId: string) => ({ socketId, request: { headers: {}, url: "/" } });

    const authenticate = (
      socket: { socketId: string; request: object },
      documentName = DOC_ID,
      connectionConfig = { readOnly: false, isAuthenticated: false }
    ) =>
      hocuspocus.configuration.onAuthenticate!({
        token: "test:clerk_cap_user",
        documentName,
        connectionConfig,
        socketId: socket.socketId,
        request: socket.request,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any) as Promise<SimpleDocConnectionContext>;

    /** Hocuspocus's own disconnect — the normal path's release. */
    const disconnect = (socket: { socketId: string }, documentName = DOC_ID) =>
      hocuspocus.configuration.onDisconnect!({
        documentName,
        context: { userId: USER_ID },
        clientsCount: 0,
        socketId: socket.socketId,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

    /** The route's `close` handler. */
    const closeSocket = (socket: { request: object }) => connections.releaseSocket(socket.request);

    return { as, connections, openSocket, authenticate, disconnect, closeSocket };
  }

  it("gives the slot back when the socket dies without onDisconnect", async () => {
    const { connections, openSocket, authenticate, closeSocket } = setup();

    // Twelve editors mounted and unmounted before their document ever
    // loaded: authenticated, socket closed, `onDisconnect` never ran.
    for (let i = 0; i < 12; i++) {
      const socket = openSocket(`socket-${i}`);
      await authenticate(socket);
      expect(connections.countFor(USER_ID)).toBe(1);
      const released = closeSocket(socket);
      expect(released).toEqual({ userId: USER_ID, released: 1, count: 0 });
      expect(connections.countFor(USER_ID)).toBe(0);
    }

    // Before the fix this authentication was the one refused with
    // `too_many_connections` and left the editor showing "Offline".
    const thirteenth = openSocket("socket-13");
    await expect(authenticate(thirteenth)).resolves.toMatchObject({ userId: USER_ID });
    expect(connections.countFor(USER_ID)).toBe(1);
  });

  it("decrements exactly once across onDisconnect and the socket close", async () => {
    const { connections, openSocket, authenticate, disconnect, closeSocket } = setup();

    const first = openSocket("socket-a");
    const second = openSocket("socket-b");
    await authenticate(first, DOC_ID);
    await authenticate(second, "00000000-0000-0000-0000-00000c01ad04");
    expect(connections.countFor(USER_ID)).toBe(2);

    // The normal path: Hocuspocus releases the slot, then the socket
    // closes. The second release must find nothing left to give back —
    // otherwise the second editor's slot would be freed by the first
    // editor's close and the cap would under-count.
    await disconnect(first);
    expect(connections.countFor(USER_ID)).toBe(1);
    expect(closeSocket(first)).toEqual({ userId: null, released: 0, count: 0 });
    expect(connections.countFor(USER_ID)).toBe(1);

    await disconnect(second, "00000000-0000-0000-0000-00000c01ad04");
    expect(connections.countFor(USER_ID)).toBe(0);
  });

  it("leaves the count untouched when a connection is refused", async () => {
    const { as, connections, openSocket, authenticate, closeSocket } = setup();

    // No membership row → refused before any slot is taken.
    as({ id: USER_ID, role: null });
    const outsider = openSocket("socket-outsider");
    await expect(authenticate(outsider)).rejects.toThrow();
    expect(connections.countFor(USER_ID)).toBe(0);
    expect(closeSocket(outsider)).toEqual({ userId: null, released: 0, count: 0 });

    // At the cap → refused, and the refusal must not move the tally
    // either way (it is what the twelve live sockets still hold).
    as({ id: USER_ID, role: "owner" });
    for (let i = 0; i < 12; i++) await authenticate(openSocket(`socket-cap-${i}`), `doc-${i}`);
    expect(connections.countFor(USER_ID)).toBe(12);

    const refused = openSocket("socket-over-cap");
    await expect(authenticate(refused)).rejects.toThrow();
    expect(connections.countFor(USER_ID)).toBe(12);
    expect(closeSocket(refused)).toEqual({ userId: null, released: 0, count: 0 });
    expect(connections.countFor(USER_ID)).toBe(12);
  });

  it("K5: the live canvas is read-only for an owner, counts toward the cap, and a bad name is refused", async () => {
    const { connections, openSocket, authenticate } = setup();
    const canvas = `canvas:${ORG_ID}`;
    const config = { readOnly: false, isAuthenticated: false };
    const socket = openSocket("socket-canvas");
    await authenticate(socket, canvas, config);
    expect(config.readOnly).toBe(true);
    expect(connections.countFor(USER_ID)).toBe(1);

    for (let i = 0; i < 11; i++) await authenticate(openSocket(`socket-doc-${i}`), `doc-${i}`);
    expect(connections.countFor(USER_ID)).toBe(12);
    await expect(authenticate(openSocket("socket-canvas-2"), `canvas:${DOC_ID}`)).rejects.toThrow(
      "too_many_connections"
    );

    await expect(authenticate(openSocket("socket-bad"), "canvas:not-a-workspace")).rejects.toThrow(
      "forbidden"
    );
  });
});
