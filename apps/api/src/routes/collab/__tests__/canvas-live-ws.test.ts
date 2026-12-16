/**
 * K5 — the canvas, live: two REAL `HocuspocusProvider` clients against the mounted collaboration route and the
 * shared-block routes (the pattern of simpledoc-ws-roundtrip.test.ts).
 *
 *   - the author's REST edit reaches the other member's socket within a second;
 *   - an update a browser pushes is neither applied nor kept (every socket is read-only; the document is never stored);
 *   - a socket that was offline sees the edit it missed once it reconnects;
 *   - presence says who is here as the server knows them, and lets one update through per 5 s per socket;
 *   - S3: the owner's role change reaches the other member's socket as a `people` room pointer within a second, and a
 *     refused change writes none;
 *   - a removed member's socket closes on the minute's re-check (setInterval faked) and cannot come back.
 *
 * The clients behave as the web's canvas does (apps/web/lib/collab/live.ts): they say who is here on every new socket,
 * and open a document the server let go of again.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { WebSocket } from "ws";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import {
  CANVAS_LIVE_MAP,
  CANVAS_ROOM_MAP,
  canvasLiveDocName,
  type CanvasBlock,
  type CanvasLiveEntry,
  type CanvasRoomEntry,
} from "@simplesurface/shared";
import collabSimpledocRoutes from "../simpledoc.js";
import canvasSharedRoutes from "../../canvas/shared.js";
import workspacePeopleRoutes from "../../workspaces/people.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import { getSimpledocHocuspocus } from "../../../lib/simpledoc/hocuspocus.js";
import { MEMBERSHIP_RECHECK_MS } from "../../../lib/collab/membership-recheck.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/** Poll `check` until it returns a truthy value or `timeoutMs` elapses (real time). */
async function waitFor<T>(check: () => T | null | undefined, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const T = "2026-10-29T00:00:00.000Z";
const textBlock = (id: string, content: string): CanvasBlock => ({
  id,
  type: "text",
  x: 0,
  y: 0,
  width: 300,
  height: 120,
  tags: [],
  locked: false,
  createdAt: T,
  updatedAt: T,
  data: { type: "text", content },
});

describe.runIf(RUN)("K5 live canvas — two real sockets", () => {
  const org = "00000000-0000-0000-0000-0000015500a1";
  const ana = "00000000-0000-0000-0000-0000015500b1";
  const ben = "00000000-0000-0000-0000-0000015500b2";
  const ws = "00000000-0000-0000-0000-0000015500c1";
  const clerk = { [ana]: "clerk_k5_ana", [ben]: "clerk_k5_ben" } as const;
  const BLOCK = "k5-hypothesis";
  const doc = canvasLiveDocName(ws);

  let fastify: FastifyInstance;
  let port: number;
  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let acting = ana;
  const open: Array<{ provider: HocuspocusProvider; ydoc: Y.Doc }> = [];

  /** A member's canvas socket: its document's live map and what happened on it. */
  function connect(user: string) {
    const ydoc = new Y.Doc();
    const trace: string[] = [];
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${port}/collab/canvas/${ws}`,
      WebSocketPolyfill: WebSocket,
      name: doc,
      document: ydoc,
      token: `test:${clerk[user as keyof typeof clerk]}`,
      onAuthenticationFailed: ({ reason }) => trace.push(`authFailed:${reason}`),
      onClose: ({ event }) => {
        trace.push(`close:${event?.code ?? "?"}`);
        // As the web does: a document the server let go of on a live socket is opened again, and re-checked.
        setTimeout(() => {
          if (provider.isAuthenticated) return;
          if (provider.configuration.websocketProvider.webSocket?.readyState !== 1) return;
          provider.detach();
          provider.attach();
        }, 0);
      },
      // As the web's canvas does (lib/collab/live.ts announce): say who is here on every new socket, twice.
      onStatus: ({ status }) => {
        if (status !== "connected") return;
        provider.awareness?.setLocalState({ user });
        provider.awareness?.setLocalState({ user });
      },
    } as ConstructorParameters<typeof HocuspocusProvider>[0]);
    open.push({ provider, ydoc });
    return { provider, ydoc, trace, map: ydoc.getMap<CanvasLiveEntry>(CANVAS_LIVE_MAP) };
  }
  const synced = (p: HocuspocusProvider) =>
    waitFor(() => (p.synced && p.isAuthenticated ? true : null), 15000);

  const editAs = async (user: string, content: string) => {
    acting = user;
    const res = await fastify.inject({
      method: "PUT",
      url: `/workspaces/${ws}/canvas/shared/${BLOCK}`,
      payload: { block: textBlock(BLOCK, content) },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { version: number }).version;
  };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    // The minute's membership re-check is a setInterval made when the route builds the server: fake only intervals
    // (every clock read stays real), so the removal case can move the minute on.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${org}, 'clerk_org_k5', 'Org K5')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ana}, 'ana.k5@rls.test', 'Ana', ${clerk[ana]}),
        (${ben}, 'ben.k5@rls.test', 'Ben', ${clerk[ben]})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${ws}, 'W (K5)', ${ana}, ${org})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${ws}, ${ana}, 'owner'), (${ws}, ${ben}, 'editor')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO canvas_shared_blocks (workspace_id, block_id, author_id, block)
      VALUES (${ws}, ${BLOCK}, ${ana}, ${m.json(textBlock(BLOCK, "<p>first</p>") as never)})
      ON CONFLICT DO NOTHING`;

    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("redis", null);
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = { id: acting, activeOrgId: org };
    });
    await fastify.register(collabSimpledocRoutes);
    await fastify.register(canvasSharedRoutes);
    // S3 — the People routes, with the switch on, for the room pointer case.
    await fastify.register(workspacePeopleRoutes);
    setSnapshot({
      version: 1,
      values: new Map([["setting:collab.enabled", 1]]),
      hashes: new Map([["setting:collab.enabled", "x"]]),
    });
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    port = (fastify.server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    for (const { provider, ydoc } of open) {
      provider.destroy();
      ydoc.destroy();
    }
    await fastify?.close();
    const m = migrator;
    await m`DELETE FROM canvas_shared_blocks WHERE workspace_id = ${ws}`;
    await m`DELETE FROM canvas_states WHERE workspace_id = ${ws}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${ws}`;
    await m`DELETE FROM workspaces WHERE id = ${ws}`;
    await m`DELETE FROM users WHERE id IN (${ana}, ${ben})`;
    await m`DELETE FROM orgs WHERE id = ${org}`;
    await m.end();
    await runtime.end();
    vi.useRealTimers();
  });

  it(
    "the author's REST edit reaches the other member's socket within a second",
    { timeout: 30000 },
    async () => {
      const benSide = connect(ben);
      expect(await synced(benSide.provider), benSide.trace.join(" ")).toBe(true);
      // Every socket on the live canvas is read-only, whatever the role.
      expect(benSide.provider.authorizedScope).toBe("readonly");

      const started = Date.now();
      const version = await editAs(ana, "<p>second</p>");
      const got = await waitFor(() => {
        const e = benSide.map.get(BLOCK);
        return e && e.v === version ? e : null;
      }, 1000);
      expect(got, "the edit never reached the second socket").not.toBeNull();
      expect(Date.now() - started).toBeLessThan(1000);
      expect(got).toMatchObject({ op: "edit", v: version, by: ana });
    }
  );

  it("an update a browser pushes is neither applied nor kept", { timeout: 30000 }, async () => {
    const anaSide = connect(ana);
    const benSide = connect(ben);
    expect(await synced(anaSide.provider)).toBe(true);
    expect(await synced(benSide.provider)).toBe(true);

    benSide.map.set("forged", { op: "edit", v: 99, by: ana, at: T });
    await pause(600);
    const server = getSimpledocHocuspocus(fastify).documents.get(doc);
    expect(server, "the live document should be loaded while sockets hold it").toBeDefined();
    expect(server!.getMap(CANVAS_LIVE_MAP).has("forged")).toBe(false);
    expect(anaSide.map.has("forged")).toBe(false);

    // Nothing is stored: once every socket lets go the document unloads, and it comes back without the push.
    for (const c of open.splice(0)) {
      c.provider.destroy();
      c.ydoc.destroy();
    }
    expect(
      await waitFor(() => (getSimpledocHocuspocus(fastify).documents.has(doc) ? null : true), 5000)
    ).toBe(true);
    const again = connect(ana);
    expect(await synced(again.provider)).toBe(true);
    expect(again.map.has("forged")).toBe(false);
  });

  it(
    "a socket that was offline sees the edit it missed when it reconnects",
    { timeout: 30000 },
    async () => {
      const anaSide = connect(ana); // keeps the document loaded meanwhile
      const benSide = connect(ben);
      expect(await synced(anaSide.provider)).toBe(true);
      expect(await synced(benSide.provider)).toBe(true);

      benSide.provider.disconnect();
      await waitFor(() => (benSide.provider.isAuthenticated ? null : true), 5000);
      const version = await editAs(ana, "<p>while Ben was away</p>");
      await pause(300);
      expect(benSide.map.get(BLOCK)?.v ?? 0).toBeLessThan(version);

      void benSide.provider.connect();
      const got = await waitFor(() => {
        const e = benSide.map.get(BLOCK);
        return e && e.v === version ? e : null;
      }, 10000);
      expect(got, "the missed edit did not arrive after reconnecting").not.toBeNull();
    }
  );

  it(
    "presence names who is here as the server knows them, once per 5 s per socket",
    { timeout: 30000 },
    async () => {
      const anaSide = connect(ana);
      expect(await synced(anaSide.provider)).toBe(true);
      const benSide = connect(ben);
      expect(await synced(benSide.provider)).toBe(true);
      const benClient = benSide.ydoc.clientID;

      const seen = await waitFor(
        () => anaSide.provider.awareness?.getStates().get(benClient),
        3000
      );
      expect(seen).toEqual({ user: ben });

      let updates = 0;
      anaSide.provider.awareness?.on(
        "update",
        ({ added, updated }: { added: number[]; updated: number[] }) => {
          if ([...added, ...updated].includes(benClient)) updates++;
        }
      );
      // A browser naming someone else, many times: none of it gets through inside the 5 s.
      for (let i = 0; i < 5; i++) {
        benSide.provider.setAwarenessField("user", `someone-else-${i}`);
        await pause(50);
      }
      await pause(800);
      expect(updates).toBe(0);
      expect(anaSide.provider.awareness?.getStates().get(benClient)).toEqual({ user: ben });

      // After the 5 s, the next one does, still as Ben.
      await pause(4500);
      benSide.provider.setAwarenessField("user", "someone-else-again");
      expect(await waitFor(() => (updates > 0 ? true : null), 2000)).toBe(true);
      expect(anaSide.provider.awareness?.getStates().get(benClient)).toEqual({ user: ben });
    }
  );

  it(
    "S3: the owner's role change reaches the other member's socket as a people pointer; a refusal writes none",
    { timeout: 30000 },
    async () => {
      const benSide = connect(ben);
      expect(await synced(benSide.provider)).toBe(true);
      const room = benSide.ydoc.getMap<CanvasRoomEntry>(CANVAS_ROOM_MAP);
      const before = room.get("people")?.v ?? 0;
      const patch = (by: string, role: "edit" | "view") => {
        acting = by;
        return fastify.inject({
          method: "PATCH",
          url: `/workspaces/${ws}/people/${ben}`,
          payload: { role },
        });
      };

      // Ben can't change his own role: refused, and nothing reaches the room.
      expect((await patch(ben, "edit")).statusCode).toBe(403);
      await pause(400);
      expect(room.get("people")?.v ?? 0).toBe(before);

      const started = Date.now();
      expect((await patch(ana, "view")).statusCode).toBe(200);
      const got = await waitFor(() => {
        const e = room.get("people");
        return e && e.v > before ? e : null;
      }, 1000);
      expect(got, "the people pointer never reached Ben's socket").not.toBeNull();
      expect(Date.now() - started).toBeLessThan(1000);
      expect(got).toMatchObject({ by: ana });
      // Back as he was, for the case below.
      expect((await patch(ana, "edit")).statusCode).toBe(200);
    }
  );

  it(
    "a removed member's socket closes on the minute's re-check and cannot come back",
    { timeout: 30000 },
    async () => {
      const benSide = connect(ben);
      expect(await synced(benSide.provider)).toBe(true);

      await migrator`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${ben}`;
      await vi.advanceTimersByTimeAsync(MEMBERSHIP_RECHECK_MS);
      const refused = await waitFor(
        () => (benSide.trace.some((t) => t.startsWith("authFailed:forbidden")) ? true : null),
        10000
      );
      expect(refused, `trace: ${benSide.trace.join(" ")}`).toBe(true);
      expect(benSide.provider.isAuthenticated).toBe(false);
      const server = getSimpledocHocuspocus(fastify).documents.get(doc);
      const holders = (server?.getConnections() ?? []).map(
        (c) => (c.context as { userId?: string }).userId
      );
      expect(holders).not.toContain(ben);
    }
  );
});
