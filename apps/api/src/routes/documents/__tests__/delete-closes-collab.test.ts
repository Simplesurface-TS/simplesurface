/**
 * simple.docs — deleting a document must also end the editing session.
 *
 * Production, 2026-09-20: DELETE /documents/:docId answered 204, the
 * row went to the bin, and the analyst's editor socket stayed open —
 * Hocuspocus then persisted into the deleted row 67 seconds later. New
 * connections were already refused (`connection refused (deleted)`);
 * the one that was already open was never told.
 *
 * These cases pin the close: every path that removes a document hands
 * its ids to `closeSimpledocConnections`, which is best-effort — a
 * throw from Hocuspocus must not turn a committed delete into a 500,
 * because the delete has ALREADY happened by then and the store guard
 * (lib/simpledoc/__tests__/store-deleted-guard.test.ts) is what
 * actually protects the row.
 *
 * No database: the Drizzle handle is a shape-matching stub, as in
 * simpledoc-edit-direct-connection.test.ts. The Hocuspocus instance is
 * the real process-wide one — the route reaches it through the module's
 * own `peekSimpledocHocuspocus`, so the test seeds it rather than
 * mocking the helper, and `closeConnections` is spied on in place.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hocuspocus } from "@hocuspocus/server";

beforeAll(() => {
  // routes/documents/index.ts reads GCS_BUCKET_NAME at module load.
  process.env.GCS_BUCKET_NAME = process.env.GCS_BUCKET_NAME ?? "test-bucket";
});

const USER_ID = "00000000-0000-0000-0000-00000de1e001";
const ORG_ID = "00000000-0000-0000-0000-00000de1e002";
const WS_ID = "00000000-0000-0000-0000-00000de1e003";
const DOC_ID = "00000000-0000-0000-0000-00000de1e004";
const DOC_ID_2 = "00000000-0000-0000-0000-00000de1e005";

interface Harness {
  fastify: FastifyInstance;
  hocuspocus: Hocuspocus;
  closeConnections: ReturnType<typeof vi.spyOn>;
  /** null = no `documents` row visible → the route 404s. */
  document: { id: string; workspaceId: string; deletedAt: Date | null } | null;
  /** null = no membership row → `requireWorkspaceAccess` 404s. */
  role: "owner" | "editor" | "viewer" | null;
  /** What the empty-trash DELETE ... RETURNING id hands back. */
  trashed: string[];
  softDeletes: number;
}

async function makeHarness(): Promise<Harness> {
  const { getSimpledocHocuspocus } = await import("../../../lib/simpledoc/hocuspocus.js");
  const documentRoutes = (await import("../index.js")).default;

  const state: Harness = {
    fastify: null as unknown as FastifyInstance,
    hocuspocus: null as unknown as Hocuspocus,
    closeConnections: null as unknown as ReturnType<typeof vi.spyOn>,
    document: { id: DOC_ID, workspaceId: WS_ID, deletedAt: null },
    role: "owner",
    trashed: [DOC_ID, DOC_ID_2],
    softDeletes: 0,
  };

  function thenable<T>(rows: () => T[], onAwait?: () => void) {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      orderBy: () => chain,
      returning: () => chain,
      then: <U>(cb: (r: T[]) => U) => {
        onAwait?.();
        return Promise.resolve(cb(rows()));
      },
    };
    return chain;
  }

  const db = {
    select(shape?: Record<string, unknown>) {
      // `requireWorkspaceAccess` — the only `{ role }` SELECT here.
      if (shape && "role" in shape)
        return thenable(() => (state.role ? [{ role: state.role }] : []));
      // The delete route's bare `select()` of the document row.
      return thenable(() => (state.document ? [state.document] : []));
    },
    update() {
      return {
        set: () =>
          thenable<never>(
            () => [],
            () => void (state.softDeletes += 1)
          ),
      };
    },
    delete() {
      return thenable(() => state.trashed.map((id) => ({ id })));
    },
    execute: async () => [],
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
  fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
    request.authUser = { id: USER_ID, activeOrgId: ORG_ID };
  });

  // Seed the process-wide instance the route's close helper reaches for.
  // Without this, `peekSimpledocHocuspocus()` is null and the helper is
  // a no-op — which is also the correct production behaviour on an
  // instance that has never served a collab socket.
  state.hocuspocus = getSimpledocHocuspocus(fastify);
  state.closeConnections = vi.spyOn(state.hocuspocus, "closeConnections");

  await fastify.register(documentRoutes);
  await fastify.ready();
  state.fastify = fastify;
  return state;
}

describe("DELETE /documents/:docId — closes the document's collab connections", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await makeHarness();
  });

  afterEach(async () => {
    h.closeConnections.mockRestore();
    await h.fastify.close();
  });

  const del = () => h.fastify.inject({ method: "DELETE", url: `/documents/${DOC_ID}` });

  it("soft-deletes, answers 204, and closes that document's connections", async () => {
    const res = await del();

    expect(res.statusCode).toBe(204);
    expect(h.softDeletes).toBe(1);
    // Scoped to the deleted document — `closeConnections()` with no
    // argument would drop every editor in the process.
    expect(h.closeConnections).toHaveBeenCalledTimes(1);
    expect(h.closeConnections).toHaveBeenCalledWith(DOC_ID);
  });

  it("closes AFTER the delete has committed", async () => {
    const order: string[] = [];
    h.closeConnections.mockImplementation(() => void order.push("close"));
    const db = h.fastify.db as unknown as { update: () => { set: () => unknown } };
    const realUpdate = db.update.bind(db);
    db.update = () => {
      const built = realUpdate();
      return {
        set: (...args: unknown[]) => {
          order.push("soft-delete");
          return (built.set as (...a: unknown[]) => unknown)(...args);
        },
      };
    };

    await del();

    // The close makes the client reconnect; that reconnect must find
    // `deleted_at` set, or `onAuthenticate` waves it straight back in.
    expect(order).toEqual(["soft-delete", "close"]);
  });

  it("still answers 204 when closing the connections throws", async () => {
    const warn = vi.spyOn(h.fastify.log, "warn");
    h.closeConnections.mockImplementation(() => {
      throw new Error("hocuspocus exploded");
    });

    const res = await del();

    // The row is already in the bin — losing the 204 over a socket we
    // could not close would tell the analyst the delete failed when it
    // did not.
    expect(res.statusCode).toBe(204);
    expect(h.softDeletes).toBe(1);
    expect(
      warn.mock.calls.some(([, msg]) =>
        String(msg).includes("failed to close connections after delete")
      )
    ).toBe(true);
    warn.mockRestore();
  });

  it("does not close anything when the delete is refused", async () => {
    h.document = null; // no visible row → 404
    let res = await del();
    expect(res.statusCode).toBe(404);

    h.document = { id: DOC_ID, workspaceId: WS_ID, deletedAt: null };
    h.role = "viewer"; // editor-or-higher required → 403
    res = await del();
    expect(res.statusCode).toBe(403);

    h.role = null; // no membership → 404
    res = await del();
    expect(res.statusCode).toBe(404);

    expect(h.closeConnections).not.toHaveBeenCalled();
    expect(h.softDeletes).toBe(0);
  });

  it("closes an already-binned document's connections too (idempotent delete)", async () => {
    h.document = { id: DOC_ID, workspaceId: WS_ID, deletedAt: new Date() };

    const res = await del();

    expect(res.statusCode).toBe(204);
    // No second soft-delete — but a socket opened before the first one
    // may still be here, so the close is not conditional on the write.
    expect(h.softDeletes).toBe(0);
    expect(h.closeConnections).toHaveBeenCalledWith(DOC_ID);
  });

  it("closes every id emptied from the workspace bin", async () => {
    const res = await h.fastify.inject({
      method: "DELETE",
      url: `/workspaces/${WS_ID}/recently-deleted`,
    });

    expect(res.statusCode).toBe(200);
    // The wire shape is unchanged — the ids are for the close, not the client.
    expect(res.json()).toEqual({ deleted: 2 });
    expect(h.closeConnections).toHaveBeenCalledTimes(2);
    expect(h.closeConnections).toHaveBeenCalledWith(DOC_ID);
    expect(h.closeConnections).toHaveBeenCalledWith(DOC_ID_2);
  });
});
