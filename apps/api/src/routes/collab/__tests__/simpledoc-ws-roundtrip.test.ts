/**
 * simple.docs collab — REAL WebSocket round-trip (routes/collab/simpledoc.ts).
 *
 * `simpledoc-auth.test.ts` exercises the `onAuthenticate` hook in
 * isolation against a mocked transport — which is exactly why the
 * discarded-`ClientConnection` bug shipped invisibly: Hocuspocus v4's
 * `handleConnection()` *returns* a driver the caller must feed from the
 * socket's `message` / `close` events, and the route was throwing that
 * return value away. Every real connection upgraded, sent its sync +
 * auth frames, and was then closed on the unauthenticated timeout
 * (code 4408) with nothing ever written to `simple_docs.yjs_state`.
 *
 * This test opens an actual WebSocket against the mounted route,
 * completes a Yjs sync through `@hocuspocus/provider` (the same client
 * the browser editor uses), edits the shared document, and asserts the
 * edit reached `simple_docs.yjs_state`. It fails if the
 * `socket -> connection.handleMessage()` forwarding in the route is
 * removed: the provider never authenticates, `synced` never fires, and
 * the sync wait below times out.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { applyMarkdownEditToDoc, deriveSnapshot, emptyStateUpdate } from "@simplesurface/simpledoc";
import { simpleDocs } from "../../../db/schema.js";
import collabSimpledocRoutes from "../simpledoc.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/** Poll `check` until it returns a truthy value or `timeoutMs` elapses. */
async function waitFor<T>(check: () => Promise<T | null>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

describe.runIf(RUN)("simpledoc collab — real WebSocket round-trip", () => {
  const orgId = "00000000-0000-0000-0000-00000c01ac01";
  const ownerId = "00000000-0000-0000-0000-00000c01ac02";
  const wsId = "00000000-0000-0000-0000-00000c01ac05";
  const docId = "00000000-0000-0000-0000-00000c01ac06";
  const clerkOwner = "clerk_c01ac_owner";

  let fastify: FastifyInstance;
  let port: number;
  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let seedDb: ReturnType<typeof drizzle>;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    seedDb = drizzle(migrator);

    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("redis", null);
    await fastify.register(collabSimpledocRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    port = (fastify.server.address() as AddressInfo).port;

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c01ac_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner@c01ac.test', 'Owner', ${clerkOwner})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS', ${ownerId}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${ownerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${ownerId})
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${ownerId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migrator.end();
    await runtime.end();
  });

  beforeEach(async () => {
    const state = Buffer.from(emptyStateUpdate());
    const snap = deriveSnapshot(new Uint8Array(state));
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await seedDb.insert(simpleDocs).values({
      documentId: docId,
      yjsState: state,
      contentJson: snap.json,
      contentText: snap.text,
      wordCount: snap.wordCount,
      version: 1,
    });
  });

  it(
    "authenticates over a real socket, syncs an edit, and persists it",
    { timeout: 45000 },
    async () => {
      const ydoc = new Y.Doc();
      const trace: string[] = [];
      const provider = new HocuspocusProvider({
        // `url` (not `websocketProvider`) so the provider owns the socket
        // lifecycle and attaches itself. Node has a global WebSocket from
        // v22, but pin the `ws` client so the test doesn't depend on it.
        url: `ws://127.0.0.1:${port}/collab/simpledoc/${docId}`,
        WebSocketPolyfill: WebSocket,
        name: docId,
        document: ydoc,
        token: `test:${clerkOwner}`,
        onStatus: ({ status }) => trace.push(`status:${status}`),
        onAuthenticated: () => trace.push("authenticated"),
        onAuthenticationFailed: ({ reason }) => trace.push(`authFailed:${reason}`),
        onClose: ({ event }) => trace.push(`close:${event?.code ?? "?"}:${event?.reason ?? ""}`),
        onSynced: () => trace.push("synced"),
      } as ConstructorParameters<typeof HocuspocusProvider>[0]);

      try {
        // The provider only reaches `synced` if the server actually
        // processed its sync + auth frames — i.e. the route forwarded
        // socket messages into the ClientConnection.
        const synced = await waitFor(
          async () => (provider.synced && provider.isAuthenticated ? true : null),
          20000
        );
        expect(synced, `provider never synced — trace: ${trace.join(" → ")}`).toBe(true);

        // Edit the shared fragment the way the agent edit route does.
        applyMarkdownEditToDoc(ydoc, "replace", "# Live sync\n\nTyped over a real socket.");

        // Hocuspocus debounces its persist (~2s). Poll the row until the
        // edit lands.
        const row = await waitFor(async () => {
          const rows = await seedDb
            .select({
              contentText: simpleDocs.contentText,
              version: simpleDocs.version,
              yjsState: simpleDocs.yjsState,
            })
            .from(simpleDocs)
            .where(eq(simpleDocs.documentId, docId))
            .limit(1);
          const r = rows[0];
          return r?.contentText.includes("Typed over a real socket") ? r : null;
        }, 15000);

        expect(row, "expected the socket edit to be persisted to simple_docs").not.toBeNull();
        expect(row!.yjsState.length).toBeGreaterThan(0);
        expect(row!.version).toBeGreaterThan(1);
        // The persisted Yjs state must itself round-trip to the edit
        // (not just the denormalised mirror column).
        expect(deriveSnapshot(new Uint8Array(row!.yjsState)).text).toContain(
          "Typed over a real socket"
        );
      } finally {
        provider.destroy();
        ydoc.destroy();
      }
    }
  );
});
